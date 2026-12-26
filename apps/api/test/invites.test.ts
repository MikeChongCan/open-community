import { afterAll, beforeAll, expect, test } from "bun:test";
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
let auth: ReturnType<typeof createAuth>;
let admin: string;
let mia: string;
let n = 0;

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
const put = (path: string, body: unknown, auth: { cookie?: string; key?: string }) =>
  request(path, { method: "PUT", body: JSON.stringify(body), ...auth });
const email = (name: string) => `${name}-${Date.now()}-${n++}@example.com`;

async function signUp(address: string, invite?: string) {
  const res = await post("/api/auth/sign-up/email", { email: address, password: "password123", name: "Newcomer" }, invite ? { cookie: `terminus_invite=${invite}` } : {});
  return { res, cookie: cookieOf(res) };
}
const setPolicy = (policy: "open" | "approval" | "invite") => put("/api/v1/join/settings", { policy, questions: [] }, { cookie: admin });

beforeAll(async () => {
  const slug = `invites-${Date.now()}`;
  s = await seed(db, slug);
  auth = createAuth({
    db,
    baseURL: "http://test",
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [origin],
    communitySlug: slug,
    sendEmail: (m) => void emails.push(m),
  });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
  admin = cookieOf(await post("/api/auth/sign-in/email", s.logins.admin, {}));
  mia = cookieOf(await post("/api/auth/sign-in/email", s.logins.member, {}));
});

test("invite links: access groups, use limits, revoking, and getting past invite-only", async () => {
  const [vip] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `vip-${n++}`, name: "VIP", visibility: "private" }).returning();
  const group = await json(post("/api/v1/access-groups", { name: `Cohort ${n++}`, spaceIds: [vip!.id] }, { cookie: admin }));

  // Only admins create links.
  expect((await post("/api/v1/invite-links", {}, { cookie: mia })).status).toBe(403);
  const link = await json(post("/api/v1/invite-links", { label: "Spring", accessGroupIds: [group.id], expiresInDays: 7, maxUses: 1 }, { cookie: admin }));
  expect(link).toMatchObject({ label: "Spring", maxUses: 1, useCount: 0, problem: null, accessGroups: [{ id: group.id }] });

  // The public preview shows the community, not the groups.
  const preview = await json(request(`/api/public/invites/${link.token}`));
  expect(preview).toEqual({ valid: true, problem: null, community: { name: "Demo Community", logoUrl: null } });
  expect((await json(request("/api/public/invites/nope"))).problem).toBe("not_found");

  await setPolicy("invite");
  expect((await signUp(email("stranger"))).res.status).toBe(403);
  const invited = await signUp(email("linked"), link.token);
  expect(invited.res.status).toBe(200);
  // Signed up through the link but not yet accepted: waiting, like an applicant.
  expect((await json(request("/api/v1/me", { cookie: invited.cookie }))).status).toBe("pending");
  expect((await request("/api/v1/spaces", { cookie: invited.cookie })).status).toBe(403);
  const accepted = await json(post("/api/v1/invites/accept", { token: link.token }, { cookie: invited.cookie }));
  expect(accepted.gainedSpaceIds).toContain(vip!.id);
  expect((await json(request("/api/v1/me", { cookie: invited.cookie }))).status).toBe("active");
  const access = await json(request("/api/v1/me/access", { cookie: invited.cookie }));
  expect(access.accessGroups).toMatchObject([{ id: group.id, source: "invite" }]);

  // One use only: the next person cannot sign up with it, nor can an existing member use it.
  expect((await signUp(email("late"), link.token)).res.status).toBe(403);
  expect((await post("/api/v1/invites/accept", { token: link.token }, { cookie: mia })).status).toBe(403);
  const listed = (await json(request("/api/v1/invite-links", { cookie: admin }))).items.find((l: any) => l.id === link.id);
  expect(listed).toMatchObject({ useCount: 1, problem: "used_up" });

  // Revoked links stop working; existing members can still gain groups from working links.
  const open = await json(post("/api/v1/invite-links", { accessGroupIds: [group.id] }, { cookie: admin }));
  expect((await post(`/api/v1/invite-links/${open.id}/revoke`, {}, { cookie: mia })).status).toBe(403);
  expect((await post(`/api/v1/invite-links/${open.id}/revoke`, {}, { cookie: admin })).status).toBe(200);
  expect((await json(request(`/api/public/invites/${open.token}`))).problem).toBe("revoked");
  expect((await post("/api/v1/invites/accept", { token: open.token }, { cookie: mia })).status).toBe(403);
  const another = await json(post("/api/v1/invite-links", { accessGroupIds: [group.id] }, { cookie: admin }));
  expect((await json(post("/api/v1/invites/accept", { token: another.token }, { cookie: mia }))).gainedSpaceIds).toEqual([vip!.id]);
  // Accepting again changes nothing and does not count as a use.
  await post("/api/v1/invites/accept", { token: another.token }, { cookie: mia });
  expect((await json(request("/api/v1/invite-links", { cookie: admin }))).items.find((l: any) => l.id === another.id).useCount).toBe(1);

  // Signed up with a link but never accepted it: invite-only communities take no join requests.
  const third = await json(post("/api/v1/invite-links", {}, { cookie: admin }));
  const unaccepted = await signUp(email("unaccepted"), third.token);
  expect((await post("/api/v1/join", { answers: [] }, { cookie: unaccepted.cookie })).status).toBe(403);
  await setPolicy("open");
});

test("invite links admit pending applicants, but not ones rejected without a retry", async () => {
  await setPolicy("approval");
  const link = await json(post("/api/v1/invite-links", {}, { cookie: admin }));
  const waiting = await signUp(email("waiting"));
  await post("/api/v1/join", { answers: [] }, { cookie: waiting.cookie });
  expect((await post("/api/v1/invites/accept", { token: link.token }, { cookie: waiting.cookie })).status).toBe(200);
  expect((await request("/api/v1/spaces", { cookie: waiting.cookie })).status).toBe(200);
  // Their open request was settled by the invite.
  expect((await json(request("/api/v1/join", { cookie: waiting.cookie }))).request.status).toBe("approved");

  const refused = await signUp(email("refused"));
  const req = await json(post("/api/v1/join", { answers: [] }, { cookie: refused.cookie }));
  await post(`/api/v1/join/requests/${req.id}/review`, { decision: "reject", reapplyAfterDays: null }, { cookie: admin });
  expect((await post("/api/v1/invites/accept", { token: link.token }, { cookie: refused.cookie })).status).toBe(403);
  expect((await post("/api/v1/join", { answers: [] }, { cookie: refused.cookie })).status).toBe(403);
  await setPolicy("open");
});

test("CSV invites create invited members who skip approval when they sign in with a code", async () => {
  await setPolicy("approval");
  const [a, b] = [email("csv-a"), email("csv-b")];
  expect((await post("/api/v1/invites/email", { invitees: [{ email: a }] }, { cookie: mia })).status).toBe(403);
  const result = await json(
    post(
      "/api/v1/invites/email",
      { invitees: [{ email: a, name: "Ann" }, { email: b.toUpperCase() }, { email: a }, { email: "not-an-email" }, { email: s.logins.member.email }] },
      { cookie: admin },
    ),
  );
  expect(result.invited).toEqual([a, b]);
  expect(result.skipped.map((x: any) => x.reason).sort()).toEqual(["duplicate", "exists", "invalid"]);
  expect(result.undelivered).toEqual([]);
  const mail = emails.find((m) => m.to === a)!;
  expect(mail.subject).toContain("Demo Community");
  expect(mail.text).toContain(`${origin}/login?mode=otp&email=`);

  const invitedList = await json(request("/api/v1/members?state=invited", { cookie: admin }));
  expect(invitedList.items.map((m: any) => m.email)).toEqual(expect.arrayContaining([a, b]));
  expect(invitedList.items.every((m: any) => m.state === "invited")).toBe(true);
  expect((await request("/api/v1/members", { cookie: mia })).status).toBe(403);

  // Signing in with a code creates the account and claims the invited profile: active straight away.
  await post("/api/auth/email-otp/send-verification-otp", { email: a, type: "sign-in" }, {});
  const otp = emails.findLast((m) => m.to === a)!.subject.match(/\d{6}/)![0];
  const res = await post("/api/auth/sign-in/email-otp", { email: a, otp }, {});
  expect(res.status).toBe(200);
  const me = await json(request("/api/v1/me", { cookie: cookieOf(res) }));
  expect(me).toMatchObject({ displayName: "Ann", status: "active" });
  const active = await json(request("/api/v1/members?state=active", { cookie: admin }));
  expect(active.items.find((m: any) => m.email === a)?.state).toBe("active");
  await setPolicy("open");
});

test("banned members are shut out and cannot apply again; only human admins ban", async () => {
  await setPolicy("approval");
  const person = await signUp(email("banned"));
  const me = await json(request("/api/v1/me", { cookie: person.cookie }));
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "mod", scopes: { actions: ["members.write"] } });
  expect((await put(`/api/v1/members/${me.id}/status`, { status: "banned" }, { key: agentKey })).status).toBe(403);
  expect((await put(`/api/v1/members/${me.id}/status`, { status: "banned" }, { cookie: mia })).status).toBe(403);
  expect((await put(`/api/v1/members/${me.id}/status`, { status: "banned" }, { cookie: admin })).status).toBe(200);

  const blocked = await post("/api/v1/join", { answers: [] }, { cookie: person.cookie });
  expect(blocked.status).toBe(403);
  expect((await blocked.json()) as any).toMatchObject({ code: "BANNED" });
  const link = await json(post("/api/v1/invite-links", {}, { cookie: admin }));
  expect((await post("/api/v1/invites/accept", { token: link.token }, { cookie: person.cookie })).status).toBe(403);
  expect((await json(request("/api/v1/members?state=banned", { cookie: admin }))).items.map((m: any) => m.actor.id)).toContain(me.id);

  // Reinstated members are active again.
  expect((await put(`/api/v1/members/${me.id}/status`, { status: "active" }, { cookie: admin })).status).toBe(200);
  expect((await request("/api/v1/me", { cookie: person.cookie })).status).toBe(200);
  await setPolicy("open");
});

test("private spaces: request, moderators decide, and the reapply rule", async () => {
  const [lab] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `lab-${n++}`, name: "Lab", visibility: "private" }).returning();
  // Mia moderates the space without being community staff.
  await db.insert(schema.spaceMembers).values({ spaceId: lab!.id, actorId: s.actors.member.id, role: "moderator" });
  const alice = await signUp(email("alice"));
  const bob = await signUp(email("bob"));

  // Private spaces are not joined directly (and stay unreadable to non-members).
  expect((await post(`/api/v1/spaces/${lab!.id}/join`, {}, { cookie: alice.cookie })).status).toBe(403);
  const [club] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "posts", slug: `club-${n++}`, name: "Club" }).returning();
  expect((await post(`/api/v1/spaces/${club!.id}/join-requests`, {}, { cookie: alice.cookie })).status).toBe(400);
  expect((await post(`/api/v1/spaces/${s.spaces.general.id}/join-requests`, {}, { cookie: alice.cookie })).status).toBe(409);
  expect((await post(`/api/v1/spaces/${s.spaces.staff.id}/join-requests`, {}, { cookie: alice.cookie })).status).toBe(404);
  const req = await json(post(`/api/v1/spaces/${lab!.id}/join-requests`, { message: "I build robots" }, { cookie: alice.cookie }));
  expect(req).toMatchObject({ status: "pending", message: "I build robots" });
  expect((await post(`/api/v1/spaces/${lab!.id}/join-requests`, {}, { cookie: alice.cookie })).status).toBe(409);
  expect((await json(request(`/api/v1/spaces/${lab!.id}/join-requests/mine`, { cookie: alice.cookie }))).request.id).toBe(req.id);

  // The space moderator and community staff hear about it; other members cannot see the queue.
  const notes = await json(request("/api/v1/notifications", { cookie: mia }));
  expect(notes.items.find((x: any) => x.type === "space.join_requested")?.data).toMatchObject({ spaceId: lab!.id });
  expect((await json(request("/api/v1/notifications", { cookie: admin }))).items.some((x: any) => x.type === "space.join_requested")).toBe(true);
  expect((await request("/api/v1/space-join-requests", { cookie: bob.cookie })).status).toBe(403);
  const queue = await json(request("/api/v1/space-join-requests", { cookie: mia }));
  expect(queue.items.map((r: any) => r.id)).toEqual([req.id]);
  expect(queue.items[0]).toMatchObject({ space: { id: lab!.id }, requester: { displayName: "Newcomer" } });

  // Agents never decide.
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "spaces", scopes: { actions: ["spaces.review"] } });
  expect((await post(`/api/v1/space-join-requests/${req.id}/review`, { decision: "approve" }, { key: agentKey })).status).toBe(403);
  expect((await post(`/api/v1/space-join-requests/${req.id}/review`, { decision: "approve" }, { cookie: bob.cookie })).status).toBe(403);

  // Rejected without a retry: Alice cannot ask again.
  expect((await post(`/api/v1/space-join-requests/${req.id}/review`, { decision: "reject", note: "Members only", reapplyAfterDays: null }, { cookie: mia })).status).toBe(200);
  expect((await post(`/api/v1/space-join-requests/${req.id}/review`, { decision: "approve" }, { cookie: admin })).status).toBe(409);
  expect((await post(`/api/v1/spaces/${lab!.id}/join-requests`, {}, { cookie: alice.cookie })).status).toBe(403);
  const aliceNotes = await json(request("/api/v1/notifications", { cookie: alice.cookie }));
  expect(aliceNotes.items[0]).toMatchObject({ type: "space.join_rejected", data: { note: "Members only" } });

  // Bob is approved by a community admin and can read the space.
  const bobReq = await json(post(`/api/v1/spaces/${lab!.id}/join-requests`, {}, { cookie: bob.cookie }));
  expect((await request(`/api/v1/spaces/${lab!.id}/posts`, { cookie: bob.cookie })).status).toBe(403);
  expect((await post(`/api/v1/space-join-requests/${bobReq.id}/review`, { decision: "approve" }, { cookie: admin })).status).toBe(200);
  expect((await request(`/api/v1/spaces/${lab!.id}/posts`, { cookie: bob.cookie })).status).toBe(200);
  expect((await json(request("/api/v1/notifications", { cookie: bob.cookie }))).items[0].type).toBe("space.join_approved");
  const access = await json(request("/api/v1/me/access", { cookie: bob.cookie }));
  expect(access.spaces.find((x: any) => x.space.id === lab!.id)).toMatchObject({ source: "manual", canLeave: true });
});

test("with Turnstile on, a signed-in browser accepts an invite only after the human check", async () => {
  const guarded = createApp(db, [], { auth, corsOrigins: [origin], turnstile: { siteKey: "site-key", verify: async (token) => token === "human" } });
  const link = await json(post("/api/v1/invite-links", {}, { cookie: admin }));
  const accept = (path: string, body: unknown, headers: Record<string, string>) =>
    guarded.fetch(new Request(`http://test${path}`, { method: "POST", headers: { "content-type": "application/json", origin, ...headers }, body: JSON.stringify(body) }));
  for (const captcha of [{}, { "x-captcha-response": "robot" }] as Record<string, string>[]) {
    const rest = await accept("/api/v1/invites/accept", { token: link.token }, { cookie: mia, ...captcha });
    expect(rest.status).toBe(403);
    expect(await rest.json()).toMatchObject({ data: { reason: "CAPTCHA_FAILED" } });
    const rpc = await accept("/rpc/invites/accept", { json: { token: link.token } }, { cookie: mia, ...captcha });
    expect(rpc.status).toBe(403);
    expect(await rpc.json()).toMatchObject({ json: { data: { reason: "CAPTCHA_FAILED" } } });
  }
  expect((await accept("/rpc/invites/accept", { json: { token: link.token } }, { cookie: mia, "x-captcha-response": "human" })).status).toBe(200);
  // An API key has no browser to check: it gets the refusal it always got.
  const viaKey = await accept("/api/v1/invites/accept", { token: link.token }, { authorization: `Bearer ${s.keys.member}` });
  expect(await viaKey.json()).toMatchObject({ data: { reason: "INVITES_ACCEPTED_PEOPLE_APP" } });
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
