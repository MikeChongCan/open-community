import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
const emails: { to: string; subject: string; text: string }[] = [];
let s: Awaited<ReturnType<typeof seed>>;
let app: ReturnType<typeof createApp>;
let admin: string;

const request = (path: string, init: RequestInit & { cookie?: string; key?: string } = {}) =>
  app.fetch(
    new Request(`http://test${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        origin,
        ...(init.cookie ? { cookie: init.cookie } : {}),
        ...(init.key ? { authorization: `Bearer ${init.key}` } : {}),
        ...init.headers,
      },
    }),
  );
const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
const cookieOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
const post = (path: string, body: unknown, auth: { cookie?: string; key?: string }) =>
  request(path, { method: "POST", body: JSON.stringify(body), ...auth });

async function signUp(email: string) {
  const res = await post("/api/auth/sign-up/email", { email, password: "password123", name: "Applicant" }, {});
  return { res, cookie: cookieOf(res) };
}

beforeAll(async () => {
  const slug = `join-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({
    db,
    baseURL: "http://test",
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [origin],
    communitySlug: slug,
    sendEmail: (m) => void emails.push(m),
  });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
  const res = await post("/api/auth/sign-in/email", s.logins.admin, {});
  admin = cookieOf(res);
});

test("approval: applicants answer questions, agents suggest, admins decide", async () => {
  const settings = await json(
    request("/api/v1/join/settings", {
      method: "PUT",
      cookie: admin,
      body: JSON.stringify({
        policy: "approval",
        questions: [
          { kind: "text", prompt: "Why do you want to join?" },
          { kind: "choice", prompt: "Your role?", options: ["Founder", "Engineer"] },
        ],
      }),
    }),
  );
  expect(settings.policy).toBe("approval");
  const [why, role] = settings.questions;

  const { res, cookie } = await signUp(`applicant-${Date.now()}@example.com`);
  expect(res.status).toBe(200);
  // Pending members only reach their join request.
  const blocked = await request("/api/v1/spaces", { cookie });
  expect(blocked.status).toBe(403);
  expect(((await blocked.json()) as any).code).toBe("PENDING_APPROVAL");
  const rpcBlocked = await request("/rpc/spaces/list", { method: "POST", cookie, body: "{}" });
  expect(rpcBlocked.status).toBe(403);
  // In oRPC's error envelope, so the typed clients see the code.
  expect(((await rpcBlocked.json()) as any).json).toMatchObject({ code: "PENDING_APPROVAL", status: 403 });
  expect((await request("/rpc/join/status", { method: "POST", cookie, body: "{}" })).status).toBe(200);
  const status = await json(request("/api/v1/join", { cookie }));
  expect(status).toMatchObject({ policy: "approval", memberStatus: "pending", request: null });

  expect((await post("/api/v1/join", { answers: [{ questionId: role.id, answer: "Founder" }] }, { cookie })).status).toBe(400);
  expect((await post("/api/v1/join", { answers: [{ questionId: why.id, answer: "x" }, { questionId: role.id, answer: "CEO" }] }, { cookie })).status).toBe(400);
  const applied = await post("/api/v1/join", { answers: [{ questionId: why.id, answer: "To learn" }, { questionId: role.id, answer: "Founder" }] }, { cookie });
  expect(applied.status).toBe(200);
  expect((await post("/api/v1/join", { answers: [] }, { cookie })).status).toBe(409);

  // Staff hear about it.
  const adminNotes = await json(request("/api/v1/notifications", { cookie: admin }));
  expect(adminNotes.items.some((n: any) => n.type === "join.requested")).toBe(true);

  // The guide agent can read the queue and recommend, but cannot decide.
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "screener", scopes: { actions: ["join.read", "join.suggest", "join.review"] } });
  const queue = await json(request("/api/v1/join/requests", { key: agentKey }));
  const pending = queue.items.find((r: any) => r.answers[0]?.answer === "To learn");
  expect(pending.answers.map((a: any) => a.prompt)).toEqual(["Why do you want to join?", "Your role?"]);
  expect((await post(`/api/v1/join/requests/${pending.id}/review`, { decision: "reject", note: "x".repeat(1001) }, { cookie: admin })).status).toBe(400);
  const ordinaryMemberLogin = await post("/api/auth/sign-in/email", s.logins.member, {});
  const ordinaryMember = cookieOf(ordinaryMemberLogin);
  expect((await post(`/api/v1/join/requests/${pending.id}/review`, { decision: "reject", note: "Not staff" }, { cookie: ordinaryMember })).status).toBe(403);
  const stillPending = (await json(request("/api/v1/join/requests", { cookie: admin }))).items.find((r: any) => r.id === pending.id);
  expect(stillPending).toMatchObject({ status: "pending" });
  expect((await post(`/api/v1/join/requests/${pending.id}/suggest`, { verdict: "approve", reason: "Clear goal" }, { key: agentKey })).status).toBe(200);
  expect((await post(`/api/v1/join/requests/${pending.id}/review`, { decision: "approve" }, { key: agentKey })).status).toBe(403);
  // Ordinary members cannot see the queue.
  expect((await request("/api/v1/join/requests", { key: s.keys.member })).status).toBe(403);

  const card = (await json(request("/api/v1/join/requests", { cookie: admin }))).items.find((r: any) => r.id === pending.id);
  expect(card.suggestion).toMatchObject({ verdict: "approve", reason: "Clear goal", by: { handle: "guide", kind: "agent" } });

  // Rejected with an immediate retry allowed, then approved on the second request.
  expect((await post(`/api/v1/join/requests/${pending.id}/review`, { decision: "reject", note: "Tell us more", reapplyAfterDays: 0 }, { cookie: admin })).status).toBe(200);
  expect((await post(`/api/v1/join/requests/${pending.id}/review`, { decision: "approve" }, { cookie: admin })).status).toBe(409);
  const rejected = await json(request("/api/v1/join", { cookie }));
  expect(rejected.request).toMatchObject({ status: "rejected", reviewNote: "Tell us more" });
  expect((await request("/api/v1/spaces", { cookie })).status).toBe(403);
  const again = await json(post("/api/v1/join", { answers: [{ questionId: why.id, answer: "To learn and teach" }, { questionId: role.id, answer: "Engineer" }] }, { cookie }));
  expect((await post(`/api/v1/join/requests/${again.id}/review`, { decision: "approve" }, { cookie: admin })).status).toBe(200);

  const sidebar = await json(request("/api/v1/spaces", { cookie }));
  expect(sidebar.spaces.filter((x: any) => x.isMember).map((x: any) => x.slug).sort()).toEqual(["general", "introductions"]);
  const notes = await json(request("/api/v1/notifications", { cookie }));
  expect(notes.items.map((n: any) => n.type)).toEqual(["join.approved", "join.rejected"]);
});

test("a rejection without a retry date blocks new requests", async () => {
  await request("/api/v1/join/settings", { method: "PUT", cookie: admin, body: JSON.stringify({ policy: "approval", questions: [] }) });
  const { cookie } = await signUp(`spam-${Date.now()}@example.com`);
  const req = await json(post("/api/v1/join", { answers: [] }, { cookie }));
  await post(`/api/v1/join/requests/${req.id}/review`, { decision: "reject", reapplyAfterDays: null }, { cookie: admin });
  expect((await post("/api/v1/join", { answers: [] }, { cookie })).status).toBe(403);
});

test("only admins change join settings, with at most three questions", async () => {
  const member = await post("/api/auth/sign-in/email", s.logins.member, {});
  const body = (n: number) => JSON.stringify({ policy: "open", questions: Array.from({ length: n }, (_, i) => ({ kind: "text", prompt: `Q${i}` })) });
  expect((await request("/api/v1/join/settings", { method: "PUT", cookie: cookieOf(member), body: body(1) })).status).toBe(403);
  expect((await request("/api/v1/join/settings", { method: "PUT", cookie: admin, body: body(4) })).status).toBe(400);
});

test("invite-only: unknown emails cannot sign up; invited ones claim their profile with a verified email (code), not a password", async () => {
  await request("/api/v1/join/settings", { method: "PUT", cookie: admin, body: JSON.stringify({ policy: "invite", questions: [] }) });
  const stranger = await signUp(`stranger-${Date.now()}@example.com`);
  expect(stranger.res.status).toBe(403);

  const email = `invited-${Date.now()}@example.com`;
  const [profile] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `inv${Date.now()}`, displayName: "Invited", email }).returning();
  // A password proves nothing about the email: refused, the invited profile stays unclaimed.
  const withPassword = await signUp(email);
  expect(withPassword.res.status).toBe(403);
  expect((await withPassword.res.json() as any).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  expect((await db.select().from(schema.actors).where(eq(schema.actors.id, profile!.id)))[0]!.userId).toBeNull();
  // A code sent to the email signs them in and claims it.
  expect((await post("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }, {})).status).toBe(200);
  const otp = emails.findLast((m) => m.to === email)!.subject.match(/\d{6}/)![0];
  const res = await post("/api/auth/sign-in/email-otp", { email, otp }, {});
  expect(res.status).toBe(200);
  expect((await json(request("/api/v1/me", { cookie: cookieOf(res) }))).id).toBe(profile!.id);
  await request("/api/v1/join/settings", { method: "PUT", cookie: admin, body: JSON.stringify({ policy: "open", questions: [] }) });
});

test("email OTP signs the user in with a 6-digit code", async () => {
  const email = s.logins.member.email;
  expect((await post("/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }, {})).status).toBe(200);
  const otp = emails.findLast((m) => m.to === email)!.subject.match(/\d{6}/)![0];
  const res = await post("/api/auth/sign-in/email-otp", { email, otp }, {});
  expect(res.status).toBe(200);
  expect((await json(request("/api/v1/me", { cookie: cookieOf(res) }))).id).toBe(s.actors.member.id);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
