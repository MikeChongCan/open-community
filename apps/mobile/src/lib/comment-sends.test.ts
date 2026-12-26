import { expect, test } from "bun:test";
import { commentDraftKey, commentOutboxKey, createCommentSends, orNone, type CommentDraft, type OutgoingComment } from "./comment-sends";
import { createDraftStore } from "./drafts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The app on one device: `restart` is the same device after the app was killed. */
function phone(disk: { text: string | null } = { text: null }, keys = { n: 0 }) {
  const store = createDraftStore({ read: () => disk.text, write: (text) => void (disk.text = text) });
  store.open("ana", "ana-in-a");
  const sends = createCommentSends(store, () => `k${++keys.n}`);
  const calls: { key: string; body: unknown; ok: () => void; fail: () => void }[] = [];
  const send = (o: OutgoingComment) => new Promise<void>((ok, fail) => calls.push({ key: o.id, body: o.body, ok, fail: () => fail(new Error("no answer")) }));
  const field = () => store.get<CommentDraft>(commentDraftKey("p1"));
  const type = (text: string) => store.set<CommentDraft>(commentDraftKey("p1"), (d) => ({ ...d, text }));
  const outbox = () => store.get<OutgoingComment[]>(commentOutboxKey("p1")) ?? [];
  const press = () => {
    const draft = field();
    if (!draft?.text) return;
    void sends.submit({ postId: "p1", parentId: draft.replyTo?.id, body: { type: "doc", content: [draft.text] }, draft }, send);
  };
  return { store, sends, calls, send, field, type, outbox, press, restart: () => phone(disk, keys) };
}

test("a comment on its way cannot be sent again: the field is empty, also when the post is opened again", async () => {
  const p = phone();
  p.type("hello");
  p.press();
  await tick();
  expect(p.field()).toBeUndefined();
  p.press();
  await tick();
  expect(p.calls.length).toBe(1);
  p.calls[0]!.ok();
  await tick();
  expect(p.outbox()).toEqual([]);
});

test("what is typed while a comment goes stays in the field, alone", async () => {
  const p = phone();
  p.type("first");
  p.press();
  await tick();
  p.type("second");
  p.calls[0]!.ok();
  await tick();
  expect(p.field()?.text).toBe("second");
  expect(p.outbox()).toEqual([]);
});

test("a comment that did not go comes back to the field with why, and goes again as the same comment", async () => {
  const p = phone();
  p.store.set<CommentDraft>(commentDraftKey("p1"), { text: "hello", replyTo: { id: "c1", name: "Bo" } });
  p.press();
  await tick();
  p.calls[0]!.fail();
  await tick();
  expect(p.field()).toMatchObject({ text: "hello", replyTo: { id: "c1", name: "Bo" }, error: "no answer" });
  expect(p.outbox()).toEqual([]);
  p.press();
  await tick();
  expect(p.calls[1]!.key).toBe(p.calls[0]!.key);
  expect(p.field()).toBeUndefined();
  p.calls[1]!.fail();
  await tick();
  p.type("hello, edited");
  p.press();
  await tick();
  expect(p.calls[2]!.key).not.toBe(p.calls[0]!.key);
});

test("one that fails while another is being written waits beside it, whole, and can go again", async () => {
  const p = phone();
  p.type("first");
  p.press();
  await tick();
  p.type("second");
  p.calls[0]!.fail();
  await tick();
  expect(p.field()?.text).toBe("second");
  expect(p.outbox().map((o) => [o.draft.text, o.failed])).toEqual([["first", true]]);
  const again = p.sends.retry(p.outbox()[0]!, p.send);
  await tick();
  expect(p.calls[1]!.key).toBe(p.calls[0]!.key);
  p.calls[1]!.ok();
  await again;
  expect(p.outbox()).toEqual([]);
  expect(p.field()?.text).toBe("second");
});

test("a comment the app was closed on is still there and keeps its key", async () => {
  const p = phone();
  p.type("hello");
  p.press();
  await tick();
  const after = p.restart();
  const [left] = after.outbox();
  expect(after.sends.sending(left!)).toBe(false);
  void after.sends.retry(left!, after.send);
  await tick();
  expect(after.calls[0]!.key).toBe(p.calls[0]!.key);
});

/** Writes `text` in the field, sends it and lets the answer get lost. */
async function lose(p: ReturnType<typeof phone>, text: string) {
  p.type(text);
  p.press();
  await tick();
  p.calls.at(-1)!.fail();
  await tick();
  return p.calls.at(-1)!.key;
}

test("A, then B, then A again goes as A's first comment, also after the app was closed", async () => {
  const p = phone();
  const a = await lose(p, "A");
  await lose(p, "B");
  expect(await lose(p, "A")).toBe(a);
  await lose(p, "B");
  const after = p.restart();
  expect(await lose(after, "A")).toBe(a);
});

test("emptying the field on the way back to A keeps A's key", async () => {
  const p = phone();
  const a = await lose(p, "A");
  p.store.set<CommentDraft>(commentDraftKey("p1"), (d) => orNone({ ...d, text: "" }));
  expect(await lose(p, "A")).toBe(a);
});

test("earlier words are remembered when a later comment waits beside what is being written", async () => {
  const p = phone();
  const a = await lose(p, "A");
  p.type("B");
  p.press();
  await tick();
  p.type("C");
  p.calls.at(-1)!.fail();
  await tick();
  expect(p.outbox().map((o) => o.draft.text)).toEqual(["B"]);
  expect(await lose(p, "A")).toBe(a);
});

test("after a comment is confirmed out, the same words are a new comment", async () => {
  const p = phone();
  const a = await lose(p, "A");
  p.press();
  await tick();
  p.calls.at(-1)!.ok();
  await tick();
  expect(p.field()).toBeUndefined();
  expect(await lose(p, "A")).not.toBe(a);
});

test("a draft and a waiting comment stored before the history keep their keys", async () => {
  const content = (text: string) => JSON.stringify({ body: { type: "doc", content: [text] } });
  const waiting = { id: "old-b", createdAt: 1, failed: true, postId: "p1", body: { type: "doc", content: ["B"] }, draft: { text: "B" } };
  const disk = { text: JSON.stringify({ user: "ana", actors: { "ana-in-a": { [commentDraftKey("p1")]: { text: "A", attempt: { key: "old-a", content: content("A") } }, [commentOutboxKey("p1")]: [waiting] } } }) };
  const p = phone(disk);
  expect(await lose(p, "A")).toBe("old-a");
  p.store.set(commentDraftKey("p1"), undefined);
  void p.sends.retry(p.outbox()[0]!, p.send);
  await tick();
  p.calls.at(-1)!.fail();
  await tick();
  expect(await lose(p, "B")).toBe("old-b");
});
