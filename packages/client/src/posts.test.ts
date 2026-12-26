import { expect, test } from "bun:test";
import { visibleMeta } from "./posts";

const author = { id: "a", kind: "human" as const, handle: "ana", displayName: "Ana", avatarUrl: null, headline: null };
const publishedAt = new Date("2026-12-01T10:00:00Z");
const post = { author, authorHidden: false, status: "published" as const, publishedAt, likeCount: 0, likesHidden: false, commentCount: 0, commentsHidden: false, canModerate: false };

test("a post with nothing hidden shows its author, time and counts, zero included", () => {
  expect(visibleMeta(post)).toEqual({ author, date: publishedAt, likes: 0, comments: 0, membersSee: { author: true, likes: true } });
});

test("what the server withholds is left out, not shown as zero", () => {
  const hidden = visibleMeta({ ...post, author: null, authorHidden: true, likeCount: null, likesHidden: true, commentsHidden: true });
  expect(hidden).toEqual({ author: null, date: null, likes: null, comments: null, membersSee: { author: false, likes: false } });
});

test("a moderator sees everything, told that members do not", () => {
  const meta = visibleMeta({ ...post, authorHidden: true, likeCount: 3, likesHidden: true, commentCount: 2, commentsHidden: true, canModerate: true });
  expect(meta).toEqual({ author, date: publishedAt, likes: 3, comments: 2, membersSee: { author: false, likes: false } });
});

test("a scheduled post has no date of its own here: the card says the planned time once, in full", () => {
  expect(visibleMeta({ ...post, status: "scheduled" }).date).toBeNull();
});
