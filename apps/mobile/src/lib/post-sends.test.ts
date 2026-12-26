import { expect, test } from "bun:test";
import { createDraftStore } from "./drafts";
import { createPostSends } from "./post-sends";

type Draft = { body: string };
const KEY = "post:new:c1";

function phone(disk: { text: string | null } = { text: null }, keys = { n: 0 }) {
  const store = createDraftStore({ read: () => disk.text, write: (text) => void (disk.text = text) });
  store.open("ana", "ana-in-a");
  const open = createPostSends<Draft>(store, () => `k${++keys.n}`);
  const calls: { key: string; ok: () => void; fail: (data?: object) => void }[] = [];
  const call = (key: string) => new Promise<{ id: string }>((ok, fail) => calls.push({ key, ok: () => ok({ id: `post-${key}` }), fail: (data) => fail(Object.assign(new Error("no answer"), { data })) }));
  return { store, compose: () => open(KEY), calls, call, draft: () => store.get<Draft>(KEY)?.body, restart: () => phone(disk, keys) };
}

test("a post on its way is not sent again by a composer opened meanwhile, which learns when it is out", async () => {
  const p = phone();
  const first = p.compose().send({ body: "hello" }, p.call);
  const second = p.compose();
  expect(second.state().sending).toBe(true);
  expect(second.saved?.body).toBe("hello");
  expect(await second.send({ body: "hello" }, p.call)).toBeNull();
  expect(p.calls.length).toBe(1);
  p.calls[0]!.ok();
  expect(await first).toEqual({ id: "post-k1" });
  expect(second.state()).toMatchObject({ sending: false, postId: "post-k1" });
  expect(second.done()).toBe(true);
  expect(p.compose().done()).toBe(false);
  expect(p.draft()).toBeUndefined();
});

test("nothing writes a published post back as a draft: not an autosave, not Keep draft", async () => {
  const p = phone();
  const composer = p.compose();
  const sent = composer.send({ body: "hello" }, p.call);
  composer.save({ body: "hello" });
  p.calls[0]!.ok();
  await sent;
  composer.save({ body: "hello" });
  expect(p.draft()).toBeUndefined();
  // The next post is a new draft, and the closed composer cannot touch it.
  const next = p.compose();
  next.save({ body: "another" });
  composer.save({ body: "hello" });
  expect(composer.discard()).toBe(false);
  expect(p.draft()).toBe("another");
});

test("a post on its way cannot be deleted; one that failed can, and its draft is kept until then", async () => {
  const p = phone();
  const composer = p.compose();
  const sent = composer.send({ body: "hello" }, p.call);
  expect(composer.discard()).toBe(false);
  p.calls[0]!.fail();
  expect(await sent).toBeNull();
  expect(composer.state().sending).toBe(false);
  expect(composer.done()).toBe(false);
  expect(composer.state().error?.message).toBe("no answer");
  expect(p.draft()).toBe("hello");
  expect(composer.discard()).toBe(true);
  composer.save({ body: "hello" });
  expect(p.draft()).toBeUndefined();
  expect(composer.state().error).toBeNull();
});

test("a retry has the same key, also after the app was closed; changed words have a new one", async () => {
  const p = phone();
  void p.compose().send({ body: "hello" }, p.call);
  const after = p.restart();
  const composer = after.compose();
  // The composer saves what it shows as it opens.
  composer.save({ body: composer.saved!.body });
  const again = composer.send({ body: "hello" }, after.call);
  expect(after.calls[0]!.key).toBe(p.calls[0]!.key);
  after.calls[0]!.fail();
  await again;
  void composer.send({ body: "hello, edited" }, after.call);
  expect(after.calls[1]!.key).not.toBe(p.calls[0]!.key);
});

test("a post that went out and was deleted since does not block its draft", async () => {
  const p = phone();
  const composer = p.compose();
  const sent = composer.send({ body: "hello" }, p.call);
  p.calls[0]!.fail({ reason: "POST_ALREADY_SENT_DELETED" });
  await sent;
  void composer.send({ body: "hello" }, p.call);
  expect(p.calls[1]!.key).not.toBe(p.calls[0]!.key);
});

test("a post that ends after the person switched community leaves the other community's drafts alone", async () => {
  const p = phone();
  const sent = p.compose().send({ body: "hello" }, p.call);
  p.store.open("ana", "ana-in-b");
  expect(p.compose().state().sending).toBe(false);
  p.store.set(KEY, { body: "in B" });
  p.calls[0]!.ok();
  await sent;
  expect(p.draft()).toBe("in B");
  p.store.open("ana", "ana-in-a");
  expect(p.draft()).toBeUndefined();
});

/** Sends `body` from a composer of its own and lets the answer get lost. */
async function lose(p: ReturnType<typeof phone>, body: string) {
  const sent = p.compose().send({ body }, p.call);
  p.calls.at(-1)!.fail();
  await sent;
  return p.calls.at(-1)!.key;
}

test("A, then B, then A again goes under A's first key, also after the app was closed", async () => {
  const p = phone();
  const a = await lose(p, "A");
  await lose(p, "B");
  expect(await lose(p, "A")).toBe(a);
  await lose(p, "B");
  expect(await lose(p.restart(), "A")).toBe(a);
});

test("words taken out altogether and written again keep their key", async () => {
  const p = phone();
  const a = await lose(p, "A");
  p.compose().save(undefined);
  expect(await lose(p, "A")).toBe(a);
});

test("after a post is confirmed out, the same words are a new post", async () => {
  const p = phone();
  const a = await lose(p, "A");
  const sent = p.compose().send({ body: "A" }, p.call);
  p.calls.at(-1)!.ok();
  await sent;
  expect(await lose(p, "A")).not.toBe(a);
});

test("a deleted post forgets its own key and no other", async () => {
  const p = phone();
  const a = await lose(p, "A");
  const b = await lose(p, "B");
  const sent = p.compose().send({ body: "B" }, p.call);
  p.calls.at(-1)!.fail({ reason: "POST_ALREADY_SENT_DELETED" });
  await sent;
  expect(await lose(p, "A")).toBe(a);
  expect(await lose(p, "B")).not.toBe(b);
});

test("a draft stored with one attempt keeps that key, also once other words were sent", async () => {
  const disk = { text: JSON.stringify({ user: "ana", actors: { "ana-in-a": { [KEY]: { body: "B", attempt: { key: "old", content: JSON.stringify({ body: "A" }) } } } } }) };
  const p = phone(disk);
  p.compose().save({ body: "B" });
  await lose(p, "B");
  expect(await lose(p, "A")).toBe("old");
});
