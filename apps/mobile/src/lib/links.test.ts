import { expect, test } from "bun:test";
import { notificationHref, pushHref, pushPathHref } from "./links";

test("a tapped push opens the screen its path names, a bought course included", () => {
  expect(pushPathHref("/courses/c1")).toEqual({ pathname: "/courses/[courseId]", params: { courseId: "c1" } });
  expect(pushPathHref("/posts/p1")).toEqual({ pathname: "/posts/[postId]", params: { postId: "p1" } });
  expect(pushPathHref("/messages/r1")).toEqual({ pathname: "/messages/[roomId]", params: { roomId: "r1" } });
  expect(pushPathHref("/notifications")).toBe("/notifications");
  expect(pushPathHref(undefined)).toBe("/notifications");
});

const about = (type: string, subjectType: string, data: Record<string, unknown> = {}) => ({ type, subjectType, subjectId: "s1", data });

test("a notification about a comment opens its post at that comment", () => {
  expect(notificationHref(about("comment.replied", "comment", { postId: "p1" }))).toEqual({ pathname: "/posts/[postId]", params: { postId: "p1", comment: "s1" } });
  expect(notificationHref(about("post.commented", "comment", { postId: "p1", firstReply: true }))).toEqual({ pathname: "/posts/[postId]", params: { postId: "p1", reply: "s1" } });
  expect(notificationHref(about("post.mentioned", "post"))).toEqual({ pathname: "/posts/[postId]", params: { postId: "s1" } });
});

test("a tapped push goes where the same notification goes in the list", () => {
  expect(pushHref({ type: "comment.replied", subjectType: "comment", subjectId: "c1", route: { postId: "p1" }, path: "/posts/p1" })).toEqual({
    pathname: "/posts/[postId]",
    params: { postId: "p1", comment: "c1" },
  });
  expect(pushHref({ type: "space.added", subjectType: "space", subjectId: "sp1", path: "/notifications" })).toEqual({ pathname: "/spaces/[spaceId]", params: { spaceId: "sp1" } });
  expect(pushHref({ type: "assignment.feedback", subjectType: "assignment", subjectId: "a1", route: { lessonId: "l1" }, path: "/notifications" })).toEqual({ pathname: "/lessons/[lessonId]", params: { lessonId: "l1" } });
  // An older server sends the web path alone.
  expect(pushHref({ type: "comment.replied", path: "/posts/p1" })).toEqual({ pathname: "/posts/[postId]", params: { postId: "p1" } });
  expect(pushPathHref("/members/m1")).toEqual({ pathname: "/members/[actorId]", params: { actorId: "m1" } });
});
