import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { indexedIds, issueApiKey, localEmbedder, notifyClosedPolls, syncSearchIndex, type Llm } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

setDefaultTimeout(60_000);

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/**
 * Post interactions (#16): the fixed reaction set and its admin switches and breakdown, polls, global search with
 * its permission boundaries for every type (members, agents' API keys, MCP), recent searches, the semantic index,
 * "问知了" answers and AI summaries. No network: the local embedder, and a fake language model where generation matters.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const embedder = localEmbedder();
/** Records what it was asked, so tests can check nothing the viewer cannot see reaches the model. */
const prompts: string[] = [];
const fakeLlm: Llm = {
  model: "fake-llm",
  async generate({ prompt }) {
    prompts.push(prompt);
    return "根据社区内容，答案在这里 [1]。";
  },
};
const app = createApp(db, [], { ai: { embedder, llm: null } });
const appWithLlm = createApp(db, [], { ai: { embedder, llm: fakeLlm } });
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown, using = app) {
  const res = await using.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

async function mcpTool(key: string, name: string, args: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const out = (await res.json()) as any;
  return { isError: !!out.result?.isError, text: String(out.result?.content?.[0]?.text ?? "") };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

/** A signed-up member of General (listed in the directory unless hidden). */
async function member(name: string, opts: { role?: "admin" | "moderator" | "member"; showInDirectory?: boolean; headline?: string } = {}) {
  const handle = `${name.toLowerCase()}${n++}`;
  const userId = Bun.randomUUIDv7();
  await db.insert(schema.users).values({ id: userId, name, email: `${handle}@${s.communityId}.test` });
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", userId, handle, displayName: name, headline: opts.headline, role: opts.role ?? "member", showInDirectory: opts.showInDirectory ?? true })
    .returning();
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: actor!.id });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function post(key: string, spaceId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await call(key, "POST", `/spaces/${spaceId}/posts`, { title: text.split(" ")[0], body: doc(text), ...extra });
  expect(res.status).toBe(200);
  return res.json;
}

async function comment(key: string, postId: string, text: string) {
  const res = await call(key, "POST", `/posts/${postId}/comments`, { body: doc(text) });
  expect(res.status).toBe(200);
  return res.json;
}

const ids = (r: { json: any }, type: string) => ((r.json.groups as any[]).find((g) => g.type === type)?.items ?? []).map((i: any) => i.id as string);
const find = (key: string, q: string, type = "all") => call(key, "GET", `/search?q=${encodeURIComponent(q)}&type=${type}&limit=50`);

beforeAll(async () => {
  s = await seed(db, `interactions-${Date.now()}`);
  admin = s.keys.admin;
});

afterAll(() => db.$client.end());

// --- Reactions -------------------------------------------------------------------------------------

test("reactions: a fixed set on posts and comments, admins turn single ones off, any emoji stays for chat", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const p = await post(ann.key, s.spaces.general.id, "Reactions post");
  const settings = await call(bob.key, "GET", "/reactions/settings");
  expect(settings.json.reactions.map((r: any) => r.key)).toEqual(["like", "celebrate", "support", "love", "insightful", "funny"]);
  expect(settings.json.reactions.every((r: any) => r.enabled)).toBe(true);

  // Anything outside the set is refused on posts and comments; keys work like their emoji.
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "🦄" })).status).toBe(400);
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "insightful" })).json.reacted).toBe(true);
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "😂" })).json.reacted).toBe(true);
  const got = (await call(bob.key, "GET", `/posts/${p.id}`)).json.reactions;
  expect(got.map((r: any) => r.emoji).sort()).toEqual(["💡", "😂"].sort());

  // Members cannot change the set; admins can, but keep at least one.
  expect((await call(bob.key, "PUT", "/reactions/settings", { enabled: ["like"] })).status).toBe(403);
  expect((await call(admin, "PUT", "/reactions/settings", { enabled: [] })).status).toBe(400);
  const off = await call(admin, "PUT", "/reactions/settings", { enabled: ["like", "celebrate", "support", "love", "insightful"] });
  expect(off.status).toBe(200);
  expect(off.json.reactions.find((r: any) => r.key === "funny").enabled).toBe(false);
  // A turned-off reaction cannot be added any more, but one already given can be taken back.
  const carl = await member("Carl");
  expect((await call(carl.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "😂" })).status).toBe(400);
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "😂" })).json.reacted).toBe(false);
  expect((await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "😂" })).status).toBe(400);
  await call(admin, "PUT", "/reactions/settings", { enabled: ["like", "celebrate", "support", "love", "insightful", "funny"] });

  // Chat keeps the full picker (any emoji) — covered by chat tests; agents changing settings need an explicit key.
  const star = await issueApiKey(db, { actorId: s.actors.agent.id, name: "star", scopes: { actions: ["*"] } });
  expect((await call(star, "PUT", "/reactions/settings", { enabled: ["like"] })).status).toBe(403);
});

test("reactions: the breakdown shows counts to readers and who reacted to admins and moderators; points count once per person", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const p = await post(ann.key, s.spaces.general.id, "Breakdown post");
  for (const emoji of ["🎉", "💡", "❤"]) await call(bob.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji });
  await call(cat.key, "POST", "/reactions", { subjectType: "post", subjectId: p.id, emoji: "🎉" });
  // Several reactions from one person are one like (#10): Ann has 2 points, from Bob and Cat.
  const [points] = await db.select().from(schema.memberPoints).where(eq(schema.memberPoints.actorId, ann.id));
  expect(points!.points).toBe(2);

  const asMember = await call(cat.key, "GET", `/reactions/breakdown?subjectType=post&subjectId=${p.id}`);
  expect(asMember.status).toBe(200);
  expect(asMember.json).toMatchObject({ total: 2, canSeePeople: false });
  expect(asMember.json.items[0]).toMatchObject({ key: "celebrate", emoji: "🎉", label: zh("Celebrate"), count: 2, reactedByMe: true, people: null });
  expect(asMember.json.items.find((i: any) => i.key === "love").count).toBe(1);

  const asAdmin = await call(admin, "GET", `/reactions/breakdown?subjectType=post&subjectId=${p.id}`);
  expect(asAdmin.json.canSeePeople).toBe(true);
  expect(asAdmin.json.items[0].people.map((a: any) => a.id).sort()).toEqual([bob.id, cat.id].sort());

  // Secret-space posts stay 404 for non-members.
  const hidden = await post(admin, s.spaces.staff.id, "Staff only");
  expect((await call(cat.key, "GET", `/reactions/breakdown?subjectType=post&subjectId=${hidden.id}`)).status).toBe(404);
  expect((await call(cat.key, "POST", "/reactions", { subjectType: "post", subjectId: hidden.id, emoji: "👍" })).status).toBe(404);
});

// --- Polls -----------------------------------------------------------------------------------------

test("polls: 2–5 options, single choice, undo within 15 seconds, options locked once anyone voted", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const options = (k: number) => Array.from({ length: k }, (_, i) => `选项 ${i + 1}`);
  expect((await call(ann.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("poll"), poll: { question: "多久一次？", options: options(6) } })).status).toBe(400);
  expect((await call(ann.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("poll"), poll: { question: "多久一次？", options: ["每周"] } })).status).toBe(400);
  expect((await call(ann.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("poll"), poll: { question: "多久一次？", options: ["每周", "每周"] } })).status).toBe(400);
  const p = await post(ann.key, s.spaces.general.id, "活动 频率", { poll: { question: "你们的活动多久一次？", options: ["每周", "每两周", "每月"] } });
  expect(p.poll).toMatchObject({ question: "你们的活动多久一次？", closed: false, totalVotes: 0, optionsLocked: false, canSeeVoters: true, myVote: null });
  const [weekly, biweekly] = p.poll.options.map((o: any) => o.id);

  // Before anyone votes the author may change the options.
  const edited = await call(ann.key, "PUT", `/posts/${p.id}/poll`, { poll: { question: "你们的活动多久一次？", options: ["每周", "每两周", "每月", "不定期"] } });
  expect(edited.status).toBe(200);
  expect(edited.json.poll.options.map((o: any) => o.label)).toEqual(["每周", "每两周", "每月", "不定期"]);
  const opts = edited.json.poll.options.map((o: any) => o.id);
  expect(opts).not.toContain(weekly);
  expect((await call(bob.key, "PUT", `/posts/${p.id}/poll`, { poll: null })).status).toBe(403);

  const voted = await call(bob.key, "POST", `/posts/${p.id}/poll/vote`, { optionId: opts[1] });
  expect(voted.status).toBe(200);
  expect(voted.json.myVote.optionId).toBe(opts[1]);
  expect(voted.json.myVote.undoUntil).not.toBeNull();
  expect(voted.json.options[1].votes).toBe(1);
  // Single choice: a second vote is refused; undo within 15 seconds, then vote again.
  expect((await call(bob.key, "POST", `/posts/${p.id}/poll/vote`, { optionId: opts[0] })).status).toBe(409);
  const undone = await call(bob.key, "DELETE", `/posts/${p.id}/poll/vote`);
  expect(undone.status).toBe(200);
  expect(undone.json.myVote).toBeNull();
  expect(undone.json.totalVotes).toBe(0);
  await call(bob.key, "POST", `/posts/${p.id}/poll/vote`, { optionId: opts[0] });
  // After 15 seconds the vote is final.
  await db.update(schema.pollVotes).set({ createdAt: new Date(Date.now() - 16_000) }).where(eq(schema.pollVotes.actorId, bob.id));
  expect((await call(bob.key, "DELETE", `/posts/${p.id}/poll/vote`)).status).toBe(409);
  expect((await call(bob.key, "GET", `/posts/${p.id}/poll`)).json.myVote.undoUntil).toBeNull();

  // Options are locked now; the question and the results switch can still change; the poll cannot be removed.
  expect((await call(ann.key, "PUT", `/posts/${p.id}/poll`, { poll: { question: "x", options: ["A", "B"] } })).status).toBe(409);
  expect((await call(ann.key, "PUT", `/posts/${p.id}/poll`, { poll: null })).status).toBe(409);
  const renamed = await call(ann.key, "PUT", `/posts/${p.id}/poll`, { poll: { question: "活动频率？", options: ["每周", "每两周", "每月", "不定期"] } });
  expect(renamed.status).toBe(200);
  expect(renamed.json.poll).toMatchObject({ question: "活动频率？", optionsLocked: true, totalVotes: 1 });
  void biweekly;

  // Agents do not vote.
  await db.insert(schema.spaceMembers).values({ spaceId: s.spaces.general.id, actorId: s.actors.agent.id }).onConflictDoNothing();
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "voter", scopes: { actions: ["*"] } });
  expect((await call(agentKey, "POST", `/posts/${p.id}/poll/vote`, { optionId: opts[0] })).status).toBe(403);
});

test("polls: hidden results, voters and CSV for the creator and staff, deadlines close the poll and tell the creator", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const cat = await member("Cat");
  const p = await post(ann.key, s.spaces.general.id, "Secret ballot", { poll: { question: "下次在哪？", options: ["上海", "杭州"], membersSeeResults: false } });
  const [sh, hz] = p.poll.options.map((o: any) => o.id);
  await call(bob.key, "POST", `/posts/${p.id}/poll/vote`, { optionId: sh });
  await call(cat.key, "POST", `/posts/${p.id}/poll/vote`, { optionId: hz });
  // Members see no counts; the creator and admins do.
  const asBob = (await call(bob.key, "GET", `/posts/${p.id}/poll`)).json;
  expect(asBob).toMatchObject({ canSeeResults: false, totalVotes: null, canSeeVoters: false });
  expect(asBob.options.every((o: any) => o.votes === null)).toBe(true);
  expect(asBob.myVote.optionId).toBe(sh);
  expect((await call(ann.key, "GET", `/posts/${p.id}/poll`)).json.totalVotes).toBe(2);
  expect((await call(admin, "GET", `/posts/${p.id}`)).json.poll.options.map((o: any) => o.votes)).toEqual([1, 1]);

  // Voters per option and the CSV: the creator and staff only.
  expect((await call(bob.key, "GET", `/posts/${p.id}/poll/voters`)).status).toBe(403);
  expect((await call(bob.key, "GET", `/posts/${p.id}/poll/export`)).status).toBe(403);
  const voters = (await call(ann.key, "GET", `/posts/${p.id}/poll/voters`)).json;
  expect(voters.options.map((o: any) => o.voters.map((v: any) => v.actor.id))).toEqual([[bob.id], [cat.id]]);
  const csv = await call(admin, "GET", `/posts/${p.id}/poll/export`);
  expect(csv.status).toBe(200);
  expect(csv.json.csv.startsWith(`﻿${[zh("Option"), zh("Name"), zh("Username"), zh("Voted at")].join(",")}`)).toBe(true);
  expect(csv.json.csv).toContain("上海,Bob,");

  // A deadline in the past is refused; one in the future closes the poll when it comes.
  expect((await call(ann.key, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc("late"), poll: { question: "q", options: ["a", "b"], closesAt: new Date(Date.now() - 1000).toISOString() } })).status).toBe(400);
  const timed = await post(ann.key, s.spaces.general.id, "Timed poll", { poll: { question: "周末去吗？", options: ["去", "不去"], closesAt: new Date(Date.now() + 60_000).toISOString() } });
  await call(bob.key, "POST", `/posts/${timed.id}/poll/vote`, { optionId: timed.poll.options[0].id });
  await db.update(schema.polls).set({ closesAt: new Date(Date.now() - 1000) }).where(eq(schema.polls.postId, timed.id));
  expect((await call(cat.key, "GET", `/posts/${timed.id}/poll`)).json.closed).toBe(true);
  expect((await call(cat.key, "POST", `/posts/${timed.id}/poll/vote`, { optionId: timed.poll.options[1].id })).status).toBe(400);
  expect(await notifyClosedPolls(db)).toBeGreaterThanOrEqual(1);
  expect(await notifyClosedPolls(db)).toBe(0);
  const inbox = (await call(ann.key, "GET", "/notifications?limit=50")).json.items;
  const closed = inbox.filter((x: any) => x.type === "poll.closed");
  expect(closed).toHaveLength(1);
  expect(closed[0]).toMatchObject({ category: "activity", data: { question: "周末去吗？", votes: 1 } });
});

// --- Search: permission boundaries --------------------------------------------------------------------

let world: Awaited<ReturnType<typeof buildWorld>>;

/** Content of every type and visibility, each with its own word, so a search shows exactly what leaks. */
async function buildWorld() {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const hiddenMember = await member("Zqhiddenperson", { showInDirectory: false });
  const listed = await member("Zqlistedperson", { headline: "zqheadline 设计师" });
  const [inner] = await db
    .insert(schema.spaces)
    .values({ communityId: s.communityId, type: "posts", slug: `inner-${n++}`, name: "Zqinner room", description: "zqinnerdesc", visibility: "private" })
    .returning();
  await db.insert(schema.spaceMembers).values({ spaceId: inner!.id, actorId: s.actors.admin.id });
  await db.update(schema.spaces).set({ description: "zqsecretspace" }).where(eq(schema.spaces.id, s.spaces.staff.id));
  await db.update(schema.spaces).set({ description: "zqopenspace" }).where(eq(schema.spaces.id, s.spaces.general.id));

  const visible = await post(ann.key, s.spaces.general.id, "zqvisible 茶壶 kettle guide");
  const privatePost = await post(admin, inner!.id, "zqprivate 茶壶 kettle secrets");
  const secretPost = await post(admin, s.spaces.staff.id, "zqsecret 茶壶 kettle plan");
  const intros = await post(s.keys.member, s.spaces.intros.id, "zqintros 茶壶 kettle hello");
  const pending = await post(ann.key, s.spaces.general.id, "zqpending 茶壶 kettle");
  await db.update(schema.posts).set({ status: "pending" }).where(eq(schema.posts.id, pending.id));
  const rejected = await post(ann.key, s.spaces.general.id, "zqrejected 茶壶 kettle");
  await db.update(schema.posts).set({ status: "rejected" }).where(eq(schema.posts.id, rejected.id));
  const deleted = await post(ann.key, s.spaces.general.id, "zqdeleted 茶壶 kettle");
  expect((await call(ann.key, "DELETE", `/posts/${deleted.id}`)).status).toBe(200);
  const removed = await post(bob.key, s.spaces.general.id, "zqremoved 茶壶 kettle");
  expect((await call(admin, "POST", "/moderation/remove", { subjectType: "post", subjectId: removed.id })).status).toBe(200);

  const visibleComment = await comment(bob.key, visible.id, "zqcomment 茶壶 kettle reply");
  const pendingComment = await comment(bob.key, visible.id, "zqpendingcomment 茶壶 kettle");
  await db.update(schema.comments).set({ status: "pending" }).where(eq(schema.comments.id, pendingComment.id));
  const hiddenSection = await post(ann.key, s.spaces.general.id, "zqhiddensection post");
  const hiddenComment = await comment(bob.key, hiddenSection.id, "zqhiddencomment 茶壶 kettle");
  expect((await call(admin, "PATCH", `/posts/${hiddenSection.id}/moderation`, { commentsHidden: true })).status).toBe(200);
  const secretComment = await comment(admin, secretPost.id, "zqsecretcomment 茶壶 kettle");

  // An admin-only profile field: its value is never searchable.
  const field = await call(admin, "POST", "/profile-fields", { type: "short_text", label: "内部", adminOnly: true });
  expect((await call(ann.key, "PATCH", "/me/profile", { fields: [{ fieldId: field.json.id, value: "zqadminonlyvalue" }] })).status).toBe(200);

  // Events: one in an open event space, one in a secret one.
  const openEvents = (await call(admin, "POST", "/spaces", { type: "events", name: "活动", visibility: "open" })).json.id;
  const secretEvents = (await call(admin, "POST", "/spaces", { type: "events", name: "内部活动", visibility: "secret" })).json.id;
  const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const event = (spaceId: string, title: string) =>
    call(admin, "POST", "/events", { spaceId, title, body: doc(`${title} 茶壶 kettle`), startsAt: at(48), endsAt: at(49), timezone: "Asia/Shanghai", location: { type: "tbd" } });
  const openEvent = (await event(openEvents, "zqopenevent")).json;
  const secretEvent = (await event(secretEvents, "zqsecretevent")).json;

  // Lessons: published in an open course, a draft, and one in a private course the member was not granted.
  const lessons = async (settings: Record<string, unknown>, list: { title: string; draft?: boolean }[]) => {
    const c = (await call(admin, "POST", "/courses", { name: `Course ${n++}`, visibility: "open", ...settings })).json.id;
    const section = (await call(admin, "POST", `/courses/${c}/sections`, { title: "第一章" })).json.id;
    const out: string[] = [];
    for (const l of list) out.push((await call(admin, "POST", `/course-sections/${section}/lessons`, { title: l.title, blocks: [{ type: "text", doc: doc(`${l.title} 茶壶 kettle`) }] })).json.id);
    const pub = out.filter((_, i) => !list[i]!.draft);
    if (pub.length) expect((await call(admin, "POST", `/courses/${c}/publish`, { lessonIds: pub })).status).toBe(200);
    return { courseId: c as string, lessonIds: out };
  };
  const openCourse = await lessons({}, [{ title: "zqopenlesson" }, { title: "zqdraftlesson", draft: true }]);
  const lockedCourse = await lessons({ access: "private" }, [{ title: "zqlockedlesson" }]);

  return {
    ann,
    bob,
    hiddenMember,
    listed,
    inner: inner!,
    posts: { visible, privatePost, secretPost, intros, pending, rejected, deleted, removed, hiddenSection },
    comments: { visibleComment, pendingComment, hiddenComment, secretComment },
    events: { openEvent, secretEvent },
    lessons: { open: openCourse.lessonIds[0]!, draft: openCourse.lessonIds[1]!, locked: lockedCourse.lessonIds[0]! },
  };
}

test("search: members find only what they could open, type by type", async () => {
  world = await buildWorld();
  const { ann, posts: p, comments: c } = world;
  const all = await find(ann.key, "kettle");
  expect(all.status).toBe(200);
  // Posts: the open space and the intros space (open); never private, secret, held, rejected, deleted or removed posts.
  expect(ids(all, "posts").sort()).toEqual([p.visible.id, p.intros.id].sort());
  // Comments: published ones in readable spaces, not held ones, not in hidden comment sections.
  expect(ids(all, "comments")).toEqual([c.visibleComment.id]);
  // Events: open space only.
  expect(ids(all, "events")).toEqual([world.events.openEvent.id]);
  // Lessons: published and open to her; never drafts or lessons of a course she was not granted.
  expect(ids(all, "lessons")).toEqual([world.lessons.open]);
  for (const word of ["zqprivate", "zqsecret", "zqpending", "zqrejected", "zqdeleted", "zqremoved", "zqhiddencomment", "zqpendingcomment", "zqsecretcomment", "zqsecretevent", "zqdraftlesson", "zqlockedlesson"]) {
    const r = await find(ann.key, word);
    expect([word, r.json.groups.flatMap((g: any) => g.items)]).toEqual([word, []]);
  }

  // Spaces: open and private ones (with their lock), never secret ones she is not in.
  expect(ids(await find(ann.key, "zqopenspace"), "spaces")).toEqual([s.spaces.general.id]);
  const priv = await find(ann.key, "zqinnerdesc", "spaces");
  expect(priv.json.groups[0].items[0]).toMatchObject({ id: world.inner.id, visibility: "private", isMember: false });
  expect(ids(await find(ann.key, "zqsecretspace"), "spaces")).toEqual([]);

  // Members: listed ones by name or headline; never those hidden from the directory, never by admin-only fields.
  expect(ids(await find(ann.key, "zqlistedperson"), "members")).toEqual([world.listed.id]);
  expect(ids(await find(ann.key, "zqheadline"), "members")).toEqual([world.listed.id]);
  expect(ids(await find(ann.key, "zqhiddenperson"), "members")).toEqual([]);
  expect(ids(await find(admin, "zqadminonlyvalue"), "members")).toEqual([]);

  // Their author sees nothing held either: search shows published content only.
  expect(ids(await find(ann.key, "zqpending"), "posts")).toEqual([]);
});

test("search: staff see private and secret spaces and hidden comment sections, never deleted or removed content", async () => {
  const { posts: p, comments: c } = world;
  const all = await find(admin, "kettle");
  expect(ids(all, "posts").sort()).toEqual([p.visible.id, p.intros.id, p.privatePost.id, p.secretPost.id].sort());
  expect(ids(all, "comments").sort()).toEqual([c.visibleComment.id, c.hiddenComment.id, c.secretComment.id].sort());
  expect(ids(all, "events").sort()).toEqual([world.events.openEvent.id, world.events.secretEvent.id].sort());
  expect(ids(all, "lessons").sort()).toEqual([world.lessons.open, world.lessons.draft, world.lessons.locked].sort());
  expect(ids(await find(admin, "zqsecretspace"), "spaces")).toEqual([s.spaces.staff.id]);
  expect(ids(await find(admin, "zqhiddenperson"), "members")).toEqual([]);
});

test("search: tabs filter by type, space, author, kind, time and course; recent searches keep the last five", async () => {
  const { ann, posts: p } = world;
  const tab = await call(ann.key, "GET", `/search?q=kettle&type=posts&spaceId=${s.spaces.intros.id}`);
  expect(tab.json.groups.map((g: any) => g.type)).toEqual(["posts"]);
  expect(ids(tab, "posts")).toEqual([p.intros.id]);
  // A titled post shows its text under the title; an untitled one's short text is its title, shown once.
  expect(tab.json.groups[0].items[0].snippet).toContain("kettle");
  const untitled = await post(ann.key, s.spaces.general.id, "zquntitled short note", { title: undefined });
  const bare = (await call(ann.key, "GET", "/search?q=zquntitled&type=posts")).json.groups[0].items.find((h: any) => h.id === untitled.id);
  expect(bare.title).toBe("zquntitled short note");
  expect(bare.snippet).toBe("");
  expect(ids(await call(ann.key, "GET", `/search?q=kettle&type=posts&authorId=${ann.id}`), "posts")).toEqual([p.visible.id]);
  expect(ids(await call(ann.key, "GET", `/search?q=kettle&type=comments&authorId=${ann.id}`), "comments")).toEqual([]);
  expect(ids(await call(ann.key, "GET", "/search?q=kettle&type=events&when=past"), "events")).toEqual([]);
  expect(ids(await call(ann.key, "GET", "/search?q=kettle&type=events&when=upcoming"), "events")).toEqual([world.events.openEvent.id]);
  expect(ids(await call(ann.key, "GET", "/search?q=Guide&type=members&kind=agent"), "members")).toEqual([s.actors.agent.id]);
  expect(ids(await call(ann.key, "GET", "/search?q=Guide&type=members&kind=human"), "members")).toEqual([]);
  expect(ids(await call(ann.key, "GET", "/search?q=zq&type=spaces&spaceType=course"), "spaces")).toEqual([]);

  for (const q of ["one", "two", "three", "four", "five", "six"]) await call(ann.key, "GET", `/search?q=${q}&record=true`);
  await call(ann.key, "GET", "/search?q=typing&record=false");
  await call(ann.key, "GET", "/search?q=three&record=true");
  const recent = (await call(ann.key, "GET", "/search/recent")).json.items.map((r: any) => r.query);
  expect(recent).toEqual(["three", "six", "five", "four", "two"]);
  expect((await call(world.bob.key, "GET", "/search/recent")).json.items).toEqual([]);
  expect((await call(ann.key, "DELETE", "/search/recent")).status).toBe(200);
  expect((await call(ann.key, "GET", "/search/recent")).json.items).toEqual([]);
});

test("search: agents' API keys need search.read and each type's scope, and their spaces narrow everything (REST and MCP)", async () => {
  const { posts: p } = world;
  // The seeded guide key (intros only, no search scope).
  expect((await find(s.keys.agent, "kettle")).status).toBe(403);
  const scoped = await issueApiKey(db, {
    actorId: s.actors.agent.id,
    name: "searcher",
    scopes: { actions: ["search.read", "search.ask", "posts.read", "members.directory"], spaceIds: [s.spaces.intros.id] },
  });
  const r = await find(scoped, "kettle");
  expect(r.status).toBe(200);
  // Only posts in the key's space; no events, lessons or spaces (no scope for them); members it may list.
  expect(r.json.groups.map((g: any) => g.type).sort()).toEqual(["comments", "members", "posts"]);
  expect(ids(r, "posts")).toEqual([p.intros.id]);
  expect(ids(r, "comments")).toEqual([]);

  // A "*" key still cannot read secret spaces the agent is not in, nor held or hidden content.
  const star = await issueApiKey(db, { actorId: s.actors.agent.id, name: "star-search", scopes: { actions: ["*"] } });
  const wide = await find(star, "kettle");
  expect(ids(wide, "posts")).not.toContain(p.secretPost.id);
  expect(ids(wide, "posts")).not.toContain(p.privatePost.id);
  expect(ids(wide, "posts")).not.toContain(p.pending.id);
  expect(ids(wide, "comments")).not.toContain(world.comments.hiddenComment.id);
  expect(ids(wide, "events")).toEqual([world.events.openEvent.id]);
  expect(ids(wide, "lessons")).not.toContain(world.lessons.draft);
  expect(ids(wide, "spaces")).not.toContain(s.spaces.staff.id);

  // MCP: the same answers.
  const viaMcp = await mcpTool(scoped, "search_query", { q: "kettle" });
  expect(viaMcp.isError).toBe(false);
  for (const word of ["zqsecret", "zqprivate", "zqpending", "zqvisible"]) expect([word, viaMcp.text.includes(word)]).toEqual([word, false]);
  expect(viaMcp.text).toContain("zqintros");
  const starMcp = await mcpTool(star, "search_query", { q: "kettle" });
  for (const word of ["zqsecret ", "zqprivate", "zqpending", "zqhiddencomment", "zqsecretevent", "zqdraftlesson", "zqlockedlesson"]) {
    expect([word, starMcp.text.includes(word)]).toEqual([word, false]);
  }
  // Members never reach MCP.
  const res = await app.fetch(new Request("http://test/mcp", { method: "POST", headers: { authorization: `Bearer ${world.ann.key}`, "content-type": "application/json" }, body: "{}" }));
  expect(res.status).toBe(403);
});

// --- Semantic index, 问知了 ------------------------------------------------------------------------------

test("semantic index: only content open to its readers is embedded; held, hidden and removed content leaves it", async () => {
  // Sweep until everything is indexed.
  for (let i = 0; i < 50 && (await syncSearchIndex(db, embedder, { batch: 200, communityId: s.communityId })).embedded > 0; i++);
  const { posts: p, comments: c } = world;
  const postIdx = await indexedIds(db, "post", Object.values(p).map((x: any) => x.id));
  expect(postIdx.has(p.visible.id)).toBe(true);
  // Private and secret spaces are indexed for their readers; access is checked per viewer at query time.
  expect(postIdx.has(p.secretPost.id)).toBe(true);
  for (const gone of [p.pending, p.rejected, p.deleted, p.removed]) expect([gone.bodyText, postIdx.has(gone.id)]).toEqual([gone.bodyText, false]);
  const commentIdx = await indexedIds(db, "comment", Object.values(c).map((x: any) => x.id));
  expect(commentIdx.has(c.visibleComment.id)).toBe(true);
  expect(commentIdx.has(c.pendingComment.id)).toBe(false);
  expect(commentIdx.has(c.hiddenComment.id)).toBe(false);
  const lessonIdx = await indexedIds(db, "lesson", Object.values(world.lessons));
  expect(lessonIdx.has(world.lessons.open)).toBe(true);
  expect(lessonIdx.has(world.lessons.draft)).toBe(false);

  // A moderator removes an indexed post: the next sweep takes it out.
  const later = await post(world.bob.key, s.spaces.general.id, "zqlater 茶壶 kettle");
  await syncSearchIndex(db, embedder, { communityId: s.communityId });
  expect((await indexedIds(db, "post", [later.id])).has(later.id)).toBe(true);
  await call(admin, "POST", "/moderation/remove", { subjectType: "post", subjectId: later.id });
  const swept = await syncSearchIndex(db, embedder, { communityId: s.communityId });
  expect(swept.removed).toBeGreaterThanOrEqual(1);
  expect((await indexedIds(db, "post", [later.id])).has(later.id)).toBe(false);
  // Editing re-embeds (the content hash changes).
  await call(world.ann.key, "PATCH", `/posts/${p.visible.id}`, { body: doc("zqvisible 茶壶 kettle guide, updated") });
  expect((await syncSearchIndex(db, embedder, { communityId: s.communityId })).embedded).toBeGreaterThanOrEqual(1);
});

test("semantic search and 问知了 cite only what the viewer can see; without a model they return the passages", async () => {
  const { ann, posts: p } = world;
  const sem = await call(ann.key, "GET", "/search?q=茶壶&type=posts&semantic=true");
  expect(ids(sem, "posts")).not.toContain(p.secretPost.id);
  expect(ids(sem, "posts")).not.toContain(p.privatePost.id);

  const plain = await call(ann.key, "POST", "/ask", { q: "茶壶 kettle 怎么用？" });
  expect(plain.status).toBe(200);
  expect(plain.json).toMatchObject({ answer: null, generated: false, note: zh("Based only on content you can see") });
  const cited = plain.json.citations.map((x: any) => x.id);
  expect(cited.length).toBeGreaterThan(0);
  for (const hidden of [p.privatePost, p.secretPost, p.pending, p.rejected, p.deleted, p.removed]) expect(cited).not.toContain(hidden.id);
  expect(cited).not.toContain(world.comments.hiddenComment.id);
  expect(cited).not.toContain(world.lessons.locked);

  // Keyword matches count even before the worker has embedded them; unrelated vectors are not cited.
  expect((await call(ann.key, "POST", "/ask", { q: world.comments.visibleComment.bodyText })).json.citations.map((x: any) => x.id)).toContain(world.comments.visibleComment.id);
  expect((await call(ann.key, "POST", "/ask", { q: "qqxyzzy wombat" })).json.citations).toEqual([]);

  prompts.length = 0;
  const answered = await call(ann.key, "POST", "/ask", { q: "茶壶 kettle 怎么用？" }, appWithLlm);
  expect(answered.json).toMatchObject({ answer: "根据社区内容，答案在这里 [1]。", generated: true, note: zh("Based only on content you can see") });
  expect(prompts).toHaveLength(1);
  for (const word of ["zqprivate", "zqsecret", "zqpending", "zqrejected", "zqdeleted", "zqremoved", "zqhiddencomment", "zqlockedlesson", "zqdraftlesson"]) {
    expect([word, prompts[0]!.includes(word)]).toEqual([word, false]);
  }

  // Staff ask with staff's view; an agent key limited to one space cites only that space.
  const asAdmin = (await call(admin, "POST", "/ask", { q: "zqsecret 茶壶 kettle plan" })).json.citations.map((x: any) => x.id);
  expect(asAdmin).toContain(p.secretPost.id);
  const agentKey = await issueApiKey(db, { actorId: s.actors.agent.id, name: "asker", scopes: { actions: ["search.ask", "posts.read"], spaceIds: [s.spaces.intros.id] } });
  const asAgent = await call(agentKey, "POST", "/ask", { q: "茶壶 kettle" });
  expect(asAgent.status).toBe(200);
  expect(asAgent.json.citations.every((x: any) => x.spaceId === s.spaces.intros.id)).toBe(true);
  const viaMcp = await mcpTool(agentKey, "search_ask", { q: "茶壶 kettle" });
  expect(viaMcp.isError).toBe(false);
  expect(viaMcp.text).not.toContain("zqvisible");
  expect(viaMcp.text).not.toContain("zqsecret");
  expect((await call(s.keys.agent, "POST", "/ask", { q: "茶壶 kettle" })).status).toBe(403);
});

// --- AI summaries --------------------------------------------------------------------------------------

test("AI summary: only for bodies over 3,000 characters or ≥ 5 comments; held and hidden comments stay out", async () => {
  const ann = await member("Ann");
  const bob = await member("Bob");
  const short = await post(ann.key, s.spaces.general.id, "Short post");
  expect(short.summaryAvailable).toBe(false);
  expect((await call(bob.key, "GET", `/posts/${short.id}/summary`)).status).toBe(400);
  for (let i = 0; i < 4; i++) await comment(bob.key, short.id, `comment ${i}`);
  const held = await comment(bob.key, short.id, "zqheldcomment 不该进入摘要");
  await db.update(schema.comments).set({ status: "pending" }).where(eq(schema.comments.id, held.id));
  // Four visible comments (the held one does not count).
  expect((await call(bob.key, "GET", `/posts/${short.id}`)).json.summaryAvailable).toBe(false);
  await comment(bob.key, short.id, "最后一条评论：活动两周一次最好。");
  expect((await call(bob.key, "GET", `/posts/${short.id}`)).json.summaryAvailable).toBe(true);
  const extractive = await call(bob.key, "GET", `/posts/${short.id}/summary`);
  expect(extractive.status).toBe(200);
  expect(extractive.json).toMatchObject({ generated: false, basedOn: { comments: 5 } });
  expect(extractive.json.summary).not.toContain("zqheldcomment");

  prompts.length = 0;
  const generated = await call(bob.key, "GET", `/posts/${short.id}/summary`, undefined, appWithLlm);
  expect(generated.json.generated).toBe(true);
  expect(prompts[0]).toContain("活动两周一次最好");
  expect(prompts[0]).not.toContain("zqheldcomment");
  // Cached: the same content does not call the model again.
  await call(bob.key, "GET", `/posts/${short.id}/summary`, undefined, appWithLlm);
  expect(prompts).toHaveLength(1);

  // A hidden comment section counts for nothing.
  expect((await call(admin, "PATCH", `/posts/${short.id}/moderation`, { commentsHidden: true })).status).toBe(200);
  expect((await call(bob.key, "GET", `/posts/${short.id}`)).json.summaryAvailable).toBe(false);
  expect((await call(bob.key, "GET", `/posts/${short.id}/summary`)).status).toBe(400);

  // A long body qualifies on its own (3,000 characters is not enough; more is).
  const sentence = "社区冷启动先做每人必回的陪伴，再做活动。";
  const exactly = await post(ann.key, s.spaces.general.id, "x", { title: undefined, body: doc("a".repeat(3000)) });
  expect(exactly.summaryAvailable).toBe(false);
  const long = await post(ann.key, s.spaces.general.id, "x", { body: doc(sentence.repeat(160)) });
  expect(long.summaryAvailable).toBe(true);
  const sum = await call(bob.key, "GET", `/posts/${long.id}/summary`);
  expect(sum.status).toBe(200);
  expect(sum.json.summary.length).toBeGreaterThan(0);
  expect(sum.json.summary.length).toBeLessThan(sentence.length * 10);
});
