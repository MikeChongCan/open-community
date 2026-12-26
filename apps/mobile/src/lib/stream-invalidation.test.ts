import { expect, test } from "bun:test";
import { invalidateForEvent, type ChatInvalidationKeys, type ChatStreamEvent } from "./stream-invalidation";

const keys: ChatInvalidationKeys = {
  spaces: ["spaces"],
  communities: ["communities"],
  chat: ["chat"],
  conversations: ["conversations"],
  room: (roomId) => ["room", roomId],
  messages: (roomId) => ["messages", roomId],
  pins: (roomId) => ["pins", roomId],
  thread: (messageId) => ["thread", messageId],
  threads: ["threads"],
  unreadThreads: ["unreadThreads"],
  notifications: ["notifications"],
};

const run = (event: ChatStreamEvent) => {
  const hit: readonly unknown[][] = [];
  invalidateForEvent({ invalidateQueries: ({ queryKey }) => hit.push(queryKey) }, keys, event);
  return hit;
};

test("a new post refreshes only space unread counts and the community switcher", () => {
  expect(run({ type: "post.created", roomId: "s1" })).toEqual([["spaces"], ["communities"]]);
});

test("typing events invalidate no queries", () => {
  expect(run({ type: "typing", roomId: "r1", actorId: "a1" })).toEqual([]);
});

test("top-level message events refresh the room and inbox, not the thread inbox", () => {
  expect(run({ type: "message.created", roomId: "r1", messageId: "m1", parentId: null })).toEqual([
    ["conversations"],
    ["messages", "r1"],
    ["notifications"],
  ]);
  expect(run({ type: "message.updated", roomId: "r1", messageId: "m1", parentId: null })).toEqual([
    ["conversations"],
    ["messages", "r1"],
    ["pins", "r1"],
    ["thread", "m1"],
    ["threads"],
    ["notifications"],
  ]);
  expect(run({ type: "message.deleted", roomId: "r1", messageId: "m1", parentId: null })).toEqual([
    ["conversations"],
    ["messages", "r1"],
    ["pins", "r1"],
    ["thread", "m1"],
    ["threads"],
    ["notifications"],
  ]);
});

test("thread reply events also refresh that thread and the thread inbox", () => {
  for (const type of ["message.created", "message.updated", "message.deleted"] as const) {
    expect(run({ type, roomId: "r1", messageId: "m2", parentId: "m1" })).toEqual([
      ["conversations"],
      ["messages", "r1"],
      ["thread", "m1"],
      ["threads"],
      ["unreadThreads"],
      ["notifications"],
    ]);
  }
});

test("reactions refresh only the room or thread they landed in, plus notifications", () => {
  expect(run({ type: "reaction", roomId: "r1", messageId: "m1", parentId: null })).toEqual([
    ["messages", "r1"],
    ["thread", "m1"],
    ["notifications"],
  ]);
  expect(run({ type: "reaction", roomId: "r1", messageId: "m2", parentId: "m1" })).toEqual([
    ["thread", "m1"],
    ["notifications"],
  ]);
});

test("reads refresh only the lists and room they touch; room changes refresh all chat", () => {
  expect(run({ type: "read", roomId: "r1", actorId: "a1" })).toEqual([
    ["conversations"],
    ["room", "r1"],
    ["threads"],
    ["unreadThreads"],
  ]);
  expect(run({ type: "read", roomId: "r1", actorId: "a1", messageId: "m1" })).toEqual([
    ["conversations"],
    ["room", "r1"],
    ["thread", "m1"],
    ["threads"],
    ["unreadThreads"],
  ]);
  expect(run({ type: "room.updated", roomId: "r1" })).toEqual([["chat"], ["notifications"]]);
});

test("unknown future event types fall back to chat and notifications", () => {
  expect(run({ type: "chat.future", roomId: "r1" })).toEqual([["chat"], ["notifications"]]);
});
