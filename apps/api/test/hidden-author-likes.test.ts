import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import {
  agentEventHandlers,
  buildWeeklyDigest,
  drainOutboxUntilEmpty,
  InProcessRealtime,
  issueApiKey,
  localEmbedder,
  mergeEventHandlers,
  notificationEventHandlers,
  sendWeeklyDigests,
  syncSearchIndex,
  workflowEventHandlers,
  type EmailMessage,
  type EventHandlers,
  type PushMessage,
} from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * An admin hides a post's author or its likes: nobody who may not moderate the post learns them, whichever way they
 * ask. The author still sees their post as theirs, and everyone still sees whether they liked it themselves.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const embedder = localEmbedder();
/** Everything the language model was given. */
const prompts: string[] = [];
const llm = { model: "fake", generate: async (o: { system: string; prompt: string }) => (prompts.push(o.system, o.prompt), "An answer [1]") };
const realtime = new InProcessRealtime();
const app = createApp(db, [], { ai: { embedder, llm }, realtime });
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;

const NAME = "Quillwort Zimmerfeld";
const TEXT = "Perambulating marmalade";
type Person = { id: string; key: string };
let author: Person, member: Person, liker: Person, moderator: Person, spaceModerator: Person, agent: Person;
let spaceId: string;
let postId: string;
/** Who may not know: a member, an agent, and an agent an admin gave a staff role. */
let outsiders: [string, string][];
/** Who moderates the post. */
let staff: [string, string][];

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}
async function ok(key: string, method: string, path: string, body?: unknown) {
  const res = await call(key, method, path, body);
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
}
async function mcp(key: string, tool: string, args: unknown) {
  const res = await app.fetch(
    new Request("http://test/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    }),
  );
  return res.text();
}

const doc = (text: string, mentions: string[] = []) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }, ...mentions.map((id) => ({ type: "mention", attrs: { id } }))] }],
});

async function person(displayName: string, role: "admin" | "moderator" | "member" = "member", spaceRole: "member" | "moderator" = "member"): Promise<Person> {
  const handle = `hid${Date.now()}${n++}`;
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle, displayName, role, email: `${handle}@example.test` }).returning();
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: actor!.id, role: spaceRole });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function write(key: string, title: string, extra: Record<string, unknown> = {}) {
  return ok(key, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(`${title} body`), ...extra });
}
const moderate = (id: string, settings: Record<string, unknown>) => ok(s.keys.admin, "PATCH", `/posts/${id}/moderation`, settings);
const like = (key: string, id: string, emoji = "👍") => ok(key, "POST", "/reactions", { subjectType: "post", subjectId: id, emoji });

const found = async (key: string, query: string) => (await ok(key, "GET", `/search?q=${encodeURIComponent(TEXT)}&type=posts&${query}`)).groups.flatMap((g: any) => g.items);

/** Nothing in an answer says who wrote the post. */
const namesNobody = (answer: unknown) => {
  const text = typeof answer === "string" ? answer : JSON.stringify(answer);
  expect(text).not.toContain(author.id);
  expect(text).not.toContain(NAME);
};

const emails: EmailMessage[] = [];
const pushes: PushMessage[] = [];
const hooks: string[] = [];
const deps = {
  webUrl: "https://app.test",
  sendEmail: (m: EmailMessage) => void emails.push(m),
  push: { send: async (messages: PushMessage[]) => (pushes.push(...messages), messages.map((m) => ({ token: m.to, ok: true }))) },
};
let handlers: EventHandlers;
const drain = () => drainOutboxUntilEmpty(db, handlers);

beforeAll(async () => {
  s = await seed(db, `hidden-${Date.now()}`);
  // The worker, for this community only (test files share one outbox).
  const all = mergeEventHandlers(
    notificationEventHandlers(deps),
    workflowEventHandlers({ ai: { embedder, llm } }),
    agentEventHandlers({ fetch: async (_url, init) => (hooks.push(String(init.body)), new Response("ok")) }),
  );
  handlers = Object.fromEntries(Object.entries(all).map(([type, list]) => [type, list.map((h) => (e: any, d: any) => (e.communityId === s.communityId ? h(e, d) : undefined))]));
  await drain();
  spaceId = (await ok(s.keys.admin, "POST", "/spaces", { name: `Hidden ${n++}`, membersCanChooseSort: true })).id;
  author = await person(NAME);
  // Leaderboards rank members who can sign in.
  const userId = `hidden-author-${Date.now()}`;
  await db.insert(schema.users).values({ id: userId, name: NAME, email: `${userId}@example.test` });
  await db.update(schema.actors).set({ userId }).where(eq(schema.actors.id, author.id));
  member = await person("Plain Member");
  liker = await person("Second Liker");
  moderator = await person("Community Moderator", "moderator");
  spaceModerator = await person("Space Moderator", "member", "moderator");
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: s.actors.agent.id }).onConflictDoNothing();
  agent = { id: s.actors.agent.id, key: await issueApiKey(db, { actorId: s.actors.agent.id, name: "wild", scopes: { actions: ["*", "reports.*", "moderation.*"] } }) };
  const [staffAgent] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "agent", handle: `staffbot${Date.now()}`, displayName: "Staff Bot", role: "moderator" }).returning();
  await db.insert(schema.agents).values({ actorId: staffAgent!.id, ownerActorId: s.actors.admin.id });
  const staffAgentKey = await issueApiKey(db, { actorId: staffAgent!.id, name: "wild", scopes: { actions: ["*"] } });

  const post = await write(author.key, TEXT);
  postId = post.id;
  await like(member.key, postId);
  await like(liker.key, postId);
  await like(liker.key, postId, "❤️");
  await moderate(postId, { authorHidden: true, likesHidden: true, featured: true });
  outsiders = [
    ["member", member.key],
    ["agent", agent.key],
    ["agent with a staff role", staffAgentKey],
  ];
  staff = [
    ["admin", s.keys.admin],
    ["moderator", moderator.key],
    ["space moderator", spaceModerator.key],
  ];
}, 120_000);

afterAll(async () => {
  await db.$client.end();
});

/** Every way to read the post itself. */
const reads: [string, (key: string) => Promise<any>][] = [
  ["post", (key) => ok(key, "GET", `/posts/${postId}`)],
  ["space list", async (key) => (await ok(key, "GET", `/spaces/${spaceId}/posts?limit=50`)).items.find((p: any) => p.id === postId)],
  ["trending", async (key) => (await ok(key, "GET", "/feed/trending?limit=20")).items.find((p: any) => p.id === postId)],
  [
    "by slug",
    async (key) => {
      const [row] = await db.select({ slug: schema.posts.slug }).from(schema.posts).where(eq(schema.posts.id, postId));
      return ok(key, "GET", `/spaces/${spaceId}/posts/by-slug/${row!.slug}`);
    },
  ],
];

test("reading the post: outsiders get no author and no like count, and still see their own like", async () => {
  for (const [, read] of reads) {
    for (const [, key] of outsiders) {
      const post = await read(key);
      namesNobody(post);
      expect(post).toMatchObject({ author: null, viaAgent: null, authorHidden: true, likesHidden: true, likeCount: null });
      expect(post.reactions).toEqual(key === member.key ? [{ emoji: "👍", count: null, reactedByMe: true }] : []);
    }
    for (const [, key] of staff) {
      const post = await read(key);
      expect(post).toMatchObject({ author: { id: author.id, displayName: NAME }, likeCount: 3, canModerate: true });
      expect(post.reactions).toContainEqual({ emoji: "👍", count: 2, reactedByMe: false });
    }
    // The author's own post stays theirs, with the likes they were notified about one by one.
    expect(await read(author.key)).toMatchObject({ author: { id: author.id }, likeCount: 3, canEdit: true, canModerate: false });
  }
});

test("the home feed and saved posts keep both to themselves", async () => {
  for (const key of [member.key, agent.key]) {
    await ok(key, "PUT", `/me/bookmarks/post/${postId}`);
    const item = (await ok(key, "GET", "/feed?limit=50")).items.find((p: any) => p.id === postId);
    expect(item).toMatchObject({ author: null, likeCount: null });
    const saved = (await ok(key, "GET", "/feed?limit=50&bookmarked=true")).items.find((p: any) => p.id === postId);
    expect(saved).toMatchObject({ author: null, likeCount: null });
    const list = await ok(key, "GET", "/me/bookmarks?limit=50");
    expect(list.items.find((i: any) => i.subjectId === postId)).toMatchObject({ author: null });
    namesNobody([item, saved, list.items.find((i: any) => i.subjectId === postId)]);
  }
  await ok(spaceModerator.key, "PUT", `/me/bookmarks/post/${postId}`);
  expect((await ok(spaceModerator.key, "GET", "/me/bookmarks?limit=50")).items.find((i: any) => i.subjectId === postId)).toMatchObject({ author: { id: author.id } });
});

test("signed out: no route gives the post away", async () => {
  for (const path of [`/posts/${postId}`, `/spaces/${spaceId}/posts`, "/feed", "/feed/trending", `/reactions/breakdown?subjectType=post&subjectId=${postId}`, `/search?q=${encodeURIComponent(TEXT)}&type=posts`, "/leaderboard?window=all"]) {
    const res = await call(null, "GET", path);
    expect([path, res.status]).toEqual([path, 401]);
    namesNobody(res.json);
  }
  // The web app's own address for the post answers without it too (head tags included).
  namesNobody(await (await app.fetch(new Request(`http://test/posts/${postId}`))).text());
  namesNobody(await (await app.fetch(new Request("http://test/sitemap.xml"))).text());
  // A public page exists only for events with public RSVP: it names the hosts, never the post's author.
  expect((await app.fetch(new Request(`http://test/api/public/events/${postId}`))).status).toBe(404);
});

test("an order by likes does not tell what the count no longer does", async () => {
  const visible = await write(member.key, "One visible like");
  await like(liker.key, visible.id);
  const order = async (key: string, sort: string) => (await ok(key, "GET", `/spaces/${spaceId}/posts?limit=50&sort=${sort}`)).items.map((p: any) => p.id).filter((id: string) => id === postId || id === visible.id);
  for (const sort of ["likes", "top_7d", "top_30d"]) {
    for (const [, key] of outsiders) expect([sort, await order(key, sort)]).toEqual([sort, [visible.id, postId]]);
    for (const [, key] of [...staff, ["author", author.key] as const]) expect([sort, await order(key, sort)]).toEqual([sort, [postId, visible.id]]);
  }
  // Paging uses the same order.
  const first = await ok(member.key, "GET", `/spaces/${spaceId}/posts?limit=1&sort=likes`);
  const second = await ok(member.key, "GET", `/spaces/${spaceId}/posts?limit=1&sort=likes&cursor=${first.nextCursor}`);
  expect([first.items[0].id, second.items[0].id]).toEqual([visible.id, postId]);
});

test("the reaction breakdown: own reaction only, no counts, no people", async () => {
  const path = `/reactions/breakdown?subjectType=post&subjectId=${postId}`;
  expect(await ok(member.key, "GET", path)).toMatchObject({ total: null, canSeePeople: false, items: [{ emoji: "👍", count: null, reactedByMe: true, people: null }] });
  expect(await ok(agent.key, "GET", path)).toEqual({ total: null, canSeePeople: false, items: [] });
  for (const [, key] of staff) expect(await ok(key, "GET", path)).toMatchObject({ total: 2, canSeePeople: true });
  expect(await ok(author.key, "GET", path)).toMatchObject({ total: 2, canSeePeople: false });
  // Comments under it are not "the post's likes".
  const c = await ok(member.key, "POST", `/posts/${postId}/comments`, { body: doc("a comment") });
  await ok(liker.key, "POST", "/reactions", { subjectType: "comment", subjectId: c.id, emoji: "👍" });
  expect(await ok(agent.key, "GET", `/reactions/breakdown?subjectType=comment&subjectId=${c.id}`)).toMatchObject({ total: 1, items: [{ count: 1 }] });
});

test("liking and taking it back works, and the viewer sees their own state", async () => {
  const mine = async () => (await ok(member.key, "GET", `/posts/${postId}`)).reactions;
  expect(await like(member.key, postId)).toEqual({ reacted: false });
  expect(await mine()).toEqual([]);
  expect(await like(member.key, postId)).toEqual({ reacted: true });
  expect(await mine()).toEqual([{ emoji: "👍", count: null, reactedByMe: true }]);
});

test("search: no name on the hit, not findable by author, nothing for the model", async () => {
  for (let i = 0; i < 50 && (await syncSearchIndex(db, embedder, { batch: 200, communityId: s.communityId })).embedded > 0; i++);
  for (const [, key] of outsiders) {
    for (const query of ["", "semantic=true"]) {
      const hits = await found(key, query);
      expect(hits.find((h: any) => h.id === postId)).toMatchObject({ actor: null });
      namesNobody(hits);
      expect((await found(key, `${query}&authorId=${author.id}`)).map((h: any) => h.id)).not.toContain(postId);
    }
    // A question reaches the post through words and vectors: neither the answer, its sources nor the prompt name anyone.
    prompts.length = 0;
    const answer = await ok(key, "POST", "/ask", { q: TEXT });
    expect(answer.citations.map((c: any) => c.id)).toContain(postId);
    namesNobody(answer);
    expect(prompts.length).toBeGreaterThan(0);
    namesNobody(prompts);
  }
  for (const [, key] of [...staff, ["author", author.key] as const]) {
    expect((await found(key, `authorId=${author.id}`)).find((h: any) => h.id === postId)).toMatchObject({ actor: { id: author.id } });
  }
});

test("a profile does not list the post, except to those who may know", async () => {
  const listed = async (key: string) => (await ok(key, "GET", `/members/${author.id}/activity?limit=50`)).items.some((i: any) => i.id === postId);
  const days = async (key: string) => (await ok(key, "GET", `/members/${author.id}/heatmap`)).total;
  for (const [, key] of outsiders) {
    expect(await listed(key)).toBe(false);
    expect(await days(key)).toBe(0);
  }
  for (const [, key] of [...staff, ["author", author.key] as const]) {
    expect(await listed(key)).toBe(true);
    expect(await days(key)).toBe(1);
  }
});

test("reporting the post does not answer who wrote it", async () => {
  const report = { subjectType: "post", subjectId: postId, reason: "other" };
  const created = await ok(member.key, "POST", "/reports", report);
  expect(created.subjectActor).toBeNull();
  namesNobody(created);
  namesNobody(await ok(member.key, "POST", "/reports", report)); // already open: the same report again
  namesNobody(await ok(agent.key, "POST", "/moderation/suggestions", { items: [{ subjectType: "post", subjectId: postId, action: "remove", risk: "low", reason: "test" }] }));
  // The people who review it know.
  expect((await ok(s.keys.admin, "GET", "/reports?status=open&limit=50")).items.find((r: any) => r.id === created.id)).toMatchObject({ subjectActor: { id: author.id } });
});

test("a like moves nobody's points while the author is hidden", async () => {
  const points = async () => (await ok(member.key, "GET", "/leaderboard?window=all&limit=50")).items.find((i: any) => i.actor.id === author.id)?.points ?? 0;
  const before = await points();
  expect(before).toBe(2); // from before it was hidden
  const probe = await person("Prober");
  await like(probe.key, postId);
  expect(await points()).toBe(before);
  await like(probe.key, postId);
  expect(await points()).toBe(before);
  // Nor does taking back a like from before.
  await like(liker.key, postId, "❤️");
  await like(liker.key, postId);
  expect(await points()).toBe(before);
  // Shown again: likes count as usual, and the one taken back is not counted twice when it returns.
  const shown = await write(author.key, "Shown");
  await like(probe.key, shown.id);
  expect(await points()).toBe(before + 1);
  await like(liker.key, postId);
  await like(liker.key, postId, "❤️");
});

test("MCP tools answer like the API", async () => {
  // MCP serves agents and staff; a member's key is turned away.
  namesNobody(await mcp(member.key, "posts_get", { postId }));
  expect(await mcp(moderator.key, "posts_get", { postId })).toContain(NAME);
  for (const [, key] of outsiders.filter(([who]) => who !== "member")) {
    for (const [tool, args] of [
      ["posts_get", { postId }],
      ["posts_list", { spaceId, limit: 50 }],
      ["feed_trending", { limit: 20 }],
      ["search_query", { q: TEXT, type: "posts" }],
      ["reactions_breakdown", { subjectType: "post", subjectId: postId }],
    ] as const) {
      const answer = await mcp(key, tool, args);
      expect([tool, answer.includes('"isError":true'), answer.includes("Unknown tool")]).toEqual([tool, false, false]);
      if (tool === "posts_get") expect(answer).toContain(TEXT);
      if (tool !== "posts_list") namesNobody(answer); // the space also holds a post they signed
    }
  }
});

test("notifications, emails and pushes about a post published with its author hidden", async () => {
  const follower = await person("Follower");
  await ok(follower.key, "POST", `/members/${s.actors.admin.id}/follow`);
  const mentioned = await person("Mentioned");
  const everyone = [follower, mentioned, moderator];
  for (const p of everyone) {
    await ok(p.key, "PUT", "/notifications/preferences", { spaces: [{ spaceId, inApp: true, email: true, push: true }], categories: [{ category: "mentions", inApp: true, email: true, push: true }] });
    await ok(p.key, "POST", "/notifications/push-tokens", { token: `ExponentPushToken[hid-${p.id}]`, platform: "ios" });
  }
  // Admins prepare it as a draft, hide themselves, then publish.
  const draft = await write(s.keys.admin, "From the team", { draft: true, body: doc("Hello", [mentioned.id]) });
  await moderate(draft.id, { authorHidden: true });
  await drain();
  emails.length = 0;
  pushes.length = 0;
  await ok(s.keys.admin, "POST", `/posts/${draft.id}/publish`, {});
  await drain();
  const about = async (p: Person) => (await ok(p.key, "GET", "/notifications?limit=50")).items.filter((i: any) => i.subjectId === draft.id);
  // "Someone you follow posted" would say who: the follower hears about it like any member.
  expect(await about(follower)).toMatchObject([{ type: "post.published", actor: null }]);
  expect(await about(mentioned)).toMatchObject([{ type: "post.mentioned", actor: null }]);
  expect(await about(moderator)).toMatchObject([{ type: "post.published", actor: { id: s.actors.admin.id } }]);

  const mailOf = async (p: Person) => {
    const [row] = await db.select({ email: schema.actors.email }).from(schema.actors).where(eq(schema.actors.id, p.id));
    return emails.filter((m) => m.to === row!.email);
  };
  for (const p of [follower, mentioned]) {
    const [mail] = await mailOf(p);
    expect(mail).toBeDefined();
    expect(`${mail!.subject}\n${mail!.text}`).not.toContain("Admin ");
    const [push] = pushes.filter((m) => m.to.includes(p.id));
    expect(push).toBeDefined();
    expect(push!.body).not.toContain("Admin ");
  }
  const [staffMail] = await mailOf(moderator);
  expect(staffMail!.subject).toContain("Admin");
});

test("hiding the author later covers notifications already sent, and those still waiting to go out", async () => {
  const follower = await person("Late Follower");
  await ok(follower.key, "POST", `/members/${author.id}/follow`);
  const post = await write(author.key, "Signed at first");
  const about = async (key: string) => (await ok(key, "GET", "/notifications?limit=50")).items.filter((i: any) => i.subjectId === post.id);
  expect(await about(follower.key)).toMatchObject([{ type: "member.posted", actor: { id: author.id } }]);
  expect(await about(member.key)).toMatchObject([{ type: "post.published", actor: { id: author.id } }]);
  const unread = (await ok(follower.key, "GET", "/notifications/counts")).following;
  // The email of the follower's notification has not left yet.
  await db.update(schema.notifications).set({ email: true }).where(and(eq(schema.notifications.recipientId, follower.id), eq(schema.notifications.subjectId, post.id)));
  await moderate(post.id, { authorHidden: true });
  emails.length = 0;
  await drain();
  expect(await about(follower.key)).toEqual([]);
  expect((await ok(follower.key, "GET", "/notifications/counts")).following).toBe(unread - 1);
  expect(await about(member.key)).toMatchObject([{ type: "post.published", actor: null }]);
  expect(await about(spaceModerator.key)).toMatchObject([{ actor: { id: author.id } }]);
  // Of the emails still waiting, only the one to someone who moderates the space names them.
  const staffEmails = await db.select({ email: schema.actors.email }).from(schema.actors).where(eq(schema.actors.id, moderator.id));
  const others = emails.filter((m) => m.to !== staffEmails[0]!.email);
  expect(others.length).toBeGreaterThan(0);
  namesNobody(others);
});

test("the author still hears about likes, comments and who wrote them", async () => {
  const items = (await ok(author.key, "GET", "/notifications?limit=50")).items.filter((i: any) => i.subjectId === postId && i.type === "post.reacted");
  expect(items.map((i: any) => i.actor.id)).toContain(member.id);
});

test("live updates and agent wake-ups do not carry the author", async () => {
  const streamed = (key: string) => {
    const controller = new AbortController();
    const events: any[] = [];
    const ready = app.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${key}` }, signal: controller.signal }));
    const reading = (async () => {
      const reader = (await ready).body!.getReader();
      const decoder = new TextDecoder();
      for (let buffer = ""; ; ) {
        const { value, done } = await reader.read();
        if (done) return;
        const lines = (buffer + decoder.decode(value)).split("\n");
        buffer = lines.pop()!;
        for (const line of lines) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
      }
    })().catch(() => {});
    return { events, stop: () => (controller.abort(), reading) };
  };
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(25);
    expect(check()).toBe(true);
  };
  const created = await ok(s.keys.admin, "POST", "/agents", { handle: `waker${Date.now()}`, displayName: "Waker" });
  await db.insert(schema.spaceMembers).values({ spaceId, actorId: created.id }).onConflictDoNothing();
  await db.update(schema.agents).set({ subscribedEvents: ["post.created"] }).where(eq(schema.agents.actorId, created.id));
  const agentKey = (await ok(s.keys.admin, "POST", `/agents/${created.id}/keys`, { name: "k", actions: ["posts.read", "spaces.read", "chat.read"] })).secret;
  await ok(s.keys.admin, "POST", `/agents/${created.id}/webhooks`, { url: "https://agent.example/hook", events: [] });

  const watching = streamed(member.key);
  // The subscription is made asynchronously: publish until one signed post comes through.
  const signed: string[] = [];
  for (let i = 0; i < 20 && watching.events.length === 0; i++) {
    signed.push((await write(author.key, `Signed ${i}`)).id);
    await Bun.sleep(100);
  }
  expect(watching.events[0]).toMatchObject({ type: "post.created", actorId: author.id });
  await drain();

  const draft = await write(s.keys.admin, "Unsigned", { draft: true });
  await moderate(draft.id, { authorHidden: true });
  hooks.length = 0;
  await ok(s.keys.admin, "POST", `/posts/${draft.id}/publish`, {});
  await waitFor(() => watching.events.some((e) => e.postId === draft.id));
  const live = watching.events.find((e) => e.postId === draft.id);
  expect(live.actorId).toBeNull();
  expect(JSON.stringify(live)).not.toContain(s.actors.admin.id);
  await watching.stop();

  await drain();
  const hook = hooks.map((h) => JSON.parse(h)).find((h) => h.postId === draft.id);
  expect(hook).toMatchObject({ type: "post.created", actorId: null });
  const wakeups = async () => (await ok(agentKey, "GET", "/agents/me/wakeups?limit=50")).items;
  expect((await wakeups()).find((w: any) => w.postId === draft.id)).toMatchObject({ actorId: null });
  // A wake-up stored with the name loses it once an admin hides the author.
  const last = signed.at(-1)!;
  expect((await wakeups()).find((w: any) => w.postId === last)).toMatchObject({ actorId: author.id });
  await moderate(last, { authorHidden: true });
  expect((await wakeups()).find((w: any) => w.postId === last)).toMatchObject({ actorId: null });
});

test("a workflow does not greet a hidden author in public", async () => {
  const flow = await ok(s.keys.admin, "POST", "/workflows", {
    name: "Greet",
    agentId: s.actors.agent.id,
    trigger: { kind: "post_created", spaceId },
    action: { kind: "agent_comment", text: "Thanks {name}!" },
  });
  const draft = await write(s.keys.admin, "Greet me not", { draft: true });
  await moderate(draft.id, { authorHidden: true });
  await ok(s.keys.admin, "POST", `/posts/${draft.id}/publish`, {});
  const open = await write(author.key, "Greet me");
  await drain();
  expect((await ok(member.key, "GET", `/posts/${draft.id}/comments?limit=10`)).items).toEqual([]);
  expect((await ok(member.key, "GET", `/posts/${open.id}/comments?limit=10`)).items).toMatchObject([{ bodyText: `Thanks ${NAME}!` }]);
  await ok(s.keys.admin, "DELETE", `/workflows/${flow.id}`);
});

test("the weekly digest: no author, no likes, and a score that gives neither away", async () => {
  const find = async (p: Person) => {
    const [row] = await db.select().from(schema.actors).where(eq(schema.actors.id, p.id));
    const digest = await buildWeeklyDigest(db, row!);
    return digest.hotPosts!.find((h) => h.id === postId);
  };
  // Comments: one. Likes: three, worth nothing in what a member sees.
  for (let i = 0; i < 4; i++) await ok(liker.key, "POST", `/posts/${postId}/comments`, { body: doc(`more ${i}`) });
  const seen = await find(member);
  expect(seen).toMatchObject({ author: null, likes: null, comments: 5, score: 10 });
  namesNobody(seen);
  expect(await find(spaceModerator)).toMatchObject({ author: { id: author.id }, likes: 3, score: 13 });
  expect(await find(author)).toMatchObject({ author: { id: author.id }, likes: 3 });

  emails.length = 0;
  await sendWeeklyDigests(db, deps, { communityId: s.communityId });
  const [row] = await db.select({ email: schema.actors.email }).from(schema.actors).where(eq(schema.actors.id, member.id));
  const line = emails.find((m) => m.to === row!.email)!.text.split("\n").find((l) => l.includes(TEXT))!;
  expect(line).toContain("5");
  expect(line).not.toContain("3");
});

test("showing them again gives everything back", async () => {
  await moderate(postId, { authorHidden: false, likesHidden: false });
  expect(await ok(member.key, "GET", `/posts/${postId}`)).toMatchObject({ author: { id: author.id }, likeCount: 3 });
});
