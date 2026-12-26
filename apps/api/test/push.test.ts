import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { checkPushReceipts, deliverNotifications, expoPushSender, issueApiKey, notificationEventHandlers, recordPaidAccessEnded, recordSubscriptionCancelFailed, type PushMessage, type PushReceipt, type PushSender } from "@terminus/core";
import { connectionOptions, createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Push: Expo receipts prune dead devices; going live and purchases reach phones per preferences. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** A fake Expo: every send gets a ticket; receipts answer from `receipts`. */
function fakeExpo(receipts: Map<string, PushReceipt>) {
  const sent: PushMessage[] = [];
  const sender: PushSender = {
    async send(messages) {
      sent.push(...messages);
      return messages.map((m) => ({ token: m.to, ok: true, ticketId: `ticket-${m.to}-${n++}` }));
    },
    async receipts(ids) {
      return new Map(ids.flatMap((id) => (receipts.has(id) ? [[id, receipts.get(id)!] as const] : [])));
    },
  };
  return { sender, sent };
}

async function pushNotification(token: string) {
  await db.insert(schema.pushTokens).values({ token, actorId: s.actors.member.id, platform: "ios" }).onConflictDoNothing();
  const [row] = await db
    .insert(schema.notifications)
    .values({ recipientId: s.actors.member.id, actorId: s.actors.admin.id, type: "post.commented", category: "activity", subjectType: "post", subjectId: s.spaces.general.id, inApp: true, email: false, push: true })
    .returning();
  return row!.id;
}

beforeAll(async () => {
  s = await seed(db, `push-${Date.now()}`);
});

test("receipts saying DeviceNotRegistered forget the device; tickets are kept until their receipt arrives", async () => {
  const dead = `ExponentPushToken[dead-${Date.now()}]`;
  const alive = `ExponentPushToken[alive-${Date.now()}]`;
  const receipts = new Map<string, PushReceipt>();
  const expo = fakeExpo(receipts);
  await deliverNotifications(db, [await pushNotification(dead)], { push: expo.sender });
  const tickets = await db.select().from(schema.pushTickets).where(eq(schema.pushTickets.token, dead));
  expect(tickets).toHaveLength(1);
  await db.insert(schema.pushTokens).values({ token: alive, actorId: s.actors.member.id, platform: "ios" });

  // Too early: Expo has no receipt yet, nothing is read.
  expect(await checkPushReceipts(db, expo.sender)).toEqual({ checked: 0, forgotten: 0 });

  const later = new Date(Date.now() + 16 * 60_000);
  for (const t of await db.select().from(schema.pushTickets)) {
    receipts.set(t.id, t.token === dead ? { ok: false, unregistered: true, error: "not registered" } : { ok: true });
  }
  const result = await checkPushReceipts(db, expo.sender, later);
  expect(result.forgotten).toBe(1);
  expect(await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.token, dead))).toEqual([]);
  expect(await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.token, alive))).toHaveLength(1);
  expect(await db.select().from(schema.pushTickets).where(eq(schema.pushTickets.token, dead))).toEqual([]);
});

test("tickets without a receipt after 24 hours are dropped", async () => {
  await db.insert(schema.pushTickets).values({ id: `old-${Date.now()}`, token: "ExponentPushToken[old]", createdAt: new Date(Date.now() - 25 * 3_600_000) });
  await checkPushReceipts(db, fakeExpo(new Map()).sender);
  expect(await db.select().from(schema.pushTickets).where(eq(schema.pushTickets.token, "ExponentPushToken[old]"))).toEqual([]);
});

test("the Expo sender reads tickets and receipts in Expo's format", async () => {
  const calls: { url: string; body: any }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body });
    if (url.endsWith("/send")) return Response.json({ data: [{ status: "ok", id: "t1" }, { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } }] });
    return Response.json({ data: { t1: { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } } });
  }) as unknown as typeof globalThis.fetch;
  const sender = expoPushSender({ fetch, accessToken: "secret" });
  const sent = await sender.send([
    { to: "a", title: "t", body: "b", data: {} },
    { to: "b", title: "t", body: "b", data: {} },
  ]);
  expect(sent).toEqual([
    { token: "a", ok: true, ticketId: "t1" },
    { token: "b", ok: false, unregistered: true, error: "gone" },
  ]);
  const receipts = await sender.receipts!(["t1", "t2"]);
  expect(calls[1]).toEqual({ url: "https://exp.host/--/api/v2/push/getReceipts", body: { ids: ["t1", "t2"] } });
  expect([...receipts]).toEqual([["t1", { ok: false, unregistered: true, error: "gone" }]]);
});

test("going live tells the event's space (in-app and push), not the host", async () => {
  const space = await call(s.keys.admin, "POST", "/spaces", { type: "events", name: `Live ${n++}`, visibility: "open" });
  await db.insert(schema.spaceMembers).values({ spaceId: space.json.id, actorId: s.actors.member.id }).onConflictDoNothing();
  const ev = await call(s.keys.admin, "POST", "/events", {
    spaceId: space.json.id,
    title: "Office hours",
    body: doc("come"),
    startsAt: new Date(Date.now() + 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + 7_200_000).toISOString(),
    timezone: "UTC",
    location: { type: "online", url: "https://zoom.example/j/1" },
  });
  expect((await call(s.keys.admin, "POST", `/events/${ev.json.id}/live/start`)).status).toBe(200);
  expect((await call(s.keys.admin, "POST", `/events/${ev.json.id}/live/start`)).status).toBe(200);
  const rows = await db.select().from(schema.notifications).where(and(eq(schema.notifications.type, "live.started"), eq(schema.notifications.subjectId, ev.json.id)));
  expect(rows.map((r) => ({ to: r.recipientId, inApp: r.inApp, push: r.push, email: r.email }))).toEqual([{ to: s.actors.member.id, inApp: true, push: true, email: false }]);
  const listed = (await call(s.keys.member, "GET", "/notifications?filter=events")).json.items;
  expect(listed.map((x: any) => x.type)).toContain("live.started");
});

test("a completed purchase reaches the buyer in-app and by push (never email), once per order", async () => {
  const course = await call(s.keys.admin, "POST", "/courses", { name: `Course ${n++}` });
  expect(course.status).toBe(200);
  const [handler] = notificationEventHandlers({})["purchase.completed"]!;
  const event = {
    id: "1",
    type: "purchase.completed",
    communityId: s.communityId,
    actorId: s.actors.member.id,
    subjectType: "course",
    subjectId: course.json.id,
    payload: { email: "m@example.com", mode: "payment", orderId: `order-${n++}` },
    createdAt: new Date(),
  };
  await handler!(event, { db });
  await handler!(event, { db });
  const rows = await db.select().from(schema.notifications).where(and(eq(schema.notifications.type, "purchase.completed"), eq(schema.notifications.subjectId, course.json.id)));
  expect(rows.map((r) => ({ to: r.recipientId, inApp: r.inApp, push: r.push, email: r.email }))).toEqual([{ to: s.actors.member.id, inApp: true, push: true, email: false }]);
  expect(rows[0]!.data).toMatchObject({ name: course.json.name });
});

test("a device registered again after a failed push keeps its token when the late receipt arrives", async () => {
  const token = `ExponentPushToken[back-${Date.now()}]`;
  const receipts = new Map<string, PushReceipt>();
  const expo = fakeExpo(receipts);
  await deliverNotifications(db, [await pushNotification(token)], { push: expo.sender });
  const [ticket] = await db.select().from(schema.pushTickets).where(eq(schema.pushTickets.token, token));
  await db.update(schema.pushTokens).set({ lastSeenAt: new Date(ticket!.createdAt.getTime() + 60_000) }).where(eq(schema.pushTokens.token, token));
  receipts.set(ticket!.id, { ok: false, unregistered: true, error: "not registered" });
  await checkPushReceipts(db, expo.sender, new Date(Date.now() + 16 * 60_000));
  expect(await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.token, token))).toHaveLength(1);
  expect(await db.select().from(schema.pushTickets).where(eq(schema.pushTickets.id, ticket!.id))).toEqual([]);
});

test("the Expo sender gives up on a stalled request instead of waiting forever", async () => {
  const signals: unknown[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    signals.push(init.signal);
    return url.endsWith("/send") ? Response.json({ data: [{ status: "ok", id: "t1" }] }) : Response.json({ data: {} });
  }) as unknown as typeof globalThis.fetch;
  const sender = expoPushSender({ fetch });
  await sender.send([{ to: "a", title: "t", body: "b", data: {} }]);
  await sender.receipts!(["t1"]);
  expect(signals).toHaveLength(2);
  for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
});

test("the app badge leaves out unread notifications from someone the member blocked", async () => {
  const token = `ExponentPushToken[badge-${Date.now()}]`;
  const other = await call(s.keys.admin, "POST", "/spaces", { type: "posts", name: `Badge ${n++}`, visibility: "open" });
  const [stranger] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `stranger${n++}`, displayName: "Stranger" }).returning();
  await db.update(schema.notifications).set({ readAt: new Date() }).where(eq(schema.notifications.recipientId, s.actors.member.id));
  await db.insert(schema.notifications).values({ recipientId: s.actors.member.id, actorId: stranger!.id, type: "post.commented", category: "activity", subjectType: "space", subjectId: other.json.id, inApp: true, email: false, push: false });
  await db.insert(schema.actorBlocks).values({ blockerId: s.actors.member.id, blockedId: stranger!.id });
  const expo = fakeExpo(new Map());
  await deliverNotifications(db, [await pushNotification(token)], { push: expo.sender });
  expect(expo.sent.filter((m) => m.to === token).map((m) => m.badge)).toEqual([1]);
});

test("the app badge counts what the member's list shows, also about a post whose author is hidden", async () => {
  const space = (await call(s.keys.admin, "POST", "/spaces", { type: "posts", name: `Badge ${n++}`, visibility: "open" })).json.id as string;
  const person = async (displayName: string, role: "member" | "moderator" = "member") => {
    const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `badge${Date.now()}${n++}`, displayName, role }).returning();
    await db.insert(schema.spaceMembers).values({ spaceId: space, actorId: actor!.id });
    return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
  };
  const writer = await person("Writer");
  const [follower, moderator] = [await person("Follower"), await person("Moderator", "moderator")];
  for (const who of [follower, moderator]) {
    expect((await call(who.key, "POST", `/members/${writer.id}/follow`)).status).toBe(200);
    await db.insert(schema.pushTokens).values({ token: `ExponentPushToken[${who.id}]`, actorId: who.id, platform: "ios" });
  }
  // "Someone you follow posted", then a second post whose push carries the badge.
  const first = (await call(writer.key, "POST", `/spaces/${space}/posts`, { title: "One", body: doc("one") })).json.id as string;
  await call(s.keys.admin, "PATCH", `/posts/${first}/moderation`, { authorHidden: true });
  await call(writer.key, "POST", `/spaces/${space}/posts`, { title: "Two", body: doc("two") });
  // A space they left is gone from the list, so it is from the badge.
  const left = (await call(s.keys.admin, "POST", "/spaces", { type: "posts", name: `Left ${n++}`, visibility: "secret" })).json.id as string;
  for (const who of [follower, moderator]) await db.insert(schema.notifications).values({ recipientId: who.id, actorId: s.actors.admin.id, type: "post.published", category: "new_posts", spaceId: left, subjectType: "post", subjectId: first, inApp: true });

  const badge = async (who: { id: string; key: string }) => {
    const [last] = await db
      .insert(schema.notifications)
      .values({ recipientId: who.id, actorId: s.actors.admin.id, type: "post.commented", category: "activity", subjectType: "space", subjectId: space, inApp: true, push: true })
      .returning();
    const expo = fakeExpo(new Map());
    await deliverNotifications(db, [last!.id], { push: expo.sender });
    const { all } = (await call(who.key, "GET", "/notifications/counts")).json;
    return { badge: expo.sent[0]!.badge, all };
  };
  // The moderator still sees who wrote the first post, and every space.
  expect(await badge(moderator)).toEqual({ badge: 4, all: 4 });
  expect(await badge(follower)).toEqual({ badge: 2, all: 2 });
});

test("a batch of deliveries looks up hidden authors once, however many people it goes to", async () => {
  const queries: string[] = [];
  const logged = drizzle(postgres(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus", connectionOptions()), { schema, casing: "snake_case", logger: { logQuery: (query) => void queries.push(query) } });
  const space = (await call(s.keys.admin, "POST", "/spaces", { type: "posts", name: `Batch ${n++}`, visibility: "open" })).json.id as string;
  const post = (await call(s.keys.admin, "POST", `/spaces/${space}/posts`, { title: "Team", body: doc("team") })).json.id as string;
  await call(s.keys.admin, "PATCH", `/posts/${post}/moderation`, { authorHidden: true });
  const people = await db
    .insert(schema.actors)
    .values(["member", "member", "member", "spaceModerator", "moderator"].map((role) => ({ communityId: s.communityId, kind: "human" as const, handle: `batch${Date.now()}${n++}`, displayName: role, role: role === "moderator" ? ("moderator" as const) : ("member" as const), email: `batch${Date.now()}${n++}@example.test` })))
    .returning();
  await db.insert(schema.spaceMembers).values(people.map((p) => ({ spaceId: space, actorId: p.id, role: p.displayName === "spaceModerator" ? ("moderator" as const) : ("member" as const) })));
  const rows = await db
    .insert(schema.notifications)
    .values(people.map((p) => ({ recipientId: p.id, actorId: s.actors.admin.id, type: "post.published", category: "new_posts", subjectType: "post", subjectId: post, spaceId: space, inApp: true, email: true })))
    .returning();
  const [admin] = await db.select().from(schema.actors).where(eq(schema.actors.id, s.actors.admin.id));
  const sent = new Map<string, string>();
  try {
    await deliverNotifications(logged, rows.map((r) => r.id), { sendEmail: (m) => void sent.set(m.to, m.subject) });
  } finally {
    await logged.$client.end();
  }
  // Those who moderate the post read the name, the others do not.
  expect(people.map((p) => [p.displayName, sent.get(p.email!)!.includes(admin!.displayName)])).toEqual([["member", false], ["member", false], ["member", false], ["spaceModerator", true], ["moderator", true]]);
  expect(queries.filter((q) => q.includes('"author_hidden"'))).toHaveLength(1);
  expect(queries.filter((q) => q.includes('from "space_members"'))).toHaveLength(1);
});

test("an admin's email about a refused cancel names the subscription and links to it in Stripe", async () => {
  const sent: { to: string; text: string }[] = [];
  const admin = await db.select({ email: schema.actors.email }).from(schema.actors).where(eq(schema.actors.id, s.actors.admin.id));
  await recordSubscriptionCancelFailed(db, { communityId: s.communityId, actorId: s.actors.member.id, subscriptionId: "sub_123", link: "https://dashboard.stripe.com/subscriptions/sub_123" });
  const [row] = await db.select().from(schema.notifications).where(and(eq(schema.notifications.type, "subscription.cancel_failed"), eq(schema.notifications.recipientId, s.actors.admin.id)));
  await deliverNotifications(db, [row!.id], { sendEmail: (m) => void sent.push({ to: m.to, text: m.text }) });
  expect(sent).toHaveLength(1);
  expect(sent[0]!.to).toBe(admin[0]!.email!);
  expect(sent[0]!.text).toContain("sub_123");
  expect(sent[0]!.text).toContain("https://dashboard.stripe.com/subscriptions/sub_123");
});

test("a subscription ending for the community's first admin still tells them", async () => {
  const course = await call(s.keys.admin, "POST", "/courses", { name: `Course ${n++}` });
  await recordPaidAccessEnded(db, { communityId: s.communityId, actorId: s.actors.admin.id, targets: [{ type: "course", id: course.json.id }] });
  const rows = await db.select().from(schema.notifications).where(and(eq(schema.notifications.type, "subscription.access_ended"), eq(schema.notifications.recipientId, s.actors.admin.id)));
  expect(rows).toHaveLength(1);
});

afterAll(() => db.$client.end());
