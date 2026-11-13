import { expect, test } from "bun:test";
import { invalidateForEvent } from "./stream-invalidation";

const keys = { spaces: ["spaces"], communities: ["communities"], chat: ["chat"], notifications: ["notifications"] };
const run = (type: string) => {
  const hit: string[] = [];
  invalidateForEvent({ invalidateQueries: ({ queryKey }) => hit.push(String(queryKey[0])) }, keys, { type });
  return hit;
};

test("a new post refreshes only space unread counts and the community switcher", () => {
  expect(run("post.created")).toEqual(["spaces", "communities"]);
});

test("chat events keep refreshing chat and notifications, reads only chat", () => {
  expect(run("message.created")).toEqual(["chat", "notifications"]);
  expect(run("read")).toEqual(["chat"]);
});
