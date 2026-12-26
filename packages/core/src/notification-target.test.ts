import { expect, test } from "bun:test";
import { notificationPath, pushTarget } from "./notification-delivery";

test("a push about a comment keeps the web path and names the comment", () => {
  const n = { subjectType: "comment", subjectId: "c1", data: { postId: "p1", excerpt: "private words", firstReply: true } };
  expect(notificationPath(n)).toBe("/posts/p1");
  expect(pushTarget(n)).toEqual({ subjectType: "comment", subjectId: "c1", route: { postId: "p1", firstReply: true } });
});
