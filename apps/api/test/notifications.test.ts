import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, asc, eq, sql } from "drizzle-orm";
import { translate } from "@terminus/i18n/server";
import {
  drainOutboxUntilEmpty,
  issueApiKey,
  notificationEventHandlers,
  readUnsubscribeToken,
  sendDailySummaries,
  sendWeeklyDigests,
  deliverNotifications,
  type DeliveryDeps,
  type EmailMessage,
  type PushMessage,
} from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Notifications (#8): type registry with mandatory system types, the preference matrix, delivery, unsubscribe, digests, tabs. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const secret = "test-unsubscribe-secret-test-unsubscribe";
/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

const emails: EmailMessage[] = [];
const pushes: PushMessage[] = [];
const deadTokens = new Set<string>();
const deps: DeliveryDeps = {
  sendEmail: (m) => void emails.push(m),
  push: {
    async send(messages) {
      pushes.push(...messages);
      return messages.map((m) => ({ token: m.to, ok: !deadTokens.has(m.to), unregistered: deadTokens.has(m.to) }));
    },
  },
  webUrl: "http://web.test",
  secret,
};
const deliver = async () => {
  await drainOutboxUntilEmpty(db, notificationEventHandlers(deps));
};

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test${path.startsWith("/api/") ? path : `/api/v1${path}`}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string, mention?: { id: string; label: string }) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...(mention ? [{ type: "mention", attrs: mention }] : [])] }],
});

async function member(name: string, opts: { spaces?: string[]; status?: "active" | "pending"; role?: "member" | "admin" } = {}) {
  const handle = `${name}${n++}`;
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle, displayName: name, email: `${handle}@notify.test`, status: opts.status ?? "active", role: opts.role ?? "member" })
    .returning();
  const spaces = opts.spaces ?? [s.spaces.general.id];
  if (spaces.length) await db.insert(schema.spaceMembers).values(spaces.map((spaceId) => ({ spaceId, actorId: actor!.id })));
  return { id: actor!.id, email: actor!.email!, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function postSpace(name: string, extra: Partial<typeof schema.spaces.$inferInsert> = {}) {
  const [space] = await db
    .insert(schema.spaces)
    .values({ communityId: s.communityId, type: "posts", slug: `${name}-${n++}`, name, ...extra })
    .returning();
  return space!;
}

const createPost = async (key: string, spaceId: string, text: string, mention?: { id: string; label: string }) =>
  (await call(key, "POST", `/spaces/${spaceId}/posts`, { title: text, body: doc(text, mention) })).json;
const comment = async (key: string, postId: string, text: string, mention?: { id: string; label: string }) =>
  (await call(key, "POST", `/posts/${postId}/comments`, { body: doc(text, mention) })).json;
const like = (key: string, subjectType: "post" | "comment", subjectId: string) => call(key, "POST", "/reactions", { subjectType, subjectId });
const inbox = async (key: string, tab = "all") => (await call(key, "GET", `/notifications?tab=${tab}&limit=100`)).json.items as any[];
const prefs = (key: string, body: Record<string, unknown>) => call(key, "PUT", "/notifications/preferences", body);
const rowsOf = (actorId: string, type: string) =>
  db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.recipientId, actorId), eq(schema.notifications.type, type)))
    .orderBy(asc(schema.notifications.id));
const mailTo = (email: string) => emails.filter((m) => m.to === email);
const notificationEventsFor = (subjectId: string) =>
  db
    .select()
    .from(schema.outboxEvents)
    .where(and(eq(schema.outboxEvents.type, "notification.created"), sql`${schema.outboxEvents.payload}->>'subjectId' = ${subjectId}`));

beforeAll(async () => {
  s = await seed(db, `notify-${Date.now()}`);
  app = createApp(db, [], { secret });
  admin = s.keys.admin;
  // Events left by other test files are not ours to deliver.
  await drainOutboxUntilEmpty(db, {});
}, 120_000);

test("the registry: categories, and system types members cannot turn off", async () => {
  const { items } = (await call(admin, "GET", "/notifications/types")).json;
  const of = (type: string) => items.find((i: any) => i.type === type);
  expect(of("post.reacted")).toMatchObject({ category: "activity", mandatory: false });
  expect(of("comment.mentioned")).toMatchObject({ category: "mentions", mandatory: false });
  for (const type of ["moderation.warned", "review.rejected", "join.approved", "space.join_approved", "post.followed_commented", "event.confirmed", "payment.succeeded"]) {
    expect(of(type).mandatory).toBe(true);
  }
  expect(of("report.created")).toMatchObject({ category: "moderation", mandatory: false });

  const bob = await member("bob");
  const mia = await member("mia");
  // System rows only take push.
  expect((await prefs(bob.key, { categories: [{ category: "system", inApp: false }] })).status).toBe(400);
  expect((await prefs(bob.key, { categories: [{ category: "following", email: false }] })).status).toBe(400);
  expect((await prefs(bob.key, { categories: [{ category: "system", push: false }] })).status).toBe(200);
  // Members have no moderation row and cannot set one.
  const mine = (await call(bob.key, "GET", "/notifications/preferences")).json;
  expect(mine.categories.map((c: any) => c.category)).not.toContain("moderation");
  expect((await call(admin, "GET", "/notifications/preferences")).json.categories.map((c: any) => c.category)).toContain("moderation");
  expect((await prefs(bob.key, { categories: [{ category: "moderation", inApp: false }] })).status).toBe(403);

  // Everything off: optional notifications stop; a warning (system) still arrives in-app and by email, without push.
  expect((await prefs(bob.key, { allOff: true })).json.allOff).toBe(true);
  const post = await createPost(bob.key, s.spaces.general.id, "Quiet please");
  await like(mia.key, "post", post.id);
  expect(await rowsOf(bob.id, "post.reacted")).toHaveLength(0);
  expect((await call(admin, "POST", `/members/${bob.id}/warn`, { note: "请注意措辞" })).status).toBe(200);
  const [warning] = await rowsOf(bob.id, "moderation.warned");
  expect(warning).toMatchObject({ category: "system", inApp: true, email: true, push: false });
  expect((await inbox(bob.key, "inbox")).map((x) => x.type)).toContain("moderation.warned");
  await deliver();
  const [mail] = mailTo(bob.email);
  expect(mail!.subject).toContain(zh("sent you a warning"));
  expect(mail!.text).toContain("请注意措辞");
  // System email has no unsubscribe link (it cannot be turned off).
  expect(mail!.text).not.toContain("/unsubscribe/");
  expect(mail!.unsubscribeUrl).toBeUndefined();
});

test("the matrix: category rows pick channels; in-app off still records email; agents get in-app only", async () => {
  const ann = await member("ann");
  const tom = await member("tom");
  const post = await createPost(ann.key, s.spaces.general.id, "Matrix");
  // Defaults: activity in-app + push, no email; mentions on every channel.
  let row = (await call(ann.key, "GET", "/notifications/preferences")).json.categories.find((c: any) => c.category === "activity");
  expect(row).toMatchObject({ inApp: true, email: false, push: true, custom: false });
  await comment(tom.key, post.id, "first");
  expect((await rowsOf(ann.id, "post.commented"))[0]).toMatchObject({ inApp: true, email: false, push: true });

  // In-app off, email on: not in the inbox, delivered by email.
  const updated = (await prefs(ann.key, { categories: [{ category: "activity", inApp: false, email: true }] })).json;
  row = updated.categories.find((c: any) => c.category === "activity");
  expect(row).toMatchObject({ inApp: false, email: true, push: true, custom: true });
  await comment(tom.key, post.id, "second");
  const rows = await rowsOf(ann.id, "post.commented");
  expect(rows.find((r) => !r.inApp)).toMatchObject({ email: true });
  expect((await inbox(ann.key)).filter((x) => x.type === "post.commented")).toHaveLength(1);
  await deliver();
  expect(mailTo(ann.email).some((m) => m.subject.includes(zh("commented on your post")))).toBe(true);
  // Optional email carries a one-click unsubscribe link for this member.
  const optional = mailTo(ann.email).find((m) => m.subject.includes(zh("commented on your post")))!;
  const link = optional.text.match(/\/unsubscribe\/(\S+)/)![1]!;
  expect(readUnsubscribeToken(secret, link)).toEqual({ actorId: ann.id, list: "email" });
  // ... and the same token as the List-Unsubscribe target (one-click POST to the API), with the member's community for the template.
  expect(optional.unsubscribeUrl).toBe(`http://web.test/api/public/unsubscribe/${link}`);
  expect(optional.communityId).toBe(s.communityId);

  // Every channel off for the row: nothing is written at all.
  await prefs(ann.key, { categories: [{ category: "activity", inApp: false, email: false, push: false }] });
  await comment(tom.key, post.id, "third");
  expect(await rowsOf(ann.id, "post.commented")).toHaveLength(2);

  // Agents are told in-app only, whatever the defaults say.
  const [agentRow] = await (async () => {
    await comment(tom.key, post.id, "hey", { id: s.actors.agent.id, label: "guide" });
    return rowsOf(s.actors.agent.id, "comment.mentioned");
  })();
  expect(agentRow).toMatchObject({ inApp: true, email: false, push: false });
});

test("new posts by space: apply to all, a space group, one space; secret spaces stay hidden", async () => {
  const [group] = await db.insert(schema.spaceGroups).values({ communityId: s.communityId, name: "Clubs" }).returning();
  const books = await postSpace("Books", { groupId: group!.id });
  const films = await postSpace("Films", { groupId: group!.id });
  const news = await postSpace("News");
  const reader = await member("reader", { spaces: [books.id, films.id, news.id] });
  const writer = await member("writer", { spaces: [books.id, films.id, news.id] });

  const mine = (await call(reader.key, "GET", "/notifications/preferences")).json;
  expect(mine.spaces.map((x: any) => x.spaceId).sort()).toEqual([books.id, films.id, news.id].sort());
  expect(mine.spaceGroups.map((g: any) => g.id)).toContain(group!.id);
  // By default a new post is an in-app notification in the Content tab.
  await createPost(writer.key, news.id, "Hello news");
  expect((await inbox(reader.key, "content")).map((x) => x.type)).toEqual(["post.published"]);
  expect((await inbox(reader.key, "inbox")).map((x) => x.type)).not.toContain("post.published");

  // Off for every space, then email on for the Clubs group, then push on for Books only.
  await prefs(reader.key, { applyToSpaces: { inApp: false, email: false, push: false } });
  await prefs(reader.key, { applyToSpaces: { spaceGroupId: group!.id, inApp: false, email: true, push: false } });
  const after = (await prefs(reader.key, { spaces: [{ spaceId: books.id, push: true }] })).json;
  const of = (id: string) => after.spaces.find((x: any) => x.spaceId === id);
  expect(of(news.id)).toMatchObject({ inApp: false, email: false, push: false, custom: true });
  expect(of(films.id)).toMatchObject({ inApp: false, email: true, push: false });
  expect(of(books.id)).toMatchObject({ inApp: false, email: true, push: true });

  await createPost(writer.key, news.id, "More news");
  await createPost(writer.key, books.id, "A book");
  const published = await rowsOf(reader.id, "post.published");
  expect(published).toHaveLength(2); // the first news post, and the book (news is off now)
  expect(published.find((r) => r.spaceId === books.id)).toMatchObject({ inApp: false, email: true, push: true });

  // A secret space the member is not in cannot be named in their matrix.
  expect((await prefs(reader.key, { spaces: [{ spaceId: s.spaces.staff.id, inApp: true }] })).status).toBe(404);
  // Posts kept out of the feed announce nothing.
  const quiet = await postSpace("Quiet", { excludeFromFeed: true });
  await db.insert(schema.spaceMembers).values([{ spaceId: quiet.id, actorId: reader.id }, { spaceId: quiet.id, actorId: writer.id }]);
  await createPost(writer.key, quiet.id, "Shh");
  expect((await rowsOf(reader.id, "post.published")).some((r) => r.spaceId === quiet.id)).toBe(false);
});

test("admin defaults apply to members who have not chosen; reset a space's members to the default", async () => {
  const town = await postSpace("Town hall");
  const alice = await member("alice", { spaces: [town.id] });
  const carl = await member("carl", { spaces: [town.id] });
  const plain = await member("plain");

  // Members cannot read or change defaults; agents need an explicit key.
  expect((await call(alice.key, "GET", "/notifications/defaults")).status).toBe(403);
  expect((await call(s.keys.agent, "PUT", "/notifications/defaults", { spaces: [] })).status).toBe(403);
  expect((await call(admin, "PUT", "/notifications/defaults", { categories: [{ category: "system", inApp: false, email: true, push: true }] })).status).toBe(400);

  const defaults = (
    await call(admin, "PUT", "/notifications/defaults", {
      spaces: [{ spaceId: town.id, inApp: true, email: true, push: true }],
      categories: [{ category: "activity", inApp: true, email: true, push: false }],
    })
  ).json;
  expect(defaults.spaces.find((x: any) => x.spaceId === town.id)).toMatchObject({ email: true, custom: true });
  // A member who has not chosen gets the defaults (activity email on now).
  const plainPrefs = (await call(plain.key, "GET", "/notifications/preferences")).json;
  expect(plainPrefs.categories.find((c: any) => c.category === "activity")).toMatchObject({ email: true, push: false, custom: false });

  // Carl chooses quiet for the town hall; the admin resets the space and Carl is back on the default.
  await prefs(carl.key, { spaces: [{ spaceId: town.id, inApp: false, email: false, push: false }] });
  await createPost(alice.key, town.id, "Meeting");
  expect(await rowsOf(carl.id, "post.published")).toHaveLength(0);
  expect((await call(alice.key, "POST", `/notifications/defaults/spaces/${town.id}/reset`)).status).toBe(403);
  expect((await call(admin, "POST", `/notifications/defaults/spaces/${town.id}/reset`)).json.reset).toBe(1);
  const carlRow = (await call(carl.key, "GET", "/notifications/preferences")).json.spaces.find((x: any) => x.spaceId === town.id);
  expect(carlRow).toMatchObject({ inApp: true, email: true, push: true, custom: false });
  await createPost(alice.key, town.id, "Minutes");
  expect((await rowsOf(carl.id, "post.published"))[0]).toMatchObject({ inApp: true, email: true, push: true });
  await call(admin, "PUT", "/notifications/defaults", { categories: [{ category: "activity", inApp: true, email: false, push: true }] });
});

test("push: devices register Expo tokens; the worker sends from the outbox; dead tokens are forgotten", async () => {
  const pia = await member("pia");
  const max = await member("max");
  expect((await call(pia.key, "POST", "/notifications/push-tokens", { token: "not-a-token", platform: "ios" })).status).toBe(400);
  expect((await call(s.keys.agent, "POST", "/notifications/push-tokens", { token: "ExponentPushToken[agent]", platform: "ios" })).status).toBe(403);
  const token = `ExponentPushToken[pia-${n++}]`;
  const dead = `ExponentPushToken[old-${n++}]`;
  expect((await call(pia.key, "POST", "/notifications/push-tokens", { token, platform: "ios" })).status).toBe(200);
  expect((await call(pia.key, "POST", "/notifications/push-tokens", { token: dead, platform: "android" })).status).toBe(200);
  deadTokens.add(dead);

  const post = await createPost(pia.key, s.spaces.general.id, "Push me");
  await like(max.key, "post", post.id);
  // Nothing is sent inline: delivery waits for the worker.
  expect(pushes.filter((p) => p.to === token)).toHaveLength(0);
  await deliver();
  const sent = pushes.filter((p) => p.to === token);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toContain(zh("reacted to your post"));
  expect(sent[0]!.data.path).toBe(`/posts/${post.id}`);
  expect(sent[0]!.data.communityId).toBe(s.communityId);
  const tokens = await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.actorId, pia.id));
  expect(tokens.map((t) => t.token)).toEqual([token]);
  // Delivered once: draining again sends nothing more.
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toHaveLength(1);
  // Signing out forgets the device.
  expect((await call(pia.key, "DELETE", "/notifications/push-tokens", { token })).status).toBe(200);
  expect(await db.select().from(schema.pushTokens).where(eq(schema.pushTokens.actorId, pia.id))).toHaveLength(0);

  // Email is skipped when the notification was already read in the app.
  await comment(max.key, post.id, "@pia", { id: pia.id, label: "pia" });
  await call(pia.key, "POST", "/notifications/read", {});
  const before = mailTo(pia.email).length;
  await deliver();
  expect(mailTo(pia.email).length).toBe(before);
});

test("one-click unsubscribe works without signing in, cannot be forged, and leaves system email on", async () => {
  const una = await member("una");
  const vic = await member("vic");
  const post = await createPost(una.key, s.spaces.general.id, "Unsubscribe me");
  await comment(vic.key, post.id, "hi", { id: una.id, label: "una" });
  await deliver();
  const mail = mailTo(una.email).find((m) => m.subject.includes(zh("mentioned you in a comment")))!;
  const token = mail.text.match(/\/unsubscribe\/(\S+)/)![1]!;

  // A forged token (someone else's id with this signature) is refused.
  const [, sig] = token.split(".");
  const forged = `${Buffer.from(`${vic.id}.email`).toString("base64url")}.${sig}`;
  expect((await call(null, "GET", `/api/public/unsubscribe/${forged}`)).status).toBe(404);
  expect((await call(null, "POST", `/api/public/unsubscribe/${forged}`)).status).toBe(404);

  expect((await call(null, "GET", `/api/public/unsubscribe/${token}`)).json).toMatchObject({ list: "email", communityName: "Demo Community" });
  expect((await call(null, "POST", `/api/public/unsubscribe/${token}`)).json).toMatchObject({ ok: true, list: "email" });
  expect((await call(una.key, "GET", "/notifications/preferences")).json.emailUnsubscribed).toBe(true);
  const [entry] = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.actorId, una.id), eq(schema.auditLog.action, "notifications.unsubscribe")));
  expect(entry).toBeDefined();

  // Optional email stops (mentions keep in-app), system email continues.
  await comment(vic.key, post.id, "again", { id: una.id, label: "una" });
  const mentions = await rowsOf(una.id, "comment.mentioned");
  expect(mentions.at(-1)).toMatchObject({ inApp: true, email: false });
  await call(admin, "POST", `/members/${una.id}/warn`, { note: "系统通知照常" });
  expect((await rowsOf(una.id, "moderation.warned"))[0]!.email).toBe(true);
});

test("tabs: inbox, content, mentions, following, moderation, with unread counts; following a post", async () => {
  const fay = await member("fay");
  const gus = await member("gus");
  const hal = await member("hal");
  const post = await createPost(gus.key, s.spaces.general.id, "Follow me");
  expect(post.following).toBe(true); // authors follow their own posts
  expect((await call(fay.key, "POST", `/posts/${post.id}/follow`)).json.following).toBe(true);
  expect((await call(fay.key, "GET", `/posts/${post.id}`)).json.following).toBe(true);
  await comment(hal.key, post.id, "a comment");
  await comment(hal.key, post.id, "hey fay", { id: fay.id, label: "fay" });
  await like(hal.key, "post", (await createPost(fay.key, s.spaces.general.id, "Mine")).id);

  const following = await inbox(fay.key, "following");
  // The comment that mentions fay is a mention, not a second "followed post" notification.
  expect(following.map((x) => x.type)).toEqual(["post.followed_commented"]);
  expect(following[0].category).toBe("following");
  expect((await inbox(fay.key, "mentions")).map((x) => x.type)).toEqual(["comment.mentioned"]);
  expect((await inbox(fay.key, "inbox")).map((x) => x.type)).toContain("post.reacted");
  expect((await inbox(fay.key, "content")).every((x) => x.type === "post.published")).toBe(true);
  // The post author got "commented", not "followed".
  expect((await inbox(gus.key, "following")).length).toBe(0);
  expect((await inbox(gus.key, "inbox")).map((x) => x.type)).toContain("post.commented");

  const counts = (await call(fay.key, "GET", "/notifications/counts")).json;
  expect(counts).toMatchObject({ following: 1, mentions: 1, moderation: 0 });
  expect(counts.all).toBe(counts.inbox + counts.content + counts.mentions + counts.following + counts.moderation);
  await call(fay.key, "POST", "/notifications/read", { tab: "following" });
  expect((await call(fay.key, "GET", "/notifications/counts")).json).toMatchObject({ following: 0, mentions: 1 });
  // Moderation tab: staff queues.
  await call(fay.key, "POST", "/reports", { subjectType: "post", subjectId: post.id, reason: "spam" });
  expect((await inbox(admin, "moderation")).map((x) => x.type)).toContain("report.created");

  expect((await call(fay.key, "DELETE", `/posts/${post.id}/follow`)).json.following).toBe(false);
  await comment(hal.key, post.id, "after unfollow");
  expect(await inbox(fay.key, "following")).toHaveLength(1);
});

test("unread counts match the list: activity from a space the member can no longer read is not counted", async () => {
  const space = await postSpace("Gone");
  const poster = await member("pat", { spaces: [space.id] });
  const reader = await member("rex", { spaces: [space.id] });
  await createPost(poster.key, space.id, "Soon hidden");
  const before = (await call(reader.key, "GET", "/notifications/counts")).json;
  expect(before.all).toBe(1);
  expect(await inbox(reader.key)).toHaveLength(1);
  await db.update(schema.spaces).set({ deletedAt: new Date() }).where(eq(schema.spaces.id, space.id));
  const after = (await call(reader.key, "GET", "/notifications/counts")).json;
  expect(await inbox(reader.key)).toHaveLength(0);
  expect(after).toMatchObject({ all: 0, content: 0, inbox: 0 });
  expect(after.filters.all).toBe(0);
});

test("filter chips: 提及 / 评论 / 回复 / 点赞 with unread counts, actor kind and an inline title and excerpt", async () => {
  const ivy = await member("ivy");
  const jon = await member("jon");
  const post = await createPost(ivy.key, s.spaces.general.id, "Chip post");
  const mine = await comment(ivy.key, post.id, "ivy's own comment");
  await comment(jon.key, post.id, "jon comments on the post");
  await call(jon.key, "POST", `/posts/${post.id}/comments`, { body: doc("jon replies to ivy"), parentId: mine.id });
  await comment(jon.key, post.id, "hey ivy", { id: ivy.id, label: "ivy" });
  await like(jon.key, "post", post.id);

  const chip = async (filter: string) => (await call(ivy.key, "GET", `/notifications?filter=${filter}&limit=100`)).json.items as any[];
  // Every comment on ivy's post (the reply and the mention too) also tells her as the post's author.
  expect((await chip("comments")).map((x) => x.type)).toEqual(["post.commented", "post.commented", "post.commented"]);
  expect((await chip("replies")).map((x) => x.type)).toEqual(["comment.replied"]);
  expect((await chip("mentions")).map((x) => x.type)).toEqual(["comment.mentioned"]);
  expect((await chip("reactions")).map((x) => x.type)).toEqual(["post.reacted"]);
  expect(await chip("events")).toEqual([]);
  expect((await chip("all")).length).toBeGreaterThanOrEqual(4);

  const [reply] = await chip("replies");
  expect(reply.filter).toBe("replies");
  expect(reply.actor).toMatchObject({ id: jon.id, kind: "human" });
  expect(reply.preview).toEqual({ postId: post.id, postTitle: "Chip post", excerpt: "jon replies to ivy" });
  const [liked] = await chip("reactions");
  expect(liked.preview).toMatchObject({ postId: post.id, postTitle: "Chip post", excerpt: "Chip post" });

  const counts = (await call(ivy.key, "GET", "/notifications/counts")).json;
  expect(counts.filters).toMatchObject({ comments: 3, replies: 1, mentions: 1, reactions: 1, events: 0, messages: 0 });
  expect(counts.filters.all).toBe(counts.all);
  await call(ivy.key, "POST", "/notifications/read", { filter: "replies" });
  expect((await call(ivy.key, "GET", "/notifications/counts")).json.filters).toMatchObject({ replies: 0, comments: 3 });
  expect((await call(ivy.key, "GET", "/notifications?filter=bogus")).status).toBe(400);
});

test("reading a post clears what is about it and its comments, and nothing else", async () => {
  const kim = await member("kim");
  const lee = await member("lee");
  const post = await createPost(kim.key, s.spaces.general.id, "Read me");
  const other = await createPost(kim.key, s.spaces.general.id, "Not this one");
  await comment(lee.key, post.id, "a comment");
  await comment(lee.key, post.id, "hey kim", { id: kim.id, label: "kim" });
  await like(lee.key, "post", post.id);
  await comment(lee.key, other.id, "elsewhere");
  // Somebody else's notifications about the same post stay theirs.
  await comment(kim.key, post.id, "and you", { id: lee.id, label: "lee" });
  expect((await call(kim.key, "POST", `/posts/${post.id}/notifications/read`)).status).toBe(200);
  const unread = (await inbox(kim.key)).filter((x) => !x.readAt);
  expect(unread.map((x) => x.preview.postId)).toEqual([other.id]);
  expect((await inbox(lee.key)).some((x) => !x.readAt && x.type === "comment.mentioned")).toBe(true);
});

test("opening a post leaves every notification about another post unread, and an empty list of ids marks nothing", async () => {
  const uma = await member("uma");
  const vic = await member("vic");
  const opened = await createPost(uma.key, s.spaces.general.id, "Opened");
  const other = await createPost(uma.key, s.spaces.general.id, "Left alone");
  await comment(vic.key, other.id, "a comment");
  await comment(vic.key, other.id, "hey uma", { id: uma.id, label: "uma" });
  await like(vic.key, "post", other.id);
  const unread = async () => (await inbox(uma.key)).filter((x) => !x.readAt).map((x) => x.id);
  const before = await unread();
  expect(before.length).toBeGreaterThanOrEqual(3);

  expect((await call(uma.key, "POST", `/posts/${opened.id}/notifications/read`)).status).toBe(200);
  expect((await call(uma.key, "POST", "/notifications/read", { ids: [] })).status).toBe(200);
  expect(await unread()).toEqual(before);
});

test("weekly digest: explainable scores, thresholds, excluded content, onboarding members, idempotent", async () => {
  const club = await postSpace("Digest club");
  const hidden = await postSpace("Digest hidden", { excludeFromFeed: true });
  const writer = await member("dwriter", { spaces: [club.id, hidden.id] });
  const reader = await member("dreader", { spaces: [club.id, hidden.id] });
  const fans = await Promise.all([1, 2, 3].map((i) => member(`fan${i}`, { spaces: [club.id] })));
  const pending = await member("dpending", { spaces: [club.id], status: "pending" });
  const now = () => new Date();

  // One new post in the member's spaces (plus one in a space kept out of digests): below the threshold.
  const first = await createPost(writer.key, club.id, "Only one");
  await createPost(writer.key, hidden.id, "Not counted");
  let preview = (await call(reader.key, "GET", "/notifications/digest/preview")).json;
  expect(preview).toMatchObject({ skipped: "not_enough_posts", newPostCount: 1, rules: { commentWeight: 2, likeWeight: 1, minNewPosts: 2 } });

  // More posts: comments count double, likes once, pinned posts get a boost.
  const second = await createPost(writer.key, club.id, "Popular");
  const third = await createPost(writer.key, club.id, "Pinned");
  const excluded = await createPost(writer.key, club.id, "Excluded post");
  for (const f of fans) await like(f.key, "post", second.id);
  const c1 = await comment(fans[0]!.key, second.id, "great");
  await comment(fans[1]!.key, first.id, "ok");
  await like(fans[2]!.key, "comment", c1.id);
  await like(fans[1]!.key, "comment", c1.id);
  await call(admin, "PATCH", `/posts/${third.id}/moderation`, { pinned: true });
  await call(admin, "PATCH", `/posts/${excluded.id}/moderation`, { excludeFromFeed: true });
  for (let i = 0; i < 4; i++) await comment(fans[0]!.key, excluded.id, `noise ${i}`);

  preview = (await call(reader.key, "GET", "/notifications/digest/preview")).json;
  expect(preview.skipped).toBeNull();
  expect(preview.newPostCount).toBe(3);
  const scores = Object.fromEntries(preview.hotPosts.map((p: any) => [p.id, p]));
  expect(scores[second.id]).toMatchObject({ comments: 1, likes: 3, pinned: false, score: 5 });
  expect(scores[third.id]).toMatchObject({ pinned: true, score: 5 });
  expect(scores[first.id]).toMatchObject({ comments: 1, likes: 0, score: 2 });
  expect(scores[excluded.id]).toBeUndefined();
  expect(preview.hotPosts.map((p: any) => p.title)).not.toContain("Not counted");
  expect(preview.hotComments[0]).toMatchObject({ id: c1.id, likes: 2, score: 2 });
  expect(preview.stats.newPosts).toBe(3);
  expect(preview.newMembers.count).toBeGreaterThan(0);

  // Admins switch sections off and edit the title; a summarizer agent may write only the intro.
  expect((await call(reader.key, "PUT", "/notifications/digest/settings", { title: "x" })).status).toBe(403);
  await call(admin, "PUT", "/notifications/digest/settings", { title: "俱乐部周报", sections: { newMembers: false } });
  const summarizer = await issueApiKey(db, { actorId: s.actors.agent.id, name: "summarizer", scopes: { actions: ["digest.read", "digest.write"] } });
  expect((await call(summarizer, "PUT", "/notifications/digest/settings", { sections: { stats: false } })).status).toBe(403);
  const withIntro = (await call(summarizer, "PUT", "/notifications/digest/settings", { intro: "本周最热的是《Popular》。" })).json;
  expect(withIntro).toMatchObject({ intro: "本周最热的是《Popular》。", introBy: { id: s.actors.agent.id }, sections: { newMembers: false, stats: true } });
  // The agent previews any member's digest with the same scores and thresholds.
  const agentView = (await call(summarizer, "GET", `/notifications/digest/preview?actorId=${reader.id}`)).json;
  expect(agentView.hotPosts.map((p: any) => p.score)).toEqual(preview.hotPosts.map((p: any) => p.score));
  expect(agentView.newMembers).toBeNull();
  expect((await call(reader.key, "GET", `/notifications/digest/preview?actorId=${writer.id}`)).status).toBe(403);

  // Sending: the reader gets it; the onboarding member does not; a member who turned it off does not.
  await prefs(fans[2]!.key, { weeklyDigest: false });
  const result = await sendWeeklyDigests(db, deps, { now: now(), communityId: s.communityId });
  expect(result.sent).toBeGreaterThan(0);
  const mail = mailTo(reader.email).find((m) => m.subject === "俱乐部周报")!;
  expect(mail.text).toContain("本周最热的是《Popular》。");
  expect(mail.text).toContain(zh("{rank}. {title} — {space} · {comments, plural, one {# comment} other {# comments}} · {likes, plural, one {# like} other {# likes}} · score {score}", { rank: 1, title: "Pinned", space: "Digest club", comments: 0, likes: 0, score: 5 }));
  expect(mail.text).not.toContain("Excluded post");
  expect(mail.text).toMatch(/\/unsubscribe\/\S+/);
  const outcome = async (actorId: string) =>
    (await db.select().from(schema.digestDeliveries).where(and(eq(schema.digestDeliveries.actorId, actorId), eq(schema.digestDeliveries.kind, "weekly"))))[0];
  expect(await outcome(reader.id)).toMatchObject({ status: "sent" });
  expect(await outcome(pending.id)).toMatchObject({ status: "skipped", reason: "onboarding" });
  expect(await outcome(fans[2]!.id)).toMatchObject({ status: "skipped", reason: "opted_out" });
  expect(mailTo(pending.email)).toHaveLength(0);
  // A member whose spaces had fewer than 2 new posts this week is skipped.
  expect(await outcome((await member("lonely", { spaces: [] })).id)).toBeUndefined();

  // Once per member per week.
  const sentBefore = emails.length;
  expect(await sendWeeklyDigests(db, deps, { now: now(), communityId: s.communityId })).toMatchObject({ sent: expect.any(Number) });
  expect(mailTo(reader.email).filter((m) => m.subject === "俱乐部周报")).toHaveLength(1);
  const lonely = (await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, s.communityId), eq(schema.actors.displayName, "lonely"))))[0]!;
  expect(await outcome(lonely.id)).toMatchObject({ status: "skipped", reason: "not_enough_posts" });
  expect(emails.length - sentBefore).toBe(0);
  await call(admin, "PUT", "/notifications/digest/settings", { sections: { newMembers: true } });
});

test("daily summary: unread likes, comments and mentions; nothing when all is read; once a day", async () => {
  const dee = await member("dee");
  const eve = await member("eve");
  const quiet = await member("quietdaily");
  const post = await createPost(dee.key, s.spaces.general.id, "Daily");
  await like(eve.key, "post", post.id);
  await comment(eve.key, post.id, "nice");
  await comment(eve.key, post.id, "and you", { id: dee.id, label: "dee" });
  await call(quiet.key, "POST", "/notifications/read", {});
  const day = new Date();
  const result = await sendDailySummaries(db, deps, { now: day, communityId: s.communityId });
  expect(result.sent).toBeGreaterThan(0);
  const daily = zh(
    "You have {total} unread: {likes, plural, one {# like} other {# likes}}, {comments, plural, one {# comment} other {# comments}}, {mentions, plural, one {# mention} other {# mentions}}",
    { total: 4, likes: 1, comments: 2, mentions: 1 },
  );
  const mail = mailTo(dee.email).find((m) => m.subject === daily)!;
  expect(mail.subject).toBe(daily);
  expect(mail.text).toMatch(/\/unsubscribe\/\S+/);
  const [quietRow] = await db
    .select()
    .from(schema.digestDeliveries)
    .where(and(eq(schema.digestDeliveries.actorId, quiet.id), eq(schema.digestDeliveries.kind, "daily")));
  expect(quietRow).toMatchObject({ status: "skipped", reason: "nothing_unread" });
  await sendDailySummaries(db, deps, { now: day, communityId: s.communityId });
  expect(mailTo(dee.email).filter((m) => m.subject === daily)).toHaveLength(1);

  // The daily unsubscribe link turns off the summary only.
  const token = mail.text.match(/\/unsubscribe\/(\S+)/)![1]!;
  expect((await call(null, "POST", `/api/public/unsubscribe/${token}`)).json.list).toBe("daily");
  const after = (await call(dee.key, "GET", "/notifications/preferences")).json;
  expect(after).toMatchObject({ dailySummary: false, weeklyDigest: true, emailUnsubscribed: false });
});

test("a failed notification email is released for the outbox to retry, then sent once", async () => {
  const ann = await member("ann");
  const tom = await member("tom");
  await prefs(ann.key, { categories: [{ category: "activity", email: true }] });
  const post = await createPost(ann.key, s.spaces.general.id, "Retry me");
  await comment(tom.key, post.id, "hello");
  const [row] = await rowsOf(ann.id, "post.commented");
  const down: DeliveryDeps = { ...deps, sendEmail: () => Promise.reject(new Error("provider down")) };
  await expect(deliverNotifications(db, [row!.id], down)).rejects.toThrow("provider down");
  const [released] = await db.select().from(schema.notifications).where(eq(schema.notifications.id, row!.id));
  expect(released!.emailedAt).toBeNull();
  // Through the outbox: the event is kept with a backoff instead of being marked processed ...
  await drainOutboxUntilEmpty(db, notificationEventHandlers(down));
  const eventOf = async () =>
    (await db.select().from(schema.outboxEvents).where(and(eq(schema.outboxEvents.type, "notification.created"), sql`${schema.outboxEvents.payload}->'notificationIds' ? ${row!.id}`)))[0]!;
  expect(await eventOf()).toMatchObject({ attempts: 1, processedAt: null });
  expect(mailTo(ann.email)).toHaveLength(0);
  // ... and once the provider is back, the retry sends it, once.
  await db.update(schema.outboxEvents).set({ availableAt: new Date() }).where(eq(schema.outboxEvents.id, (await eventOf()).id));
  await deliver();
  expect((await eventOf()).processedAt).not.toBeNull();
  expect(await deliverNotifications(db, [row!.id], deps)).toMatchObject({ emailed: 0 });
  expect(mailTo(ann.email)).toHaveLength(1);
});

test("delete notification: own rows only, unread counts update, and pending delivery tolerates hard deletion", async () => {
  const space = await postSpace("Delete notifications");
  const ann = await member("deleteann", { spaces: [space.id] });
  const tom = await member("deletetom", { spaces: [space.id] });
  await prefs(ann.key, { categories: [{ category: "activity", inApp: true, email: true, push: true }] });
  const token = `ExponentPushToken[delete-${n++}]`;
  expect((await call(ann.key, "POST", "/notifications/push-tokens", { token, platform: "ios" })).status).toBe(200);
  const post = await createPost(ann.key, space.id, "Delete before delivery");
  await like(tom.key, "post", post.id);
  const [row] = await rowsOf(ann.id, "post.reacted");
  expect(row).toMatchObject({ readAt: null, email: true, push: true });
  const otherRows = await inbox(tom.key);
  const otherCounts = (await call(tom.key, "GET", "/notifications/counts")).json;
  const [event] = await notificationEventsFor(post.id);
  expect(event!.payload.notificationIds).toContain(row!.id);
  expect(event!.processedAt).toBeNull();

  expect((await call(null, "DELETE", `/notifications/${row!.id}`)).status).toBe(401);
  expect((await call(null, "DELETE", "/notifications/read", {})).status).toBe(401);
  const foreign = await call(tom.key, "DELETE", `/notifications/${row!.id}`);
  const missing = await call(tom.key, "DELETE", `/notifications/${crypto.randomUUID()}`);
  expect(foreign.status).toBe(404);
  expect(missing.status).toBe(404);
  expect(foreign.json.code).toBe(missing.json.code);
  expect((await call(ann.key, "GET", "/notifications/counts")).json).toMatchObject({ all: 1, inbox: 1 });

  expect(await call(ann.key, "DELETE", `/notifications/${row!.id}`)).toEqual({ status: 200, json: { ok: true } });
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.id, row!.id))).toHaveLength(0);
  expect(await inbox(ann.key)).toEqual([]);
  expect((await call(ann.key, "GET", "/notifications/counts")).json).toMatchObject({ all: 0, inbox: 0 });
  expect((await call(ann.key, "DELETE", `/notifications/${row!.id}`)).status).toBe(404);
  expect(await inbox(tom.key)).toEqual(otherRows);
  expect((await call(tom.key, "GET", "/notifications/counts")).json).toEqual(otherCounts);

  // The outbox keeps ids, so an event for a deleted row must finish without sending or retrying.
  await deliver();
  expect(mailTo(ann.email)).toEqual([]);
  expect(pushes.filter((p) => p.to === token)).toEqual([]);
  const keptEvent = (await notificationEventsFor(post.id)).find((e) => e.id === event!.id)!;
  expect(keptEvent.processedAt).not.toBeNull();
  expect(keptEvent).toMatchObject({ attempts: 0, lastError: null, failedAt: null });
});

test("deleteRead removes only the caller's read rows, including delivery-only rows, and returns the actual count", async () => {
  const ann = await member("clearann", { spaces: [] });
  const tom = await member("cleartom", { spaces: [] });
  const base = { actorId: tom.id, subjectType: "member", subjectId: ann.id, type: "post.reacted", category: "activity" };
  const [read, mention, deliveryOnly, unread, otherRead, otherUnread] = await db
    .insert(schema.notifications)
    .values([
      { ...base, recipientId: ann.id, readAt: new Date() },
      { ...base, recipientId: ann.id, type: "post.mentioned", category: "mentions", readAt: new Date() },
      { ...base, recipientId: ann.id, readAt: new Date(), inApp: false, email: true },
      { ...base, recipientId: ann.id, type: "post.mentioned", category: "mentions" },
      { ...base, recipientId: tom.id, readAt: new Date() },
      { ...base, recipientId: tom.id },
    ])
    .returning();
  const counts = (await call(ann.key, "GET", "/notifications/counts")).json;
  expect(counts).toMatchObject({ all: 1, mentions: 1, inbox: 0 });
  const otherRows = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, tom.id));
  const otherCounts = (await call(tom.key, "GET", "/notifications/counts")).json;

  expect(await call(ann.key, "DELETE", `/notifications/${read!.id}`)).toEqual({ status: 200, json: { ok: true } });
  expect((await call(ann.key, "GET", "/notifications/counts")).json).toEqual(counts);
  expect(await call(ann.key, "DELETE", "/notifications/read", {})).toEqual({ status: 200, json: { count: 2 } });
  const remaining = await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, ann.id));
  expect(remaining.map((r) => r.id)).toEqual([unread!.id]);
  expect(remaining.map((r) => r.id)).not.toContain(mention!.id);
  expect(remaining.map((r) => r.id)).not.toContain(deliveryOnly!.id);
  expect((await inbox(ann.key)).map((r) => r.id)).toEqual([unread!.id]);
  expect((await call(ann.key, "GET", "/notifications/counts")).json).toEqual(counts);
  expect(await call(ann.key, "DELETE", "/notifications/read", {})).toEqual({ status: 200, json: { count: 0 } });
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, tom.id))).toEqual(otherRows);
  expect(otherRows.map((r) => r.id).sort()).toEqual([otherRead!.id, otherUnread!.id].sort());
  expect((await call(tom.key, "GET", "/notifications/counts")).json).toEqual(otherCounts);
});

test("notification deletion respects API-key scopes and agents can delete only their own notifications", async () => {
  const ann = await member("deletescopes", { spaces: [] });
  const [own, read, foreign] = await db
    .insert(schema.notifications)
    .values([
      { recipientId: s.actors.agent.id, actorId: ann.id, type: "post.mentioned", category: "mentions", subjectType: "member", subjectId: ann.id },
      { recipientId: s.actors.agent.id, actorId: ann.id, type: "post.mentioned", category: "mentions", subjectType: "member", subjectId: ann.id, readAt: new Date() },
      { recipientId: ann.id, actorId: s.actors.agent.id, type: "post.mentioned", category: "mentions", subjectType: "member", subjectId: ann.id, readAt: new Date() },
    ])
    .returning();
  const narrow = await issueApiKey(db, { actorId: s.actors.agent.id, name: "no-notifications", scopes: { actions: ["posts.read"] } });
  for (const path of [`/notifications/${own!.id}`, "/notifications/read"]) {
    expect((await call(narrow, "DELETE", path, {})).status).toBe(403);
  }
  const scoped = await issueApiKey(db, { actorId: s.actors.agent.id, name: "delete-notifications", scopes: { actions: ["notifications.*"] } });
  expect((await call(scoped, "DELETE", `/notifications/${foreign!.id}`)).status).toBe(404);
  expect(await call(scoped, "DELETE", `/notifications/${own!.id}`)).toEqual({ status: 200, json: { ok: true } });
  expect(await call(scoped, "DELETE", "/notifications/read", {})).toEqual({ status: 200, json: { count: 1 } });
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.id, read!.id))).toHaveLength(0);
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.id, foreign!.id))).toHaveLength(1);
});

test("muted DMs keep row unread state but create no notification or delivery event, and do not inflate push badges", async () => {
  const ann = await member("muteann", { spaces: [] });
  const bob = await member("mutebob", { spaces: [] });
  const cy = await member("mutecy", { spaces: [] });
  const token = `ExponentPushToken[mute-${n++}]`;
  expect((await call(bob.key, "POST", "/notifications/push-tokens", { token, platform: "ios" })).status).toBe(200);
  const before = (await prefs(bob.key, { categories: [{ category: "messages", inApp: true, email: true, push: true }] })).json;
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  expect(await call(bob.key, "POST", `/conversations/${roomId}/mute`, {})).toEqual({ status: 200, json: { ok: true } });
  const quiet = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Quiet DM") });
  expect(quiet.status).toBe(200);
  expect(await rowsOf(bob.id, "message.dm")).toEqual([]);
  expect(await notificationEventsFor(quiet.json.id)).toEqual([]);
  const mutedInbox = (await call(bob.key, "GET", "/conversations")).json;
  expect(mutedInbox.items.find((r: any) => r.id === roomId)).toMatchObject({ muted: true, unreadCount: 1 });
  expect(mutedInbox.unreadTotal).toBe(0);
  expect((await call(bob.key, "GET", "/notifications/counts")).json.all).toBe(0);
  await deliver();
  expect(mailTo(bob.email)).toEqual([]);
  expect(pushes.filter((p) => p.to === token)).toEqual([]);

  // An unmuted room still delivers; its badge excludes the unread message in the muted room.
  const otherRoom = (await call(cy.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  expect((await call(cy.key, "POST", `/conversations/${otherRoom}/messages`, { body: doc("Loud DM") })).status).toBe(200);
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toHaveLength(1);
  expect(pushes.find((p) => p.to === token)).toMatchObject({ badge: 1, data: { type: "message.dm" } });
  expect(mailTo(bob.email)).toHaveLength(1);
  expect((await call(bob.key, "GET", "/conversations")).json.unreadTotal).toBe(1);

  // Silent unread history must not block the first notification after unmuting.
  expect(await call(bob.key, "POST", `/conversations/${roomId}/unmute`, {})).toEqual({ status: 200, json: { ok: true } });
  const restored = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Notifications restored") });
  expect(restored.status).toBe(200);
  expect((await rowsOf(bob.id, "message.dm")).find((r) => r.subjectId === restored.json.id)).toMatchObject({ email: true, push: true });
  expect(await notificationEventsFor(restored.json.id)).toHaveLength(1);
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toHaveLength(2);
  expect(pushes.filter((p) => p.to === token).at(-1)).toMatchObject({ badge: 2 });
  expect(mailTo(bob.email)).toHaveLength(2);
  expect((await call(bob.key, "GET", "/conversations")).json.unreadTotal).toBe(3);
  expect((await call(bob.key, "GET", "/notifications/preferences")).json).toEqual(before);
});

test("muted group DMs suppress ordinary messages and thread replies but deliver individual and group mentions", async () => {
  const ann = await member("groupmuteann", { spaces: [] });
  const bob = await member("groupmutebob", { spaces: [] });
  const cy = await member("groupmutecy", { spaces: [] });
  const roomId = (await call(ann.key, "POST", "/conversations/group", { actorIds: [bob.id, cy.id] })).json.id;
  const root = await call(bob.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Thread root") });
  expect(root.status).toBe(200);
  const token = `ExponentPushToken[group-mute-${n++}]`;
  expect((await call(bob.key, "POST", "/notifications/push-tokens", { token, platform: "ios" })).status).toBe(200);
  await prefs(bob.key, { categories: [{ category: "messages", inApp: true, email: true, push: true }, { category: "mentions", inApp: true, email: true, push: true }] });
  for (const key of [bob.key, cy.key]) expect((await call(key, "POST", `/conversations/${roomId}/mute`, {})).status).toBe(200);
  await deliver();

  const ordinary = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Muted group message") });
  const reply = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Muted thread reply"), parentId: root.json.id });
  expect(ordinary.status).toBe(200);
  expect(reply.status).toBe(200);
  expect(await rowsOf(bob.id, "message.group")).toEqual([]);
  expect(await rowsOf(bob.id, "message.replied")).toEqual([]);
  expect(await notificationEventsFor(ordinary.json.id)).toEqual([]);
  expect(await notificationEventsFor(reply.json.id)).toEqual([]);
  await deliver();
  expect(mailTo(bob.email)).toEqual([]);
  expect(pushes.filter((p) => p.to === token)).toEqual([]);

  const mention = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Please check this ", { id: bob.id, label: "bob" }) });
  expect(mention.status).toBe(200);
  expect(await rowsOf(bob.id, "message.mentioned")).toEqual([expect.objectContaining({ subjectId: mention.json.id, category: "mentions", inApp: true, email: true, push: true })]);
  expect(await notificationEventsFor(mention.json.id)).toHaveLength(1);
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toEqual([expect.objectContaining({ data: expect.objectContaining({ type: "message.mentioned" }) })]);
  expect(mailTo(bob.email)).toHaveLength(1);
  expect(mailTo(bob.email)[0]!.subject).toContain(zh("mentioned you in a chat"));

  const everyone = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("@all important update") });
  expect(everyone.status).toBe(200);
  for (const actor of [bob, cy]) {
    expect(await rowsOf(actor.id, "message.group_mentioned")).toEqual([expect.objectContaining({ subjectId: everyone.json.id, category: "mentions" })]);
  }
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toHaveLength(2);
  expect(pushes.filter((p) => p.to === token).at(-1)!.data.type).toBe("message.group_mentioned");
  expect(mailTo(bob.email)).toHaveLength(2);
  expect(await rowsOf(bob.id, "message.group")).toEqual([]);
  expect(await rowsOf(bob.id, "message.replied")).toEqual([]);
  const list = (await call(bob.key, "GET", "/conversations")).json;
  expect(list.items.find((r: any) => r.id === roomId)).toMatchObject({ muted: true, unreadCount: 4 });
  expect(list.unreadTotal).toBe(0);
});

test("muting before the worker drains suppresses queued ordinary delivery while mentions still deliver", async () => {
  const ann = await member("pendingmuteann", { spaces: [] });
  const bob = await member("pendingmutebob", { spaces: [] });
  const token = `ExponentPushToken[pending-mute-${n++}]`;
  expect((await call(bob.key, "POST", "/notifications/push-tokens", { token, platform: "ios" })).status).toBe(200);
  await prefs(bob.key, { categories: [{ category: "messages", inApp: true, email: true, push: true }, { category: "mentions", inApp: true, email: true, push: true }] });
  const roomId = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  const ordinary = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Already queued") });
  expect(ordinary.status).toBe(200);
  expect(await rowsOf(bob.id, "message.dm")).toEqual([expect.objectContaining({ subjectId: ordinary.json.id, emailedAt: null, pushedAt: null })]);
  expect((await notificationEventsFor(ordinary.json.id))[0]!.processedAt).toBeNull();
  expect((await call(bob.key, "POST", `/conversations/${roomId}/mute`, {})).status).toBe(200);
  const mention = await call(ann.key, "POST", `/conversations/${roomId}/messages`, { body: doc("Still important ", { id: bob.id, label: "bob" }) });
  expect(mention.status).toBe(200);
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toEqual([expect.objectContaining({ data: expect.objectContaining({ type: "message.mentioned" }) })]);
  expect(mailTo(bob.email)).toHaveLength(1);
  expect(mailTo(bob.email)[0]!.subject).toContain(zh("mentioned you in a chat"));
  const [event] = await notificationEventsFor(ordinary.json.id);
  expect(event!.processedAt).not.toBeNull();
  expect(event).toMatchObject({ attempts: 0, lastError: null, failedAt: null });
  await deliver();
  expect(pushes.filter((p) => p.to === token)).toHaveLength(1);
  expect(mailTo(bob.email)).toHaveLength(1);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
