import { expect, test } from "bun:test";
import { createDraftStore } from "./drafts";
import { createOutbox as create, outboxKey, type Outgoing } from "./outbox";

const memory = () => {
  let text: string | null = null;
  return { read: () => text, write: (next: string) => void (text = next) };
};
const createOutbox = (store: ReturnType<typeof createDraftStore>) => create<Outgoing>(store, (o) => outboxKey(o.roomId, o.parentId));
const opened = (storage = memory(), actor = "ana-in-a") => {
  const store = createDraftStore(storage);
  store.open("ana", actor);
  return store;
};
const message = (id: string): Outgoing => ({ id, roomId: "r1", nodes: [], text: id, createdAt: 0 });
const listed = (store: ReturnType<typeof createDraftStore>) => store.get<Outgoing[]>(outboxKey("r1"))?.map((o) => `${o.text}${o.failed ? " failed" : ""}`) ?? [];
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("messages show at once, leave in order, and stay with a retry when they fail", async () => {
  const store = opened();
  const outbox = createOutbox(store);
  const calls: { id: string; ok: () => void; fail: () => void }[] = [];
  const send = (o: Outgoing) => new Promise<void>((ok, fail) => calls.push({ id: o.id, ok, fail: () => fail(new Error("offline")) }));
  void outbox.add(message("one"), send);
  const second = outbox.add(message("two"), send);
  expect(listed(store)).toEqual(["one", "two"]);
  await tick();
  expect(calls.map((c) => c.id)).toEqual(["one"]);
  calls[0]!.fail();
  await tick();
  expect(listed(store)).toEqual(["one failed", "two"]);
  calls[1]!.ok();
  await second;
  expect(listed(store)).toEqual(["one failed"]);
  const failed = store.get<Outgoing[]>(outboxKey("r1"))![0]!;
  const again = outbox.retry(failed, send);
  // A second tap while it is going does not send it twice.
  void outbox.retry(failed, send);
  await tick();
  expect(calls.length).toBe(3);
  calls[2]!.ok();
  await again;
  expect(listed(store)).toEqual([]);
});

test("one that was in the air when the app closed is not shown as sending, and a deleted one is never sent", async () => {
  const storage = memory();
  const before = opened(storage);
  let release = () => {};
  const held = createOutbox(before);
  void held.add(message("one"), () => new Promise<void>((ok) => (release = ok)));
  const queued = message("two");
  const sent: string[] = [];
  const second = held.add(queued, async (o) => void sent.push(o.id));
  const after = createOutbox(opened(storage));
  expect(after.sending(message("one"))).toBe(false);
  held.discard(queued);
  await tick();
  release();
  await second;
  expect(sent).toEqual([]);
});

test("a retry goes with the same id, also after the app was closed, so the server can tell it is the same message", async () => {
  const storage = memory();
  const ids: string[] = [];
  const lost = async (o: Outgoing) => {
    ids.push(o.id);
    throw new Error("no answer");
  };
  await createOutbox(opened(storage)).add(message("one"), lost);
  const store = opened(storage);
  const outbox = createOutbox(store);
  await outbox.retry(store.get<Outgoing[]>(outboxKey("r1"))![0]!, async (o) => void ids.push(o.id));
  expect(ids).toEqual(["one", "one"]);
  expect(listed(store)).toEqual([]);
});

test("switching community while a message is on its way neither loses nor misplaces it", async () => {
  const store = opened();
  const outbox = createOutbox(store);
  let answer = { ok: () => {}, fail: () => {} };
  const send = () => new Promise<void>((ok, fail) => (answer = { ok, fail: () => fail(new Error("offline")) }));
  const first = outbox.add(message("one"), send);
  await tick();
  store.open("ana", "ana-in-b");
  answer.fail();
  await first;
  expect(store.keys()).toEqual([]);
  store.open("ana", "ana-in-a");
  expect(listed(store)).toEqual(["one failed"]);
  const again = outbox.retry(store.get<Outgoing[]>(outboxKey("r1"))![0]!, send);
  await tick();
  store.open("ana", "ana-in-b");
  answer.ok();
  await again;
  store.open("ana", "ana-in-a");
  expect(listed(store)).toEqual([]);
});
