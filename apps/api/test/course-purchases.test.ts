import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { ensurePurchaser, fileForViewer, grantCoursePurchase, issueApiKey, revokeCoursePurchase } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Paid courses in the core (#33, #35, #36), without any payment module: the `paid` access rule (403 on lesson content
 * and on the course's private files for non-buyers), `purchase` enrollments that only refunds take back, the buyer
 * lookup by normalized email (banned emails refused, approval communities admit), and the public sales pages.
 */

setDefaultTimeout(60_000);
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
const slug = `purchases-${Date.now()}`;
// A second app with auth wired in, for the guest purchase tests that sign up and hold a session.
const origin = "http://localhost:5173";
let authApp: ReturnType<typeof createApp>;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, json: (await res.json()) as any };
}
const authRequest = (path: string, init: RequestInit & { cookie?: string } = {}) =>
  authApp.fetch(new Request(`http://test${path}`, { ...init, headers: { "content-type": "application/json", origin, ...(init.cookie ? { cookie: init.cookie } : {}), ...init.headers } }));
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const doc = (text: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function paidCourse(extra: Record<string, unknown> = {}) {
  const created = await call(s.keys.admin, "POST", "/courses", { name: `Paid ${n++}`, visibility: "open", access: "paid", publicSalesPage: true, ...extra });
  expect(created.status).toBe(200);
  const courseId = created.json.id as string;
  const section = await call(s.keys.admin, "POST", `/courses/${courseId}/sections`, { title: "One" });
  const lesson = await call(s.keys.admin, "POST", `/course-sections/${section.json.id}/lessons`, { title: "Lesson", blocks: [{ type: "text", doc: doc("secret body") }, { type: "video", url: "https://v.example.test/x.mp4", durationSeconds: 60 }] });
  await call(s.keys.admin, "POST", `/courses/${courseId}/publish`, { lessonIds: [lesson.json.id] });
  return { courseId, lessonId: lesson.json.id as string, slug: created.json.slug as string };
}

async function member(name: string, extra: Partial<typeof schema.actors.$inferInsert> = {}) {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, ...extra }).returning();
  return { ...actor!, key: await issueApiKey(db, { actorId: actor!.id, name: "t", scopes: { actions: ["*"] } }) };
}

beforeAll(async () => {
  s = await seed(db, slug);
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: [origin], communitySlug: slug, sendEmail: () => {} });
  authApp = createApp(db, [], { auth, corsOrigins: [origin] });
});
afterAll(() => db.$client.end());

test("paid access: 403 on lesson content and files for non-buyers; a purchase opens it; only refunds of `purchase` take it back", async () => {
  const c = await paidCourse();
  const buyer = await member("buyer");
  const detail = await call(buyer.key, "GET", `/courses/${c.courseId}`);
  expect(detail.json.lock).toEqual({ kind: "paid" });
  // No payment module: no price, nothing to buy (the apps show no buy button).
  expect(detail.json.purchase).toEqual({ priceDisplay: null, amount: null, currency: null, purchasable: false, owned: false, options: [] });
  expect(detail.json.slug).toBe(c.slug);
  const lesson = await call(buyer.key, "GET", `/course-lessons/${c.lessonId}`);
  expect(lesson.status).toBe(403);
  expect(lesson.json.data.reason).toBe("COURSE_LOCK_PAID");

  // A private file attached in the course space.
  const key = `${s.communityId}/${crypto.randomUUID()}.pdf`;
  await db.insert(schema.uploads).values({ communityId: s.communityId, ownerId: s.actors.admin.id, key, purpose: "post_attachment", contentType: "application/pdf", size: 1, filename: "slides.pdf", status: "ready", spaceId: c.courseId });
  const viewer = { id: buyer.id, communityId: s.communityId, kind: "human" as const, role: "member" as const, status: "active" as const };
  await expect(fileForViewer(db, viewer, key)).rejects.toThrow();

  expect(await grantCoursePurchase(db, { courseId: c.courseId, actorId: buyer.id })).toEqual({ granted: true });
  expect(await grantCoursePurchase(db, { courseId: c.courseId, actorId: buyer.id })).toEqual({ granted: false });
  expect((await call(buyer.key, "GET", `/course-lessons/${c.lessonId}`)).status).toBe(200);
  expect((await call(buyer.key, "GET", `/courses/${c.courseId}`)).json.purchase.owned).toBe(true);
  expect((await fileForViewer(db, viewer, key)).key).toBe(key);
  expect(await revokeCoursePurchase(db, { courseId: c.courseId, actorId: buyer.id })).toEqual({ revoked: true });
  expect((await call(buyer.key, "GET", `/course-lessons/${c.lessonId}`)).status).toBe(403);

  // A manual grant is not a purchase: revoking a purchase leaves it.
  const granted = await member("granted");
  expect((await call(s.keys.admin, "PATCH", `/courses/${c.courseId}/members/${granted.id}`, { unlockAll: false })).status).toBe(200);
  expect(await grantCoursePurchase(db, { courseId: c.courseId, actorId: granted.id })).toEqual({ granted: false });
  expect(await revokeCoursePurchase(db, { courseId: c.courseId, actorId: granted.id })).toEqual({ revoked: false });
  expect((await call(granted.key, "GET", `/course-lessons/${c.lessonId}`)).status).toBe(200);
});

test("buyers by normalized email: existing members are matched, new emails get an account and an active member, banned emails are refused", async () => {
  // A pre-created (imported) member: the purchase goes on it, with no account made or linked (the payer's email is unproven).
  const existing = await member("existing", { email: `existing-${crypto.randomUUID().slice(0, 8)}@example.test` });
  const found = await ensurePurchaser(db, { communityId: s.communityId, email: `  ${existing.email!.toUpperCase()} ` });
  expect(found).toMatchObject({ status: "ok", createdUser: false, createdMember: false, userId: null });
  if (found.status === "ok") expect(found.actor.id).toBe(existing.id);
  expect(await db.select().from(schema.users).where(eq(schema.users.email, existing.email!))).toHaveLength(0);
  // The same email again: the same member, still unclaimed.
  const again = await ensurePurchaser(db, { communityId: s.communityId, email: existing.email! });
  expect(again).toMatchObject({ status: "ok", createdUser: false, createdMember: false, userId: null });

  await db.update(schema.communities).set({ joinPolicy: "approval" }).where(eq(schema.communities.id, s.communityId));
  const email = `Fresh-${crypto.randomUUID().slice(0, 6)}@Example.test`;
  const fresh = await ensurePurchaser(db, { communityId: s.communityId, email, name: "Fresh Buyer" });
  expect(fresh).toMatchObject({ status: "ok", createdUser: true, createdMember: true });
  if (fresh.status === "ok") {
    expect(fresh.actor.status).toBe("active");
    expect(fresh.actor.email).toBe(email.toLowerCase());
  }
  // A pending applicant who pays is admitted.
  const pendingEmail = `pending-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const [user] = await db.insert(schema.users).values({ id: Bun.randomUUIDv7(), name: "Pending", email: pendingEmail }).returning();
  const [pending] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `pending${n++}`, displayName: "Pending", email: pendingEmail, userId: user!.id, status: "pending" }).returning();
  const admitted = await ensurePurchaser(db, { communityId: s.communityId, email: pendingEmail });
  expect(admitted).toMatchObject({ status: "ok", admitted: true });
  const [after] = await db.select().from(schema.actors).where(eq(schema.actors.id, pending!.id));
  expect(after?.status).toBe("active");
  await db.update(schema.communities).set({ joinPolicy: "open" }).where(eq(schema.communities.id, s.communityId));

  const banned = await member("banned", { email: `banned-${crypto.randomUUID().slice(0, 8)}@example.test`, status: "banned" });
  expect((await ensurePurchaser(db, { communityId: s.communityId, email: ` ${banned.email!.toUpperCase()}` })).status).toBe("banned");
  const users = await db.select().from(schema.users).where(eq(schema.users.email, banned.email!));
  expect(users).toHaveLength(0);
});

test("a payment never hands out a pre-created admin: no account, the role and the unclaimed profile stay; a payment-made account claims nothing", async () => {
  const adminEmail = `owner-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const admin = await member("owner", { email: adminEmail, role: "admin" });
  const paid = await ensurePurchaser(db, { communityId: s.communityId, email: adminEmail.toUpperCase() });
  expect(paid).toMatchObject({ status: "ok", createdUser: false, userId: null });
  if (paid.status === "ok") expect(paid.actor.id).toBe(admin.id);
  const [after] = await db.select().from(schema.actors).where(eq(schema.actors.id, admin.id));
  expect(after).toMatchObject({ role: "admin", userId: null });
  expect(await db.select().from(schema.users).where(eq(schema.users.email, adminEmail))).toHaveLength(0);

  // An account a payment made earlier (unverified, no password) does not claim a profile pre-created afterwards either.
  const email = `later-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const first = await ensurePurchaser(db, { communityId: s.communityId, email });
  expect(first).toMatchObject({ status: "ok", createdUser: true, createdMember: true });
  const [other] = await db.insert(schema.communities).values({ slug: `purchases-other-${crypto.randomUUID()}`, name: "Other" }).returning();
  const [invitedAdmin] = await db.insert(schema.actors).values({ communityId: other!.id, kind: "human", handle: "boss", displayName: "Boss", email, role: "admin" }).returning();
  const second = await ensurePurchaser(db, { communityId: other!.id, email });
  expect(second).toMatchObject({ status: "ok", createdUser: false, userId: null });
  if (second.status === "ok") expect(second.actor.id).toBe(invitedAdmin!.id);
  const [boss] = await db.select().from(schema.actors).where(eq(schema.actors.id, invitedAdmin!.id));
  expect(boss).toMatchObject({ role: "admin", userId: null });
  await db.delete(schema.communities).where(eq(schema.communities.id, other!.id));
});

test("public sales pages need the sales page on and a non-secret space; they show titles and lengths only", async () => {
  const c = await paidCourse({ subtitle: "Sub", outcomes: ["Ship it"] });
  const hidden = await paidCourse({ publicSalesPage: false });
  const res = await app.fetch(new Request(`http://test/api/public/courses?community=${slug}`));
  const list = (await res.json()) as any;
  expect(list.items.map((i: any) => i.slug)).toContain(c.slug);
  expect(list.items.map((i: any) => i.slug)).not.toContain(hidden.slug);
  const page = await app.fetch(new Request(`http://test/api/public/courses/${c.slug}?community=${slug}`));
  const text = await page.text();
  expect(page.status).toBe(200);
  expect(text).not.toContain("secret body");
  expect(text).not.toContain("x.mp4");
  expect(JSON.parse(text)).toMatchObject({ subtitle: "Sub", outcomes: ["Ship it"], offer: null, sections: [{ title: "One", lessons: [{ title: "Lesson", durationSeconds: 60, isPreview: false, hasVideo: true }] }] });
  expect((await app.fetch(new Request(`http://test/api/public/courses/${hidden.slug}?community=${slug}`))).status).toBe(404);
  // Slugs: lowercase and unique in the community.
  expect((await call(s.keys.admin, "PATCH", `/courses/${hidden.courseId}`, { slug: c.slug })).status).toBe(409);
  expect((await call(s.keys.admin, "PATCH", `/courses/${hidden.courseId}`, { slug: "Not OK!" })).status).toBe(400);
  const renamed = await call(s.keys.admin, "PATCH", `/courses/${hidden.courseId}`, { slug: "brand-new-slug-" + n });
  expect(renamed.json.slug).toBe("brand-new-slug-" + n);
  const [row] = await db.select().from(schema.courses).where(and(eq(schema.courses.spaceId, hidden.courseId)));
  expect(row?.slug).toBe("brand-new-slug-" + n);
});

/** An unverified password account for `email` with a live session, as a stranger's sign-up leaves it. */
async function passwordAccount(email: string) {
  const res = await authRequest("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ email, password: "password123", name: "Squatter" }) });
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  return { cookie, user: user! };
}

test("a guest payment with an email someone registered unverified takes away their way in, and the buyer's access is not theirs (#46)", async () => {
  const c = await paidCourse();
  const email = `squat-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const squatter = await passwordAccount(email);
  expect(squatter.user.emailVerified).toBe(false);
  expect(await db.select().from(schema.accounts).where(eq(schema.accounts.userId, squatter.user.id))).toHaveLength(1);
  // The stranger is a member and can read /me; the paid course is closed to them before the purchase.
  expect((await authRequest("/api/v1/me", { cookie: squatter.cookie })).status).toBe(200);
  const buyer = await ensurePurchaser(db, { communityId: s.communityId, email });
  expect(buyer).toMatchObject({ status: "ok", createdUser: false });
  expect(await grantCoursePurchase(db, { courseId: c.courseId, actorId: buyer.status === "ok" ? buyer.actor.id : "" })).toEqual({ granted: true });

  // The account's password (and every other sign-in method) and its sessions are gone, so the squatter's cookie is dead.
  expect(await db.select().from(schema.accounts).where(eq(schema.accounts.userId, squatter.user.id))).toHaveLength(0);
  expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, squatter.user.id))).toHaveLength(0);
  expect((await authRequest("/api/v1/me", { cookie: squatter.cookie })).status).toBe(401);
  // The account still owns the member the purchase went on; the email's owner signs in with a code or link.
  if (buyer.status === "ok") expect(buyer.actor.userId).toBe(squatter.user.id);
});

test("a verified account buying as a guest keeps its purchase and its sessions (#46)", async () => {
  const email = `verified-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const [user] = await db.insert(schema.users).values({ id: Bun.randomUUIDv7(), name: "Verified", email, emailVerified: true }).returning();
  await db.insert(schema.accounts).values({ id: Bun.randomUUIDv7(), userId: user!.id, accountId: user!.id, providerId: "credential", password: "hash" });
  await db.insert(schema.sessions).values({ id: Bun.randomUUIDv7(), userId: user!.id, token: crypto.randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) });

  const buyer = await ensurePurchaser(db, { communityId: s.communityId, email });
  expect(buyer).toMatchObject({ status: "ok", createdUser: false });
  if (buyer.status === "ok") expect(buyer.actor.userId).toBe(user!.id);
  expect(await db.select().from(schema.accounts).where(eq(schema.accounts.userId, user!.id))).toHaveLength(1);
  expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, user!.id))).toHaveLength(1);
});

test("an account an earlier guest purchase made keeps its session when the buyer pays again (#46)", async () => {
  const email = `guest-again-${crypto.randomUUID().slice(0, 8)}@example.test`;
  const first = await ensurePurchaser(db, { communityId: s.communityId, email });
  expect(first).toMatchObject({ status: "ok", createdUser: true });
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  // A guest checkout signs the buyer in through a session, still with no password account.
  await db.insert(schema.sessions).values({ id: Bun.randomUUIDv7(), userId: user!.id, token: crypto.randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) });

  const again = await ensurePurchaser(db, { communityId: s.communityId, email });
  expect(again).toMatchObject({ status: "ok", createdUser: false });
  if (again.status === "ok") expect(again.actor.id).toBe(first.status === "ok" ? first.actor.id : "");
  expect(await db.select().from(schema.sessions).where(eq(schema.sessions.userId, user!.id))).toHaveLength(1);
});
