import { expect, test } from "bun:test";
import { createDraftStore } from "./drafts";

function disk(initial: string | null = null) {
  let text = initial;
  return { read: () => text, write: (next: string) => void (text = next) };
}
const opened = (storage = disk(), user = "ana", actor = "ana-in-a") => {
  const store = createDraftStore(storage);
  store.open(user, actor);
  return store;
};

test("a draft outlives the screen and the app", () => {
  const storage = disk();
  const first = opened(storage);
  first.set("comment:p1", { text: "half a thought", pictures: [{ url: "/files/a.png", name: "a" }] });
  expect(opened(storage).get("comment:p1")).toEqual({ text: "half a thought", pictures: [{ url: "/files/a.png", name: "a" }] });
  first.set("comment:p1", undefined);
  expect(opened(storage).get("comment:p1")).toBeUndefined();
});

test("switching community and back finds every draft and unsent message again", () => {
  const storage = disk();
  const store = opened(storage);
  store.set("comment:p1", { text: "in A" });
  store.set("outbox:r1:", [{ id: "m1" }]);
  // The session moves first; the member of the other community is known a moment later.
  store.open("ana", null);
  expect(store.keys()).toEqual([]);
  store.open("ana", "ana-in-b");
  expect(store.keys()).toEqual([]);
  store.set("comment:p9", { text: "in B" });
  store.open("ana", null);
  store.open("ana", "ana-in-a");
  expect(store.keys()).toEqual(["comment:p1", "outbox:r1:"]);
  expect(opened(storage, "ana", "ana-in-b").get<{ text: string }>("comment:p9")?.text).toBe("in B");
});

test("another account on the same device sees none of them, and they are gone from the device", () => {
  const storage = disk();
  const store = opened(storage);
  store.set("chat:r1", { text: "private" });
  // The session ran out: hidden, and kept for the same person.
  store.open(null, null);
  expect(store.get("chat:r1")).toBeUndefined();
  store.open("ana", "ana-in-a");
  expect(store.get<{ text: string }>("chat:r1")?.text).toBe("private");
  store.open("bo", null);
  expect(store.keys()).toEqual([]);
  store.open("bo", "bo-in-a");
  expect(store.keys()).toEqual([]);
  expect(storage.read()).not.toContain("private");
});

test("signing out leaves nothing, not even from a send that ends later", () => {
  const storage = disk();
  const store = opened(storage);
  store.set("chat:r1", { text: "private" });
  const mine = store.own();
  store.clear();
  mine.set("chat:r1", { text: "private, late" });
  expect(storage.read()).not.toContain("private");
  store.open("ana", "ana-in-a");
  expect(store.keys()).toEqual([]);
});

test("a send that ends in another community lands with the member who sent it", () => {
  const store = opened();
  store.set("comment:p1", { text: "sent" });
  const mine = store.own();
  store.open("ana", "ana-in-b");
  mine.set("comment:p1", undefined);
  store.set("comment:p1", { text: "in B" });
  store.open("ana", "ana-in-a");
  expect(store.get("comment:p1")).toBeUndefined();
});

test("offline, the member is known and the account is not: the drafts still open", () => {
  const storage = disk();
  opened(storage).set("comment:p1", { text: "kept" });
  const store = createDraftStore(storage);
  store.open(null, "ana-in-a");
  expect(store.get<{ text: string }>("comment:p1")?.text).toBe("kept");
});

test("drafts of the previous app version are kept for the member who wrote them, and for no one else", () => {
  const old = JSON.stringify({ owner: "ana-in-a", drafts: { "chat:r1": { text: "from before" } } });
  expect(opened(disk(old)).get<{ text: string }>("chat:r1")?.text).toBe("from before");
  const storage = disk(old);
  expect(opened(storage, "bo", "bo-in-a").keys()).toEqual([]);
  expect(storage.read()).not.toContain("from before");
});

test("work begun before the account was known still lands, and one begun by another account does not", () => {
  const store = createDraftStore(disk());
  store.open(null, "ana-in-a");
  const early = store.own();
  store.open("ana", "ana-in-a");
  early.set("comment:p1", { text: "uploaded meanwhile" });
  expect(store.keys()).toEqual(["comment:p1"]);
  store.open("bo", "bo-in-a");
  early.set("comment:p1", { text: "too late" });
  expect(store.keys()).toEqual([]);
  store.open(null, "ana-in-a");
  expect(store.keys()).toEqual([]);
});
