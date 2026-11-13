import { beforeAll, expect, test } from "bun:test";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** Search results page by cursor, and chat messages are found only where the viewer could read them. */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, []);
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

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: "human", handle: `${name}${n++}`, displayName: name, role: "member" })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

const send = (key: string, roomId: string, text: string) => call(key, "POST", `/conversations/${roomId}/messages`, { body: doc(text) });
const group = (r: { json: any }, type: string) => r.json.groups.find((g: any) => g.type === type);
const texts = (r: { json: any }, type: string) => group(r, type).items.map((i: any) => i.snippet);

beforeAll(async () => {
  s = await seed(db, `search-pages-${Date.now()}`);
  admin = s.keys.admin;
});

test("a type pages by cursor: every row once, in order, and the last page has no cursor", async () => {
  const ann = await member("ann");
  for (let i = 0; i < 7; i++) {
    expect((await call(admin, "POST", `/spaces/${s.spaces.general.id}/posts`, { body: doc(`zqpaged item ${i}`) })).status).toBe(200);
  }
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const r = await call(ann.key, "GET", `/search?q=zqpaged&type=posts&limit=3${cursor ? `&cursor=${cursor}` : ""}`);
    expect(r.status).toBe(200);
    const g = group(r, "posts");
    expect(g.items.length).toBeLessThanOrEqual(3);
    seen.push(...g.items.map((i: any) => i.id));
    cursor = g.nextCursor ?? undefined;
    pages++;
  } while (cursor);
  expect(pages).toBe(3);
  expect(seen).toHaveLength(7);
  expect(new Set(seen).size).toBe(7);
  // Exactly one page of results has no next page.
  expect(group(await call(ann.key, "GET", "/search?q=zqpaged&type=posts&limit=7"), "posts").nextCursor).toBeNull();
  expect((await call(ann.key, "GET", "/search?q=zqpaged&type=posts&cursor=abc")).status).toBe(400);
});

test("messages: found in chat spaces and DMs the viewer can read, never elsewhere", async () => {
  const ann = await member("ann");
  const bob = await member("bob");
  const eve = await member("eve");

  const lounge = (await call(admin, "POST", "/spaces", { name: "Lounge", type: "chat", visibility: "open" })).json;
  const loungeRoom = (await call(admin, "GET", `/spaces/${lounge.id}/chat`)).json.id;
  await send(admin, loungeRoom, "zqmsg open lounge note");
  const inner = (await call(admin, "POST", "/spaces", { name: "Inner", type: "chat", visibility: "secret" })).json;
  const innerRoom = (await call(admin, "GET", `/spaces/${inner.id}/chat`)).json.id;
  await send(admin, innerRoom, "zqmsg secret room note");
  const dm = (await call(ann.key, "POST", "/conversations/dm", { actorId: bob.id })).json.id;
  await send(ann.key, dm, "zqmsg private to ann and bob");
  const gone = (await send(ann.key, dm, "zqmsg deleted note")).json.id;
  await call(ann.key, "DELETE", `/messages/${gone}`);

  const forAnn = await call(ann.key, "GET", "/search?q=zqmsg&type=messages");
  expect(texts(forAnn, "messages").sort()).toEqual(["zqmsg open lounge note", "zqmsg private to ann and bob"]);
  const dmHit = group(forAnn, "messages").items.find((i: any) => i.roomId === dm);
  expect(dmHit).toMatchObject({ type: "messages", title: "bob", actor: { id: ann.id }, spaceId: null });
  const spaceHit = group(forAnn, "messages").items.find((i: any) => i.roomId === loungeRoom);
  expect(spaceHit).toMatchObject({ title: "Lounge", spaceId: lounge.id });

  expect(texts(await call(bob.key, "GET", "/search?q=zqmsg&type=messages"), "messages")).toContain("zqmsg private to ann and bob");
  // Eve is in neither the DM nor the secret space.
  expect(texts(await call(eve.key, "GET", "/search?q=zqmsg&type=messages"), "messages")).toEqual(["zqmsg open lounge note"]);
  // The community-wide search offers messages too, and a space filter narrows them.
  expect(texts(await call(eve.key, "GET", "/search?q=zqmsg"), "messages")).toEqual(["zqmsg open lounge note"]);
  expect(texts(await call(ann.key, "GET", `/search?q=zqmsg&type=messages&spaceId=${lounge.id}`), "messages")).toEqual(["zqmsg open lounge note"]);
  // Staff are not special for DMs, and see secret spaces.
  expect(texts(await call(admin, "GET", "/search?q=zqmsg&type=messages"), "messages").sort()).toEqual(["zqmsg open lounge note", "zqmsg secret room note"]);
});

test("messages: hidden history stays hidden, and keys without chat.read do not search chat", async () => {
  const space = (await call(admin, "POST", "/spaces", { name: "Cohort", type: "chat", chatSettings: { historyVisibleToNewMembers: false } })).json;
  const roomId = (await call(admin, "GET", `/spaces/${space.id}/chat`)).json.id;
  await send(admin, roomId, "zqhist before you joined");
  await Bun.sleep(5);
  const late = await member("late");
  await call(admin, "POST", `/spaces/${space.id}/members`, { actorIds: [late.id] });
  await Bun.sleep(5);
  await send(admin, roomId, "zqhist after you joined");
  expect(texts(await call(late.key, "GET", "/search?q=zqhist&type=messages"), "messages")).toEqual(["zqhist after you joined"]);
  expect(texts(await call(admin, "GET", "/search?q=zqhist&type=messages"), "messages")).toHaveLength(2);

  const noChat = await issueApiKey(db, { actorId: late.id, name: "narrow", scopes: { actions: ["search.read", "posts.read"] } });
  expect((await call(noChat, "GET", "/search?q=zqhist")).json.groups.map((g: any) => g.type)).not.toContain("messages");
});
