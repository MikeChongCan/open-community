import { afterAll, beforeAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Layered moderation (#7): first-post review, flags, word filter, ban with purge, inbox, log with undo, agent suggestions. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const origin = "http://localhost:5173";
let app: ReturnType<typeof createApp>;
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let mod: { id: string; key: string };
let agentKey: string;
let chatSpaceId: string;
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

async function member(name: string, role: "member" | "moderator" | "admin" = "member") {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role, joinedAt: new Date(Date.now() - 30 * 86_400_000) })
    .returning();
  await db.insert(schema.spaceMembers).values([
    { spaceId: s.spaces.general.id, actorId: actor!.id },
    { spaceId: chatSpaceId, actorId: actor!.id },
  ]);
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const createPost = (key: string, text: string) => call(key, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: text, body: doc(text) });
const comment = (key: string, postId: string, text: string) => call(key, "POST", `/posts/${postId}/comments`, { body: doc(text) });
const inbox = async (key: string, tab = "pending") => (await call(key, "GET", `/moderation/inbox?tab=${tab}&limit=100`)).json.items as any[];
const reviewFor = async (subjectId: string, tab = "pending") =>
  (await inbox(admin, tab)).find((i) => i.kind === "review" && i.review.subjectId === subjectId)?.review;
const notes = async (key: string) => (await call(key, "GET", "/notifications")).json.items as any[];
const logFor = async (actorId: string) => (await call(admin, "GET", `/moderation/log?actorId=${actorId}&limit=100`)).json.items as any[];
const settings = (body: Record<string, unknown>) => call(admin, "PUT", "/moderation/settings", body);
async function chatRoom() {
  return (await call(admin, "GET", `/spaces/${chatSpaceId}/chat`)).json.id as string;
}

beforeAll(async () => {
  const slug = `moderation-${Date.now()}`;
  s = await seed(db, slug);
  const auth = createAuth({
    db,
    baseURL: "http://test",
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [origin],
    communitySlug: slug,
    sendEmail: () => {},
  });
  app = createApp(db, [], { auth, corsOrigins: [origin] });
  admin = s.keys.admin;
  const [chat] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "chat", slug: "lounge", name: "Lounge" }).returning();
  chatSpaceId = chat!.id;
  await db.insert(schema.spaceMembers).values({ spaceId: chatSpaceId, actorId: s.actors.admin.id });
  mod = await member("mod", "moderator");
  agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "moderator-agent", scopes: { actions: ["moderation.read", "moderation.suggest"] } });
});

test("first-post review: a new member's first post waits, visible only to them and staff; approve, reject with a note, undo", async () => {
  expect((await settings({ firstPostReview: true })).json.firstPostReview).toBe(true);
  const newbie = await member("newbie");
  const other = await member("other");

  const first = await createPost(newbie.key, "Hello everyone");
  expect(first.status).toBe(200);
  expect(first.json).toMatchObject({ status: "pending", review: { status: "pending", reasons: ["first_post"] } });
  const postId = first.json.id;
  // Not visible to others, not in the space for them; the author sees it in place, with the banner info.
  expect((await call(other.key, "GET", `/posts/${postId}`)).status).toBe(404);
  expect((await call(other.key, "GET", `/spaces/${s.spaces.general.id}/posts`)).json.items.map((p: any) => p.id)).not.toContain(postId);
  expect((await call(newbie.key, "GET", `/spaces/${s.spaces.general.id}/posts`)).json.items.map((p: any) => p.id)).toContain(postId);
  expect((await call(mod.key, "GET", `/posts/${postId}`)).status).toBe(200);
  // Staff are told; the queue has it.
  expect((await notes(admin)).some((x) => x.type === "review.pending")).toBe(true);
  const review = await reviewFor(postId);
  expect(review).toMatchObject({ subjectType: "post", reasons: ["first_post"], author: { id: newbie.id } });
  expect((await call(admin, "GET", "/moderation/counts")).json.reviews).toBeGreaterThan(0);

  // Members and agents cannot decide; members cannot even read the inbox.
  expect((await call(other.key, "GET", "/moderation/inbox")).status).toBe(403);
  expect((await call(other.key, "POST", `/moderation/reviews/${review.id}/decide`, { decision: "approve" })).status).toBe(403);
  expect((await call(agentKey, "GET", "/moderation/inbox")).status).toBe(200);
  expect((await call(agentKey, "POST", `/moderation/reviews/${review.id}/decide`, { decision: "approve" })).status).toBe(403);

  // A moderator rejects with a note; the author sees it; undo puts it back in the queue.
  const rejected = await call(mod.key, "POST", `/moderation/reviews/${review.id}/decide`, { decision: "reject", note: "请补充自我介绍" });
  expect(rejected.json).toMatchObject({ status: "rejected", note: "请补充自我介绍" });
  expect((await call(newbie.key, "GET", `/posts/${postId}`)).json).toMatchObject({
    status: "rejected",
    review: { status: "rejected", note: "请补充自我介绍" },
  });
  expect((await notes(newbie.key)).find((x) => x.type === "review.rejected")?.data.note).toBe("请补充自我介绍");
  expect((await reviewFor(postId, "rejected"))?.id).toBe(review.id);
  const entry = (await logFor(newbie.id)).find((e) => e.action === "reviews.reject");
  expect(entry.canUndo).toBe(true);
  expect((await call(mod.key, "POST", `/moderation/log/${entry.id}/undo`)).json.undoneAt).not.toBeNull();
  expect((await call(newbie.key, "GET", `/posts/${postId}`)).json.status).toBe("pending");
  expect((await call(mod.key, "POST", `/moderation/log/${entry.id}/undo`)).status).toBe(409);

  // Approve: published for everyone; the next post goes straight out.
  expect((await call(admin, "POST", `/moderation/reviews/${review.id}/decide`, { decision: "approve" })).json.status).toBe("approved");
  expect((await call(other.key, "GET", `/posts/${postId}`)).json.status).toBe("published");
  expect((await notes(newbie.key)).some((x) => x.type === "review.approved")).toBe(true);
  expect((await createPost(newbie.key, "Second one")).json.status).toBe("published");
  // Undoing an approval hides it again.
  const approval = (await logFor(newbie.id)).find((e) => e.action === "reviews.approve");
  await call(admin, "POST", `/moderation/log/${approval.id}/undo`);
  expect((await call(other.key, "GET", `/posts/${postId}`)).status).toBe(404);

  // Staff never wait; with the setting off, nobody's first post waits.
  expect((await createPost(mod.key, "Moderator first post")).json.status).toBe("published");
  await settings({ firstPostReview: false });
  const later = await member("later");
  expect((await createPost(later.key, "Off now")).json.status).toBe("published");
});

test("flagging a member: four independent restrictions; posts and comments wait, chat is closed; undo restores", async () => {
  const flagged = await member("flagged");
  const other = await member("bystander");
  const host = (await createPost(other.key, "Open thread")).json.id;
  const roomId = await chatRoom();

  // Only human admins and moderators flag, and never other staff.
  expect((await call(other.key, "PUT", `/members/${flagged.id}/restrictions`, { postsNeedApproval: true })).status).toBe(403);
  const agentAll = await issueApiKey(db, { actorId: s.actors.agent.id, name: "all", scopes: { actions: ["*", "members.restrict"] } });
  expect((await call(agentAll, "PUT", `/members/${flagged.id}/restrictions`, { postsNeedApproval: true })).status).toBe(403);
  expect((await call(mod.key, "PUT", `/members/${s.actors.admin.id}/restrictions`, { chatDisabled: true })).status).toBe(403);

  const set = await call(mod.key, "PUT", `/members/${flagged.id}/restrictions`, {
    postsNeedApproval: true,
    chatDisabled: true,
    connectionRequestsDisabled: true,
    note: "广告",
  });
  expect(set.json).toMatchObject({ postsNeedApproval: true, dmsDisabled: false, chatDisabled: true, connectionRequestsDisabled: true });
  expect((await call(admin, "GET", `/members?limit=100`)).json.items.find((m: any) => m.actor.id === flagged.id).restrictions).toMatchObject({
    postsNeedApproval: true,
    chatDisabled: true,
  });

  const held = await createPost(flagged.key, "My post");
  expect(held.json).toMatchObject({ status: "pending", review: { reasons: ["flagged_member"] } });
  const c = await comment(flagged.key, host, "my comment");
  expect(c.json.status).toBe("pending");
  // The comment is shown to its author only, and does not count or notify.
  expect((await call(other.key, "GET", `/posts/${host}/comments`)).json.items.map((x: any) => x.id)).not.toContain(c.json.id);
  expect((await call(flagged.key, "GET", `/posts/${host}/comments`)).json.items.map((x: any) => x.id)).toContain(c.json.id);
  expect((await call(other.key, "GET", `/posts/${host}`)).json.commentCount).toBe(0);
  expect((await notes(other.key)).some((x) => x.type === "post.commented")).toBe(false);
  // Approving the comment publishes it and sends what it would have sent.
  const commentReview = await reviewFor(c.json.id);
  await call(mod.key, "POST", `/moderation/reviews/${commentReview.id}/decide`, { decision: "approve" });
  expect((await call(other.key, "GET", `/posts/${host}/comments`)).json.items.map((x: any) => x.id)).toContain(c.json.id);
  expect((await notes(other.key)).some((x) => x.type === "post.commented")).toBe(true);

  // No chat: still reads the chat space, cannot write; DMs are separate.
  expect((await call(flagged.key, "GET", `/conversations/${roomId}`)).json).toMatchObject({ canWrite: false, restriction: "chat_disabled" });
  expect((await call(flagged.key, "POST", `/conversations/${roomId}/messages`, { body: doc("hi") })).status).toBe(403);
  const dm = (await call(flagged.key, "POST", "/conversations/dm", { actorId: other.id })).json.id;
  expect((await call(flagged.key, "POST", `/conversations/${dm}/messages`, { body: doc("hi") })).status).toBe(200);
  // No DMs.
  await call(mod.key, "PUT", `/members/${flagged.id}/restrictions`, { dmsDisabled: true });
  expect((await call(flagged.key, "POST", `/conversations/dm`, { actorId: other.id })).status).toBe(403);

  // Undo the last flag change: DMs come back, the rest stays.
  const restrict = (await logFor(flagged.id)).filter((e) => e.action === "members.restrict");
  expect(restrict).toHaveLength(2);
  await call(mod.key, "POST", `/moderation/log/${restrict[0].id}/undo`);
  expect((await call(admin, "GET", `/members/${flagged.id}/moderation`)).json.restrictions).toEqual({
    postsNeedApproval: true,
    dmsDisabled: false,
    chatDisabled: true,
    connectionRequestsDisabled: true,
  });
});

test("word filter: posts and comments with a blocked word wait for review; chat messages are refused; staff are exempt", async () => {
  expect((await call(mod.key, "PUT", "/moderation/settings", { blockedWords: ["x"] })).status).toBe(403);
  expect((await settings({ blockedWords: [" 加微信 ", "SPAM", "spam", ""] })).json.blockedWords).toEqual(["加微信", "SPAM"]);
  const writer = await member("writer");
  const host = (await createPost(writer.key, "A fine post")).json.id;

  const held = await createPost(writer.key, "领取资料请加微信");
  expect(held.json).toMatchObject({ status: "pending", review: { reasons: ["keyword"] } });
  expect((await reviewFor(held.json.id)).matchedWords).toEqual(["加微信"]);
  expect((await comment(writer.key, host, "buy Spam now")).json.status).toBe("pending");

  const roomId = await chatRoom();
  const refused = await call(writer.key, "POST", `/conversations/${roomId}/messages`, { body: doc("spam here") });
  expect(refused.status).toBe(400);
  expect(refused.json.message).toContain("SPAM");
  expect((await call(admin, "POST", `/conversations/${roomId}/messages`, { body: doc("spam warning from staff") })).status).toBe(200);
  expect((await createPost(mod.key, "关于加微信的提醒")).json.status).toBe("published");

  // Editing a published post to add a blocked word sends it back to review.
  expect((await call(writer.key, "PATCH", `/posts/${host}`, { body: doc("now with spam") })).json.status).toBe("pending");
  await settings({ blockedWords: [] });
});

test("ban with 'delete the last 7 days': posts, comments and messages are hidden and restorable; human admins only; email cannot come back", async () => {
  // A real account, so re-signing-up can be tried.
  const email = `spammer-${Date.now()}@example.com`;
  const signUp = () =>
    app.fetch(
      new Request("http://test/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ email, password: "password123", name: "Spammer" }),
      }),
    );
  expect((await signUp()).status).toBe(200);
  const [actor] = await db.select().from(schema.actors).where(eq(schema.actors.email, email));
  await db.insert(schema.spaceMembers).values({ spaceId: chatSpaceId, actorId: actor!.id }).onConflictDoNothing();
  const spammer = { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "t", scopes: { actions: ["*"] } }) };
  const other = await member("victim");
  const host = (await createPost(other.key, "Victim's post")).json.id;
  const post = (await createPost(spammer.key, "cheap stuff")).json.id;
  const c = (await comment(spammer.key, host, "cheap stuff")).json.id;
  const msg = (await call(spammer.key, "POST", `/conversations/${await chatRoom()}/messages`, { body: doc("cheap stuff") })).json.id;
  // Older content is kept.
  const old = (await createPost(spammer.key, "an old post")).json.id;
  await db
    .update(schema.posts)
    .set({ createdAt: new Date(Date.now() - 10 * 86_400_000) })
    .where(eq(schema.posts.id, old));

  const summary = (await call(admin, "GET", `/members/${spammer.id}/moderation`)).json;
  expect(summary.recent).toEqual({ days: 7, posts: 1, comments: 1, messages: 1 });

  const ban = { status: "banned", deleteRecentContent: true, note: "多个空间发布引流广告" };
  expect((await call(mod.key, "PUT", `/members/${spammer.id}/status`, ban)).status).toBe(403);
  const agentAll = await issueApiKey(db, { actorId: s.actors.agent.id, name: "all2", scopes: { actions: ["*", "members.write"] } });
  expect((await call(agentAll, "PUT", `/members/${spammer.id}/status`, ban)).status).toBe(403);
  expect((await call(admin, "PUT", `/members/${spammer.id}/status`, ban)).status).toBe(200);

  expect((await call(other.key, "GET", `/posts/${post}`)).status).toBe(404);
  expect((await call(other.key, "GET", `/posts/${old}`)).status).toBe(200);
  expect((await call(other.key, "GET", `/posts/${host}/comments`)).json.items).toHaveLength(0);
  const [m] = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.id, msg));
  expect(m!.deletedAt).not.toBeNull();

  // The log has the ban with what it hid; restoring brings the content back and keeps the ban.
  const entry = (await logFor(spammer.id)).find((e) => e.action === "members.ban");
  expect(entry).toMatchObject({ note: "多个空间发布引流广告", removedCount: 3, canRestore: true, canUndo: true });
  expect((await call(mod.key, "POST", `/moderation/log/${entry.id}/restore`)).status).toBe(200);
  expect((await call(other.key, "GET", `/posts/${post}`)).status).toBe(200);
  expect((await call(other.key, "GET", `/posts/${host}/comments`)).json.items.map((x: any) => x.id)).toEqual([c]);
  expect((await call(mod.key, "POST", `/moderation/log/${entry.id}/restore`)).status).toBe(409);

  // The banned email cannot sign up again, even after its account is gone.
  const [account] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  await db.delete(schema.users).where(eq(schema.users.id, account!.id));
  const again = await signUp();
  expect(again.status).toBe(403);

  // Undoing the ban (admins) reinstates the member.
  expect((await call(mod.key, "POST", `/moderation/log/${entry.id}/undo`)).status).toBe(403);
  expect((await call(admin, "POST", `/moderation/log/${entry.id}/undo`)).status).toBe(200);
  const [after] = await db.select().from(schema.actors).where(eq(schema.actors.id, spammer.id));
  expect(after!.status).toBe("active");
});

test("reports on posts, comments and members: hide, warn, dismiss, undo; one inbox with tabs", async () => {
  const author = await member("author");
  const reporter = await member("reporter");
  const post = (await createPost(author.key, "rude post")).json.id;
  const c = (await comment(author.key, post, "rude comment")).json.id;

  const r1 = (await call(reporter.key, "POST", "/reports", { subjectType: "post", subjectId: post, reason: "harassment" })).json;
  const r2 = (await call(reporter.key, "POST", "/reports", { subjectType: "comment", subjectId: c, reason: "spam" })).json;
  const r3 = (await call(reporter.key, "POST", "/reports", { subjectType: "member", subjectId: author.id, reason: "other", note: "fake profile" })).json;
  const pending = (await inbox(mod.key)).filter((i) => i.kind === "report").map((i) => i.report.id);
  expect(pending).toEqual(expect.arrayContaining([r1.id, r2.id, r3.id]));

  // Hide the post (resolve); it is gone for everyone and in the "rejected" tab.
  expect((await call(mod.key, "POST", `/reports/${r1.id}/review`, { decision: "resolve", action: "remove", note: "人身攻击" })).json).toMatchObject({
    status: "resolved",
    actionTaken: "remove",
  });
  expect((await call(reporter.key, "GET", `/posts/${post}`)).status).toBe(404);
  expect((await inbox(mod.key, "rejected")).some((i) => i.kind === "report" && i.report.id === r1.id)).toBe(true);
  // Undo: the report reopens and the post comes back.
  const entry = (await logFor(author.id)).find((e) => e.action === "reports.resolve");
  await call(mod.key, "POST", `/moderation/log/${entry.id}/undo`);
  expect((await call(reporter.key, "GET", `/posts/${post}`)).status).toBe(200);
  expect((await inbox(mod.key)).some((i) => i.kind === "report" && i.report.id === r1.id)).toBe(true);

  // Warn about the comment: the author is told with the note.
  await call(mod.key, "POST", `/reports/${r2.id}/review`, { decision: "resolve", action: "warn", note: "请文明发言" });
  const warned = (await notes(author.key)).find((x) => x.type === "moderation.warned");
  expect(warned.data).toMatchObject({ note: "请文明发言", postId: post });
  // Dismiss the member report: content stays, it shows under "approved".
  await call(mod.key, "POST", `/reports/${r3.id}/review`, { decision: "dismiss", note: "资料正常" });
  expect((await inbox(mod.key, "approved")).some((i) => i.kind === "report" && i.report.id === r3.id)).toBe(true);
  // Hiding is for content, not members; banning through a report is for admins.
  const r4 = (await call(reporter.key, "POST", "/reports", { subjectType: "member", subjectId: author.id, reason: "spam" })).json;
  expect((await call(mod.key, "POST", `/reports/${r4.id}/review`, { decision: "resolve", action: "remove" })).status).toBe(400);
  expect((await call(mod.key, "POST", `/reports/${r4.id}/review`, { decision: "resolve", action: "ban" })).status).toBe(403);
  expect((await call(mod.key, "POST", `/reports/${r4.id}/review`, { decision: "resolve", action: "flag" })).json.actionTaken).toBe("flag");
  expect((await call(admin, "GET", `/members/${author.id}/moderation`)).json.restrictions.postsNeedApproval).toBe(true);
  expect((await call(admin, "GET", `/members/${author.id}/moderation`)).json.reports).toMatchObject({ total: 4 });

  // Direct hide from a post menu, restorable.
  const removed = (await call(mod.key, "POST", "/moderation/remove", { subjectType: "comment", subjectId: c })).json;
  expect(removed).toMatchObject({ action: "content.remove", removedCount: 1 });
  expect((await call(reporter.key, "GET", `/posts/${post}/comments`)).json.items).toHaveLength(0);
  await call(mod.key, "POST", `/moderation/log/${removed.id}/restore`);
  expect((await call(reporter.key, "GET", `/posts/${post}/comments`)).json.items).toHaveLength(1);
});

test("moderator agent: risky members list and suggestions as approval cards; agents never ban or hide", async () => {
  const risky = await member("risky");
  const reporter = await member("reporter2");
  const post = (await createPost(risky.key, "suspicious")).json.id;
  await call(reporter.key, "POST", "/reports", { subjectType: "post", subjectId: post, reason: "spam" });

  // Members cannot see signals; the agent can.
  expect((await call(reporter.key, "GET", "/moderation/risky-members")).status).toBe(403);
  const list = (await call(agentKey, "GET", "/moderation/risky-members")).json.items;
  const entry = list.find((i: any) => i.actor.id === risky.id);
  expect(entry.signals.openReports).toBe(1);
  expect(entry.score).toBeGreaterThan(0);
  expect(list.some((i: any) => i.actor.id === s.actors.admin.id)).toBe(false);

  // The agent outputs its list as suggestions; each is an approval card for people.
  const out = await call(agentKey, "POST", "/moderation/suggestions", {
    items: [
      { subjectType: "member", subjectId: risky.id, action: "ban", risk: "high", reason: "24 小时内在多个空间发布相同引流内容" },
      { subjectType: "post", subjectId: post, action: "remove", risk: "medium", reason: "疑似广告" },
    ],
  });
  expect(out.status).toBe(200);
  expect(out.json.items).toHaveLength(2);
  // Suggesting the same again is skipped.
  expect(
    (
      await call(agentKey, "POST", "/moderation/suggestions", {
        items: [{ subjectType: "post", subjectId: post, action: "remove", risk: "medium", reason: "again" }],
      })
    ).json.items,
  ).toHaveLength(0);
  const cards = (await inbox(admin)).filter((i) => i.kind === "report" && i.report.reporter.kind === "agent");
  const banCard = cards.find((i) => i.report.subjectId === risky.id).report;
  expect(banCard).toMatchObject({ suggestedAction: "ban", risk: "high", reporter: { id: s.actors.agent.id } });
  expect((await notes(admin)).some((x) => x.type === "moderation.suggested")).toBe(true);

  // The agent cannot act on its own suggestions or on anything else.
  expect((await call(agentKey, "POST", `/reports/${banCard.id}/review`, { decision: "resolve", action: "ban" })).status).toBe(403);
  expect((await call(agentKey, "POST", "/moderation/remove", { subjectType: "post", subjectId: post })).status).toBe(403);
  expect((await call(agentKey, "PUT", `/members/${risky.id}/status`, { status: "banned" })).status).toBe(403);
  // Agents without the scope cannot suggest.
  expect(
    (
      await call(s.keys.agent, "POST", "/moderation/suggestions", {
        items: [{ subjectType: "post", subjectId: post, action: "remove", risk: "low", reason: "x" }],
      })
    ).status,
  ).toBe(403);

  // A human admin accepts the card: the member is banned (logged, undoable).
  expect((await call(admin, "POST", `/reports/${banCard.id}/review`, { decision: "resolve", action: "ban", deleteRecentContent: true })).json.actionTaken).toBe(
    "ban",
  );
  const [after] = await db.select().from(schema.actors).where(eq(schema.actors.id, risky.id));
  expect(after!.status).toBe("banned");
  const actions = (await logFor(risky.id)).map((e) => e.action);
  expect(actions).toEqual(expect.arrayContaining(["members.ban", "reports.resolve"]));
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
