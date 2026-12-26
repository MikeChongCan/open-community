import { afterAll, beforeAll, expect, test } from "bun:test";
import { InProcessRealtime, issueApiKey, localEmbedder, syncSearchIndex } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * A post whose author is hidden stays where it is when the viewer blocks its author: if it went away, blocking people
 * one by one would tell who wrote it. Posts that name their author are hidden by a block as always.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const embedder = localEmbedder();
const app = createApp(db, [], { ai: { embedder, llm: null }, realtime: new InProcessRealtime() });
let s: Awaited<ReturnType<typeof seed>>;
let n = 0;
const WORD = `zqhid${Date.now()}`;
type Person = { id: string; key: string };
let author: Person, viewer: Person, moderator: Person, other: Person;
/** Moderates the space, so may save drafts; unlike the community's staff, can be blocked. */
let editor: Person;
let spaceId: string, eventSpaceId: string;
let signed: any, unsigned: any, signedEvent: any, unsignedEvent: any;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
  );
  return { status: res.status, json: (await res.json()) as any };
}
async function ok(key: string, method: string, path: string, body?: unknown) {
  const res = await call(key, method, path, body);
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.json)}`);
  return res.json;
}
const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

async function person(displayName: string, spaceRole: "member" | "moderator" = "member"): Promise<Person> {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: `hbl${Date.now()}${n++}`, displayName }).returning();
  for (const id of [spaceId, eventSpaceId]) await db.insert(schema.spaceMembers).values({ spaceId: id, actorId: actor!.id, role: spaceRole });
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}
const write = (key: string, title: string, extra: Record<string, unknown> = {}) => ok(key, "POST", `/spaces/${spaceId}/posts`, { title, body: doc(`${title} body`), ...extra });
const moderate = (id: string, settings: Record<string, unknown>) => ok(s.keys.admin, "PATCH", `/posts/${id}/moderation`, settings);
const createEvent = (title: string) =>
  ok(author.key, "POST", "/events", { spaceId: eventSpaceId, title, body: doc(title), startsAt: inHours(48), endsAt: inHours(49), timezone: "UTC", location: { type: "tbd" } });
const ids = (answer: any) => answer.items.map((i: any) => i.id);
const hits = async (key: string, query: string) => (await ok(key, "GET", `/search?q=${WORD}&limit=50&${query}`)).groups.flatMap((g: any) => g.items).map((h: any) => h.id);

beforeAll(async () => {
  s = await seed(db, `hidden-blocks-${Date.now()}`);
  spaceId = (await ok(s.keys.admin, "POST", "/spaces", { name: `Blocks ${n++}`, visibility: "open" })).id;
  eventSpaceId = (await ok(s.keys.admin, "POST", "/spaces", { type: "events", name: `Block events ${n++}`, visibility: "open" })).id;
  author = await person("Writer");
  viewer = await person("Viewer");
  other = await person("Other");
  moderator = await person("Moderator", "moderator");
  editor = await person("Editor", "moderator");
  signed = await write(author.key, `${WORD} signed`);
  unsigned = await write(author.key, `${WORD} unsigned`);
  signedEvent = await createEvent(`${WORD} signed event`);
  unsignedEvent = await createEvent(`${WORD} unsigned event`);
  for (const p of [signed, signedEvent]) await moderate(p.id, { featured: true });
  for (const p of [unsigned, unsignedEvent]) await moderate(p.id, { featured: true, authorHidden: true });
  for (const p of [signed, unsigned]) await ok(viewer.key, "PUT", `/me/bookmarks/post/${p.id}`);
  for (let i = 0; i < 50 && (await syncSearchIndex(db, embedder, { batch: 200, communityId: s.communityId })).embedded > 0; i++);
  for (const who of [viewer, moderator]) for (const { id } of [author, editor]) await ok(who.key, "POST", "/chat/blocks", { actorId: id });
}, 120_000);

afterAll(() => db.$client.end());

/** Every list of posts: what it is, and the ids it gives a viewer. */
const lists: [string, (key: string) => Promise<string[]>][] = [
  ["home feed", async (key) => ids(await ok(key, "GET", "/feed?limit=50"))],
  ["space", async (key) => ids(await ok(key, "GET", `/spaces/${spaceId}/posts?limit=50`))],
  ["trending", async (key) => ids(await ok(key, "GET", "/feed/trending?limit=20"))],
  ["search", (key) => hits(key, "type=posts")],
  ["semantic search", (key) => hits(key, "type=posts&semantic=true")],
];

test("lists: a block hides the signed post and leaves the unsigned one", async () => {
  for (const [name, list] of [...lists, ["saved", async (key: string) => ids(await ok(key, "GET", "/feed?limit=50&bookmarked=true"))] as const]) {
    const seen = await list(viewer.key);
    expect([name, seen.includes(signed.id), seen.includes(unsigned.id)]).toEqual([name, false, true]);
  }
  const events = await hits(viewer.key, "type=events");
  expect([events.includes(signedEvent.id), events.includes(unsignedEvent.id)]).toEqual([false, true]);
  const cited = (await ok(viewer.key, "POST", "/ask", { q: `${WORD} unsigned` })).citations.map((c: any) => c.id);
  expect([cited.includes(signed.id), cited.includes(unsigned.id)]).toEqual([false, true]);
});

test("someone who knows the author (a moderator) blocks as always", async () => {
  for (const [name, list] of lists) {
    const seen = await list(moderator.key);
    expect([name, seen.includes(signed.id), seen.includes(unsigned.id)]).toEqual([name, false, false]);
  }
  expect((await call(moderator.key, "GET", `/posts/${unsigned.id}`)).status).toBe(404);
});

test("opening, commenting on, liking and following the unsigned post works; the signed one is not found", async () => {
  const comment = await ok(other.key, "POST", `/posts/${unsigned.id}/comments`, { body: doc(`${WORD} remark`) });
  const steps: [string, string, unknown?][] = [
    ["GET", "/posts/:id"],
    ["GET", "/posts/:id/comments?limit=10"],
    ["POST", "/posts/:id/follow"],
    ["POST", "/posts/:id/comments", { body: doc("hello") }],
  ];
  for (const [method, path, body] of steps) {
    expect([path, (await call(viewer.key, method, path.replace(":id", signed.id), body)).status]).toEqual([path, 404]);
    expect([path, (await call(viewer.key, method, path.replace(":id", unsigned.id), body)).status]).toEqual([path, 200]);
  }
  expect((await call(viewer.key, "GET", `/spaces/${spaceId}/posts/by-slug/${unsigned.slug}`)).status).toBe(200);
  expect((await call(viewer.key, "GET", `/events/${signedEvent.id}`)).status).toBe(404);
  expect((await call(viewer.key, "GET", `/events/${unsignedEvent.id}`)).json).toMatchObject({ hosts: [], post: { author: null } });
  expect(await hits(viewer.key, "type=comments")).toContain(comment.id);
});

test("a comment names who wrote it, also under their own unsigned post, so a block hides it", async () => {
  const comment = await ok(author.key, "POST", `/posts/${unsigned.id}/comments`, { body: doc("signed comment") });
  expect(comment.author.id).toBe(author.id);
  expect(ids(await ok(other.key, "GET", `/posts/${unsigned.id}/comments?limit=50`))).toContain(comment.id);
  expect(ids(await ok(viewer.key, "GET", `/posts/${unsigned.id}/comments?limit=50`))).not.toContain(comment.id);
});

test("notifications: the unsigned post still arrives and stays, the signed one does not", async () => {
  const about = async (who: Person, id: string) => (await ok(who.key, "GET", "/notifications?limit=50")).items.filter((i: any) => i.subjectId === id);
  // Arrived before the block.
  expect(await about(viewer, signed.id)).toEqual([]);
  expect(await about(viewer, unsigned.id)).toMatchObject([{ type: "post.published", actor: null }]);
  expect(await about(moderator, unsigned.id)).toEqual([]);
  // Published after it.
  const publish = async (title: string, authorHidden: boolean) => {
    const draft = await write(editor.key, title, { draft: true });
    await moderate(draft.id, { authorHidden });
    await ok(editor.key, "POST", `/posts/${draft.id}/publish`, {});
    return draft.id as string;
  };
  const [later, laterUnsigned] = [await publish("Later signed", false), await publish("Later unsigned", true)];
  expect(await about(viewer, later)).toEqual([]);
  expect(await about(viewer, laterUnsigned)).toMatchObject([{ type: "post.published", actor: null }]);
  expect(await about(moderator, laterUnsigned)).toEqual([]);
  // The count agrees with the list.
  const list = (await ok(viewer.key, "GET", "/notifications?limit=50")).items.filter((i: any) => !i.readAt);
  expect((await ok(viewer.key, "GET", "/notifications/counts")).all).toBe(list.length);
});

test("live updates: an unsigned post reaches someone who blocked its author", async () => {
  const controller = new AbortController();
  const events: any[] = [];
  const reading = (async () => {
    const res = await app.fetch(new Request("http://test/api/v1/chat/events", { headers: { authorization: `Bearer ${viewer.key}` }, signal: controller.signal }));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    for (let buffer = ""; ; ) {
      const { value, done } = await reader.read();
      if (done) return;
      const lines = (buffer + decoder.decode(value)).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
    }
  })().catch(() => {});
  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(25);
    expect(check()).toBe(true);
  };
  // The subscription is made asynchronously: publish until one gets through.
  for (let i = 0; i < 20 && events.length === 0; i++) {
    await write(other.key, `Ping ${i}`);
    await Bun.sleep(100);
  }
  const draft = await write(editor.key, "Live unsigned", { draft: true });
  await moderate(draft.id, { authorHidden: true });
  const open = await write(editor.key, "Live signed");
  await ok(editor.key, "POST", `/posts/${draft.id}/publish`, {});
  await waitFor(() => events.some((e) => e.postId === draft.id));
  expect(events.find((e) => e.postId === draft.id).actorId).toBeNull();
  expect(events.some((e) => e.postId === open.id)).toBe(false);
  controller.abort();
  await reading;
});
