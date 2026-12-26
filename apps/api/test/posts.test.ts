import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { InProcessRealtime, issueApiKey, notifyClosedPolls, publishScheduledPosts } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Post space settings, sorts, topics, single-post moderation, drafts and scheduling, suggestions and the import interface (#5). */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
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

const doc = (text: string, ...mentions: { id: string; label: string }[]) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((attrs) => ({ type: "mention", attrs }))] }],
});

async function member(name: string, role: "admin" | "moderator" | "member" = "member") {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function agentKey(actions: string[]) {
  return issueApiKey(db, { actorId: s.actors.agent.id, name: `agent ${n++}`, scopes: { actions } });
}

async function space(body: Record<string, unknown> = {}) {
  const res = await call(admin, "POST", "/spaces", { name: `Posts ${n++}`, ...body });
  expect(res.status).toBe(200);
  return res.json;
}

const ids = (res: { json: any }) => res.json.items.map((p: any) => p.id);
const write = async (key: string, spaceId: string, body: Record<string, unknown>) => {
  const res = await call(key, "POST", `/spaces/${spaceId}/posts`, { body: doc("text"), ...body });
  expect(res.status).toBe(200);
  return res.json;
};

beforeAll(async () => {
  s = await seed(db, `posts-${Date.now()}`);
  admin = s.keys.admin;
});

test("space settings: announcement spaces, titles, covers, kept out of the feed", async () => {
  const bob = await member("bob");
  const news = await space({ postSettings: { membersCanPost: false, allowTitles: false, allowCover: false, excludeFromFeed: true } });
  expect(news.postSettings).toMatchObject({ membersCanPost: false, allowTitles: false, allowCover: false, excludeFromFeed: true, defaultSort: "latest" });
  await call(bob.key, "POST", `/spaces/${news.id}/join`);
  expect((await call(bob.key, "GET", `/spaces/${news.id}`)).json).toMatchObject({ canWrite: true, canPost: false, canModerate: false });
  expect((await call(admin, "GET", `/spaces/${news.id}`)).json).toMatchObject({ canPost: true, canModerate: true });

  expect((await call(bob.key, "POST", `/spaces/${news.id}/posts`, { body: doc("hi") })).status).toBe(403);
  expect((await call(admin, "POST", `/spaces/${news.id}/posts`, { title: "News", body: doc("hi") })).status).toBe(400);
  expect((await call(admin, "POST", `/spaces/${news.id}/posts`, { body: doc("hi"), coverUrl: "https://example.com/a.png" })).status).toBe(400);
  const post = await write(admin, news.id, { body: doc("Launch day") });
  // Members still comment in announcement spaces.
  expect((await call(bob.key, "POST", `/posts/${post.id}/comments`, { body: doc("congrats") })).status).toBe(200);
  // The space is out of the feed; switching it back brings its posts in.
  expect(ids(await call(bob.key, "GET", "/feed"))).not.toContain(post.id);
  await call(admin, "PATCH", `/spaces/${news.id}`, { postSettings: { excludeFromFeed: false } });
  expect(ids(await call(bob.key, "GET", "/feed"))).toContain(post.id);
  // A single post can stay out of the feed too.
  await call(admin, "PATCH", `/posts/${post.id}/moderation`, { excludeFromFeed: true });
  expect(ids(await call(bob.key, "GET", "/feed"))).not.toContain(post.id);
  expect(ids(await call(bob.key, "GET", `/spaces/${news.id}/posts`))).toContain(post.id);
  // Members cannot change space settings.
  expect((await call(bob.key, "PATCH", `/spaces/${news.id}`, { postSettings: { membersCanPost: true } })).status).toBe(403);
});

test("sorts: latest, oldest, popular, likes, new activity, alphabetical, top 7/30 days, with paging; members choose only if allowed", async () => {
  const sp = await space();
  const people = await Promise.all(["p", "q", "r"].map((x) => member(x)));
  for (const p of people) await call(p.key, "POST", `/spaces/${sp.id}/join`);
  const a = await write(admin, sp.id, { title: "Banana" });
  const b = await write(admin, sp.id, { title: "apple" });
  const c = await write(admin, sp.id, { title: "Cherry" });
  // b: 2 comments; c: 3 likes; a: 1 comment (latest activity).
  await call(people[0]!.key, "POST", `/posts/${b.id}/comments`, { body: doc("1") });
  await call(people[1]!.key, "POST", `/posts/${b.id}/comments`, { body: doc("2") });
  for (const p of people) await call(p.key, "POST", "/reactions", { subjectType: "post", subjectId: c.id });
  await call(people[2]!.key, "POST", `/posts/${a.id}/comments`, { body: doc("3") });
  // a is old: published 20 days ago (outside the 7-day window).
  await call(admin, "PATCH", `/posts/${a.id}/moderation`, { publishedAt: new Date(Date.now() - 20 * 86_400_000).toISOString() });

  const list = async (sort: string, key = people[0]!.key, extra = "") => {
    const res = await call(key, "GET", `/spaces/${sp.id}/posts?sort=${sort}${extra}`);
    expect(res.status).toBe(200);
    return res;
  };
  expect(ids(await list("latest"))).toEqual([c.id, b.id, a.id]);
  expect(ids(await list("oldest"))).toEqual([a.id, b.id, c.id]);
  expect(ids(await list("popular"))).toEqual([b.id, a.id, c.id]);
  expect(ids(await list("likes"))).toEqual([c.id, b.id, a.id]);
  expect(ids(await list("activity"))).toEqual([a.id, b.id, c.id]);
  expect(ids(await list("alphabetical"))).toEqual([b.id, a.id, c.id]);
  expect(ids(await list("top_7d"))).toEqual([c.id, b.id]);
  expect(ids(await list("top_30d"))).toEqual([c.id, b.id, a.id]);

  // Paging keeps the order for every sort.
  for (const sort of ["latest", "popular", "likes", "alphabetical", "activity"]) {
    const all = ids(await list(sort));
    const first = await list(sort, people[0]!.key, "&limit=2");
    const second = await list(sort, people[0]!.key, `&limit=2&cursor=${first.json.nextCursor}`);
    expect([...ids(first), ...ids(second)]).toEqual(all);
    expect(second.json.nextCursor).toBeNull();
  }

  // Pinned posts come first.
  await call(admin, "PATCH", `/posts/${a.id}/moderation`, { pinned: true });
  expect(ids(await list("latest"))).toEqual([a.id, c.id, b.id]);

  // When members may not choose, they get the default sort; moderators still choose.
  await call(admin, "PATCH", `/spaces/${sp.id}`, { postSettings: { membersCanChooseSort: false, defaultSort: "alphabetical" } });
  const forced = await list("latest");
  expect(forced.json.sort).toBe("alphabetical");
  expect((await list("latest", admin)).json.sort).toBe("latest");

  // Feed sorts; comments latest / oldest.
  expect((await call(people[0]!.key, "GET", "/feed?sort=likes")).json.sort).toBe("likes");
  const oldest = await call(people[0]!.key, "GET", `/posts/${b.id}/comments`);
  expect(oldest.json.sort).toBe("oldest");
  expect(oldest.json.items.map((x: any) => x.bodyText)).toEqual(["1", "2"]);
  expect((await call(people[0]!.key, "GET", `/posts/${b.id}/comments?sort=latest`)).json.items.map((x: any) => x.bodyText)).toEqual(["2", "1"]);
});

test("topics: at most 10 per space and 5 per post, admin-only, required, filter with its own sort, delete moves posts", async () => {
  const bob = await member("bob");
  const sp = await space();
  await call(bob.key, "POST", `/spaces/${sp.id}/join`);
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/topics`, { name: "Nope" })).status).toBe(403);
  const topics: any[] = [];
  for (let i = 0; i < 10; i++) topics.push((await call(admin, "POST", `/spaces/${sp.id}/topics`, { name: `T${i}` })).json);
  expect((await call(admin, "POST", `/spaces/${sp.id}/topics`, { name: "T10" })).status).toBe(409);
  expect((await call(admin, "POST", `/spaces/${sp.id}/topics`, { name: "T1" })).status).toBe(409);
  const [news, help, tips] = topics;
  await call(admin, "PATCH", `/topics/${news.id}`, { adminOnly: true });
  await call(admin, "PATCH", `/topics/${tips.id}`, { defaultSort: "oldest" });

  // Five per post; topics of another space are refused; admin-only topics are for moderators.
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), topicIds: topics.slice(1, 7).map((t) => t.id) })).status).toBe(400);
  const other = await space();
  const foreign = (await call(admin, "POST", `/spaces/${other.id}/topics`, { name: "Elsewhere" })).json;
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), topicIds: [foreign.id] })).status).toBe(400);
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), topicIds: [news.id] })).status).toBe(403);
  const p1 = await write(bob.key, sp.id, { topicIds: [help.id, tips.id] });
  expect(p1.topics.map((t: any) => t.name)).toEqual(["T1", "T2"]);
  const p2 = await write(admin, sp.id, { topicIds: [news.id, tips.id] });

  // Required topic.
  await call(admin, "PATCH", `/spaces/${sp.id}`, { postSettings: { topicRequired: true } });
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x") })).status).toBe(400);

  // Filter by topic, with the topic's default sort.
  const filtered = await call(bob.key, "GET", `/spaces/${sp.id}/posts?topicId=${tips.id}`);
  expect(filtered.json.sort).toBe("oldest");
  expect(ids(filtered)).toEqual([p1.id, p2.id]);
  expect(ids(await call(bob.key, "GET", `/spaces/${sp.id}/posts?topicId=${help.id}`))).toEqual([p1.id]);
  expect((await call(bob.key, "GET", `/spaces/${sp.id}/topics`)).json.items.find((t: any) => t.id === tips.id).postCount).toBe(2);

  // Deleting a topic in use needs a topic to move its posts to.
  expect((await call(admin, "DELETE", `/topics/${tips.id}`)).status).toBe(409);
  expect((await call(admin, "DELETE", `/topics/${tips.id}`, { moveToTopicId: foreign.id })).status).toBe(400);
  expect((await call(admin, "DELETE", `/topics/${tips.id}`, { moveToTopicId: help.id })).json).toEqual({ ok: true, moved: 2 });
  expect(ids(await call(bob.key, "GET", `/spaces/${sp.id}/posts?topicId=${help.id}&sort=oldest`))).toEqual([p1.id, p2.id]);
  // An unused topic goes right away.
  expect((await call(admin, "DELETE", `/topics/${topics[9].id}`)).status).toBe(200);
});

test("single-post moderation: move, slug, change author, backfill, close vs hide comments, likes, author, pins, trending", async () => {
  const bob = await member("bob");
  const carol = await member("carol");
  const from = await space();
  const to = await space({ visibility: "private" });
  await call(bob.key, "POST", `/spaces/${from.id}/join`);
  await call(carol.key, "POST", `/spaces/${from.id}/join`);
  const post = await write(bob.key, from.id, { title: "Hello" });
  await call(carol.key, "POST", `/posts/${post.id}/comments`, { body: doc("first") });

  // Members and agents cannot moderate; agents get pointed at suggestions.
  expect((await call(carol.key, "PATCH", `/posts/${post.id}/moderation`, { pinned: true })).status).toBe(403);
  expect((await call(bob.key, "PUT", `/posts/${post.id}/author`, { authorId: carol.id })).status).toBe(403);
  const agent = await agentKey(["*"]);
  await call(admin, "POST", `/spaces/${from.id}/members`, { actorIds: [s.actors.agent.id], role: "moderator" });
  const agentTry = await call(agent, "PATCH", `/posts/${post.id}/moderation`, { pinned: true });
  expect(agentTry.status).toBe(403);
  expect(agentTry.json.message).toContain("suggest");

  // A space moderator (not community staff) can moderate.
  const mod = await member("mod");
  await call(admin, "POST", `/spaces/${from.id}/members`, { actorIds: [mod.id], role: "moderator" });
  expect((await call(mod.key, "PATCH", `/posts/${post.id}/moderation`, { slug: "Hello World" })).json.slug).toBe("hello-world");
  expect((await call(bob.key, "GET", `/spaces/${from.id}/posts/by-slug/hello-world`)).json.id).toBe(post.id);
  const other = await write(bob.key, from.id, {});
  expect((await call(admin, "PATCH", `/posts/${other.id}/moderation`, { slug: "hello-world" })).status).toBe(409);

  // Backfill: a past time only.
  expect((await call(admin, "PATCH", `/posts/${post.id}/moderation`, { publishedAt: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(400);
  const backfilled = (await call(admin, "PATCH", `/posts/${post.id}/moderation`, { publishedAt: "2024-03-01T10:00:00.000Z" })).json;
  expect(new Date(backfilled.publishedAt).toISOString()).toBe("2024-03-01T10:00:00.000Z");
  expect(new Date(backfilled.lastActivityAt).getTime()).toBeGreaterThan(Date.now() - 60_000); // the comment is newer

  // Close comments: old ones stay, no new ones (moderators may add a last word).
  await call(admin, "PATCH", `/posts/${post.id}/moderation`, { commentsClosed: true });
  expect((await call(carol.key, "POST", `/posts/${post.id}/comments`, { body: doc("more") })).status).toBe(403);
  expect((await call(carol.key, "GET", `/posts/${post.id}/comments`)).json.items).toHaveLength(1);
  expect((await call(mod.key, "POST", `/posts/${post.id}/comments`, { body: doc("closing") })).status).toBe(200);
  // Hide comments: the section is gone for members, moderators still see it.
  await call(admin, "PATCH", `/posts/${post.id}/moderation`, { commentsClosed: false, commentsHidden: true });
  expect((await call(carol.key, "GET", `/posts/${post.id}/comments`)).json.items).toEqual([]);
  expect((await call(carol.key, "GET", `/posts/${post.id}`)).json).toMatchObject({ commentsHidden: true, commentCount: 0, canModerate: false, canEdit: false });
  expect((await call(admin, "GET", `/posts/${post.id}/comments`)).json.items).toHaveLength(2);
  expect((await call(carol.key, "POST", `/posts/${post.id}/comments`, { body: doc("x") })).status).toBe(403);

  // Display flags and pins.
  const flagged = (await call(admin, "PATCH", `/posts/${post.id}/moderation`, { likesHidden: true, authorHidden: true, pinned: true, featured: true })).json;
  expect(flagged).toMatchObject({ likesHidden: true, authorHidden: true, canModerate: true });
  expect(flagged.pinnedAt).not.toBeNull();
  expect((await call(carol.key, "GET", "/feed/trending")).json.items.map((p: any) => p.id)).toContain(post.id);
  const outsider = await member("outsider");
  // Change author: the new author joins the (private) target space later; first move it.
  expect((await call(mod.key, "POST", `/posts/${post.id}/move`, { spaceId: to.id })).status).toBe(403); // not a moderator there
  const moved = await call(admin, "POST", `/posts/${post.id}/move`, { spaceId: to.id });
  expect(moved.json).toMatchObject({ spaceId: to.id, topics: [] });
  expect((await call(admin, "GET", `/posts/${post.id}/comments`)).json.items).toHaveLength(2);
  // Trending follows access: the post is now in a private space carol is not in.
  expect((await call(carol.key, "GET", "/feed/trending")).json.items.map((p: any) => p.id)).not.toContain(post.id);
  expect((await call(carol.key, "GET", `/posts/${post.id}`)).status).toBe(403);

  const changed = await call(admin, "PUT", `/posts/${post.id}/author`, { authorId: outsider.id });
  expect(changed.json.author.id).toBe(outsider.id);
  expect((await call(outsider.key, "GET", `/spaces/${to.id}`)).json).toMatchObject({ isMember: true, canView: true });
  expect((await call(outsider.key, "GET", "/notifications")).json.items).toEqual([]); // quiet by default
  const [log] = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.subjectId, post.id), eq(schema.auditLog.action, "posts.changeAuthor")));
  expect(log!.payload).toMatchObject({ from: bob.id, to: outsider.id });
  // Nor can an applicant still waiting for approval (they would join the space).
  const [applicant] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `applicant${n++}`, displayName: "Applicant", status: "pending" })
    .returning();
  expect((await call(admin, "PUT", `/posts/${post.id}/author`, { authorId: applicant!.id })).status).toBe(400);
  expect(await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, applicant!.id))).toEqual([]);
  // Someone from another community cannot become the author.
  const elsewhere = await seed(db, `posts-other-${Date.now()}`);
  expect((await call(admin, "PUT", `/posts/${post.id}/author`, { authorId: elsewhere.actors.member.id })).status).toBe(404);
});

test("editing: authors and moderators; members only publish immediately, staff draft and schedule", async () => {
  const bob = await member("bob");
  const carol = await member("carol");
  const sp = await space();
  await call(bob.key, "POST", `/spaces/${sp.id}/join`);
  await call(carol.key, "POST", `/spaces/${sp.id}/join`);
  const post = await write(bob.key, sp.id, { title: "Draft-ish" });
  expect(post).toMatchObject({ canEdit: true, canModerate: false, status: "published" });
  expect((await call(bob.key, "PATCH", `/posts/${post.id}`, { title: "Better", body: doc("hi ", { id: carol.id, label: "carol" }) })).json.title).toBe("Better");
  expect((await call(carol.key, "GET", "/notifications?tab=mentions")).json.items.map((x: any) => x.type)).toEqual(["post.mentioned"]);
  expect((await call(carol.key, "PATCH", `/posts/${post.id}`, { title: "Mine now" })).status).toBe(403);
  expect((await call(admin, "PATCH", `/posts/${post.id}`, { title: "Edited by staff" })).status).toBe(200);

  // Members cannot draft or schedule.
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), draft: true })).status).toBe(403);
  expect((await call(bob.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), publishAt: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(403);

  // A draft is invisible to members until published.
  const draft = await write(admin, sp.id, { title: "Secret plan", draft: true, body: doc("hey ", { id: carol.id, label: "carol" }) });
  expect(draft).toMatchObject({ status: "draft", publishedAt: null });
  expect((await call(carol.key, "GET", `/posts/${draft.id}`)).status).toBe(404);
  expect(ids(await call(carol.key, "GET", `/spaces/${sp.id}/posts`))).not.toContain(draft.id);
  expect((await call(carol.key, "GET", `/spaces/${sp.id}/posts?status=draft`)).status).toBe(403);
  expect(ids(await call(admin, "GET", `/spaces/${sp.id}/posts?status=draft`))).toEqual([draft.id]);
  expect((await call(carol.key, "POST", `/posts/${draft.id}/comments`, { body: doc("x") })).status).toBe(404);
  expect((await call(carol.key, "GET", "/notifications?tab=mentions")).json.items).toHaveLength(1); // not yet mentioned
  expect((await call(admin, "POST", `/posts/${draft.id}/publish`, {})).json.status).toBe("published");
  expect(ids(await call(carol.key, "GET", `/spaces/${sp.id}/posts`))).toContain(draft.id);
  expect((await call(carol.key, "GET", "/notifications?tab=mentions")).json.items).toHaveLength(2);

  // Scheduled: the worker publishes it when its time comes, as the author.
  const at = new Date(Date.now() + 3_600_000);
  const scheduled = await write(admin, sp.id, { title: "Later", publishAt: at.toISOString() });
  expect(scheduled.status).toBe("scheduled");
  expect((await call(carol.key, "GET", `/posts/${scheduled.id}`)).status).toBe(404);
  expect(ids(await call(admin, "GET", `/spaces/${sp.id}/posts?status=scheduled`))).toEqual([scheduled.id]);
  await publishScheduledPosts(db, new Date(Date.now() + 1_000));
  expect((await call(carol.key, "GET", `/posts/${scheduled.id}`)).status).toBe(404);
  const realtime = new InProcessRealtime();
  const abort = new AbortController();
  const stream = realtime.subscribe(s.communityId, abort.signal);
  const next = stream.next();
  expect(await publishScheduledPosts(db, new Date(at.getTime() + 1_000), realtime)).toBeGreaterThanOrEqual(1);
  expect((await next).value).toMatchObject({ type: "post.created", postId: scheduled.id });
  const remaining = stream.next();
  await publishScheduledPosts(db, new Date(at.getTime() + 1_000), realtime);
  abort.abort();
  expect((await remaining).done).toBe(true);
  expect((await call(carol.key, "GET", `/posts/${scheduled.id}`)).json).toMatchObject({ status: "published" });
  const [log] = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.subjectId, scheduled.id), eq(schema.auditLog.action, "posts.publish")));
  expect(log!.actorId).toBe(s.actors.admin.id);

  // A time already past is refused (not published at once), when writing and when rescheduling a draft.
  const past = new Date(Date.now() - 60_000).toISOString();
  const late = await call(admin, "POST", `/spaces/${sp.id}/posts`, { title: "Too late", body: doc("x"), publishAt: past });
  expect(late.status).toBe(400);
  expect(late.json.message).toContain("already passed");
  const another = await write(admin, sp.id, { title: "Draft again", draft: true });
  expect((await call(admin, "POST", `/posts/${another.id}/publish`, { at: past })).status).toBe(400);
  expect((await call(admin, "GET", `/posts/${another.id}`)).json.status).toBe("draft");
});

test("agents suggest topics and titles; a person accepts or dismisses", async () => {
  const bob = await member("bob");
  const sp = await space();
  await call(bob.key, "POST", `/spaces/${sp.id}/join`);
  await call(admin, "POST", `/spaces/${sp.id}/members`, { actorIds: [s.actors.agent.id] });
  const tip = (await call(admin, "POST", `/spaces/${sp.id}/topics`, { name: "Tips" })).json;
  const post = await write(bob.key, sp.id, { title: "stuff" });

  const tagger = await agentKey(["posts.read", "posts.suggest"]);
  expect((await call(tagger, "PATCH", `/posts/${post.id}`, { title: "x" })).status).toBe(403); // no direct edit
  const title = await call(tagger, "POST", `/posts/${post.id}/suggestions`, { kind: "title", title: "Three tips for new members", reason: "Clearer" });
  expect(title.status).toBe(200);
  expect(title.json).toMatchObject({ status: "pending", suggestedBy: { id: s.actors.agent.id, kind: "agent" } });
  const topics = (await call(tagger, "POST", `/posts/${post.id}/suggestions`, { kind: "topics", topicIds: [tip.id] })).json;
  expect((await call(bob.key, "POST", `/posts/${post.id}/suggestions`, { kind: "title", title: "mine" })).status).toBe(403);

  // The post is unchanged until someone accepts.
  expect((await call(bob.key, "GET", `/posts/${post.id}`)).json.title).toBe("stuff");
  expect((await call(bob.key, "GET", "/post-suggestions")).json.items).toEqual([]);
  expect((await call(admin, "GET", `/post-suggestions?postId=${post.id}`)).json.items.map((x: any) => x.id)).toEqual([topics.id, title.json.id]);
  expect((await call(tagger, "GET", "/post-suggestions")).json.items).toHaveLength(2); // its own
  expect((await call(tagger, "POST", `/post-suggestions/${title.json.id}/review`, { decision: "accept" })).status).toBe(403);
  expect((await call(bob.key, "POST", `/post-suggestions/${title.json.id}/review`, { decision: "accept" })).status).toBe(403);

  expect((await call(admin, "POST", `/post-suggestions/${title.json.id}/review`, { decision: "accept" })).json).toMatchObject({ status: "accepted", reviewedBy: { id: s.actors.admin.id } });
  expect((await call(admin, "POST", `/post-suggestions/${topics.id}/review`, { decision: "dismiss" })).json.status).toBe("dismissed");
  expect((await call(admin, "POST", `/post-suggestions/${topics.id}/review`, { decision: "accept" })).status).toBe(409);
  const after = (await call(bob.key, "GET", `/posts/${post.id}`)).json;
  expect(after).toMatchObject({ title: "Three tips for new members", topics: [] });
});

test("import write interface: original author, times and slug; no notifications; *.imported events; import.write keys only", async () => {
  const bob = await member("bob");
  const carol = await member("carol");
  const sp = await space({ visibility: "private", postSettings: { membersCanPost: false, topicRequired: true } });
  const topic = (await call(admin, "POST", `/spaces/${sp.id}/topics`, { name: "Archive", adminOnly: true })).json;
  const body = {
    spaceId: sp.id,
    authorId: bob.id,
    title: "From import",
    body: doc("old post ", { id: carol.id, label: "carol" }),
    slug: "from-import",
    topicIds: [topic.id],
    createdAt: "2023-05-01T08:00:00.000Z",
    publishedAt: "2023-05-01T09:00:00.000Z",
  };

  // A catch-all key is not enough, nor a member's import key, nor a session-less agent without the scope.
  expect((await call(admin, "POST", "/import/posts", body)).status).toBe(403);
  const memberImport = await issueApiKey(db, { actorId: bob.id, name: "imp", scopes: { actions: ["import.write"] } });
  expect((await call(memberImport, "POST", "/import/posts", body)).status).toBe(403);
  const importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "importer", scopes: { actions: ["import.write"] } });

  const res = await call(importer, "POST", "/import/posts", body);
  expect(res.status).toBe(200);
  const post = res.json;
  expect(post).toMatchObject({ slug: "from-import", author: { id: bob.id }, status: "published", topics: [{ id: topic.id }] });
  expect(new Date(post.createdAt).toISOString()).toBe(body.createdAt);
  expect(new Date(post.publishedAt).toISOString()).toBe(body.publishedAt);
  expect((await call(importer, "POST", "/import/posts", body)).status).toBe(409); // slug taken

  // The author joined the space (source "import"); a mention notified nobody.
  const [membership] = await db
    .select()
    .from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, sp.id), eq(schema.spaceMembers.actorId, bob.id)));
  expect(membership!.source).toBe("import");
  expect((await call(carol.key, "GET", "/notifications")).json.items).toEqual([]);

  const comment = await call(importer, "POST", "/import/comments", { postId: post.id, authorId: carol.id, body: doc("old reply"), createdAt: "2023-05-02T10:00:00.000Z" });
  expect(comment.status).toBe(200);
  expect(new Date(comment.json.createdAt).toISOString()).toBe("2023-05-02T10:00:00.000Z");
  const reply = await call(importer, "POST", "/import/comments", { postId: post.id, parentId: comment.json.id, authorId: bob.id, body: doc("reply"), createdAt: "2023-05-03T10:00:00.000Z" });
  expect(reply.json.parentId).toBe(comment.json.id);
  expect((await call(bob.key, "GET", "/notifications")).json.items).toEqual([]);
  const read = (await call(admin, "GET", `/posts/${post.id}`)).json;
  expect(new Date(read.lastActivityAt).toISOString()).toBe("2023-05-03T10:00:00.000Z");
  expect((await call(admin, "GET", `/posts/${post.id}/comments`)).json.items.map((c: any) => c.bodyText)).toEqual(["old reply", "reply"]);
  // Backdated content sorts by its original time.
  await write(admin, sp.id, { topicIds: [topic.id] });
  expect(ids(await call(admin, "GET", `/spaces/${sp.id}/posts?sort=latest`)).at(-1)).toBe(post.id);

  // Only *.imported events: no posts.create / comments.create for these.
  const events = await db
    .select({ type: schema.outboxEvents.type })
    .from(schema.outboxEvents)
    .where(inArray(sql`${schema.outboxEvents.payload}->>'subjectId'`, [post.id, comment.json.id, reply.json.id]));
  expect(events.map((e) => e.type).sort()).toEqual(["comment.imported", "comment.imported", "post.imported"]);

  // Another community's space does not exist for the importer.
  const elsewhere = await seed(db, `posts-import-${Date.now()}`);
  expect((await call(importer, "POST", "/import/posts", { ...body, slug: "x", spaceId: elsewhere.spaces.general.id })).status).toBe(404);
  expect((await call(importer, "POST", "/import/posts", { ...body, slug: "y", authorId: elsewhere.actors.member.id })).status).toBe(404);
});

// Test files share one Postgres; give the connections back for the files after this one.
test("typed @handles become mentions: notified like editor mentions; emails, group words and unknown handles stay text", async () => {
  const bob = await member("bob");
  const carol = await member("carol");
  const [carolRow] = await db.select().from(schema.actors).where(eq(schema.actors.id, carol.id));
  const sp = await space();
  await call(bob.key, "POST", `/spaces/${sp.id}/join`);
  await call(carol.key, "POST", `/spaces/${sp.id}/join`);
  const text = `@${carolRow!.handle.toUpperCase()} 看看这个，抄送 a@${carolRow!.handle}.com 和 @nobody_here`;
  const post = await write(bob.key, sp.id, { title: "Typed mention", body: doc(text) });
  expect(post.bodyText).toBe(text.replace(carolRow!.handle.toUpperCase(), carolRow!.handle));
  const nodes = post.body.content[0].content;
  expect(nodes[0]).toEqual({ type: "mention", attrs: { id: carol.id, label: carolRow!.handle } });
  expect(nodes.filter((x: any) => x.type === "mention")).toHaveLength(1);
  expect((await call(carol.key, "GET", "/notifications?tab=mentions")).json.items.map((x: any) => x.type)).toEqual(["post.mentioned"]);

  // In comments too.
  const comment = await call(bob.key, "POST", `/posts/${post.id}/comments`, { body: doc(`同意 @${carolRow!.handle}`) });
  expect(comment.status).toBe(200);
  expect(comment.json.body.content[0].content.at(-1)).toMatchObject({ type: "mention", attrs: { id: carol.id } });
});

afterAll(() => db.$client.end());

test("a poll must still be open when its post goes out, however it gets there", async () => {
  const sp = await space();
  const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const poll = (closesAt: string) => ({ question: "Which day?", options: ["Mon", "Fri"], closesAt });
  const refused = (res: { status: number; json: any }) => {
    expect(res.status).toBe(400);
    expect(res.json.data.reason).toBe("POLL_CLOSES_BEFORE_PUBLISH");
  };
  const create = (body: Record<string, unknown>) => call(admin, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), ...body });

  // Scheduling a new post.
  refused(await create({ publishAt: soon(120), poll: poll(soon(60)) }));
  const at = soon(120);
  refused(await create({ publishAt: at, poll: poll(at) }));
  const scheduled = (await create({ publishAt: soon(120), poll: poll(soon(180)) })).json;
  expect(scheduled.status).toBe("scheduled");

  // Editing the poll of a scheduled post, or giving it one.
  refused(await call(admin, "PUT", `/posts/${scheduled.id}/poll`, { poll: poll(soon(90)) }));
  const bare = (await create({ publishAt: soon(120) })).json;
  refused(await call(admin, "PUT", `/posts/${bare.id}/poll`, { poll: poll(soon(90)) }));

  // Changing the scheduled time, and publishing a draft whose poll has closed.
  refused(await call(admin, "POST", `/posts/${scheduled.id}/publish`, { at: soon(240) }));
  const draft = (await create({ draft: true, poll: poll(soon(60)) })).json;
  refused(await call(admin, "POST", `/posts/${draft.id}/publish`, { at: soon(90) }));
  await db.update(schema.polls).set({ closesAt: new Date(Date.now() - 1000) }).where(eq(schema.polls.postId, draft.id));
  refused(await call(admin, "POST", `/posts/${draft.id}/publish`, {}));
  expect((await call(admin, "GET", `/posts/${draft.id}`)).json.status).toBe("draft");
});

test("a scheduled post published after its poll closed tells its author, not while it waits", async () => {
  const author = await member("late", "admin");
  const sp = await space();
  await call(author.key, "POST", `/spaces/${sp.id}/join`);
  const at = new Date(Date.now() + 60_000);
  const post = (await call(author.key, "POST", `/spaces/${sp.id}/posts`, { body: doc("x"), publishAt: at.toISOString(), poll: { question: "Lunch?", options: ["a", "b"], closesAt: new Date(at.getTime() + 60_000).toISOString() } })).json;
  const closed = async () => (await call(author.key, "GET", "/notifications?limit=50")).json.items.filter((x: any) => x.type === "poll.closed");
  // The worker was away past both times: the deadline passes while the post still waits.
  const late = new Date(at.getTime() + 600_000);
  await notifyClosedPolls(db, late);
  expect(await closed()).toEqual([]);
  await publishScheduledPosts(db, late);
  await notifyClosedPolls(db, late);
  expect(await closed()).toMatchObject([{ subjectId: post.id, data: { question: "Lunch?", votes: 0 } }]);
});
