import { expect, test } from "bun:test";
import { lastCommentAt } from "./posts";

const now = Date.parse("2026-12-24T02:30:00Z");
const ago = (hours: number) => new Date(now - hours * 3_600_000);
const post = (over: Partial<Parameters<typeof lastCommentAt>[0]> = {}): Parameters<typeof lastCommentAt>[0] => ({
  author: { id: "a" } as Parameters<typeof lastCommentAt>[0]["author"],
  authorHidden: false,
  publishedAt: ago(30),
  lastActivityAt: ago(1),
  likeCount: 0,
  likesHidden: false,
  commentCount: 2,
  commentsHidden: false,
  canModerate: false,
  ...over,
});

test("the last comment shows only while it is this week's news", () => {
  expect(lastCommentAt(post(), now)).toEqual(ago(1));
  expect(lastCommentAt(post({ commentCount: 0 }), now)).toBeNull();
  expect(lastCommentAt(post({ lastActivityAt: ago(30) }), now)).toBeNull();
  expect(lastCommentAt(post({ publishedAt: ago(400), lastActivityAt: ago(200) }), now)).toBeNull();
});

test("a viewer who may not see the time or the comments gets no time of a comment", () => {
  expect(lastCommentAt(post({ author: null, authorHidden: true }), now)).toBeNull();
  expect(lastCommentAt(post({ commentsHidden: true }), now)).toBeNull();
  expect(lastCommentAt(post({ commentsHidden: true, canModerate: true }), now)).toEqual(ago(1));
});
