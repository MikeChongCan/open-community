import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "bun:test";
import { mapRecord, patchRecord, withReaction, withVote } from "./records";

const post = (extra: object = {}) => ({ id: "p1", reactions: [{ emoji: "👍", count: 2, reactedByMe: false }], bookmarked: false, ...extra });

test("every cached copy of a record changes, and nothing else is rewritten", async () => {
  const queryClient = new QueryClient();
  const other = { id: "p2", reactions: [] };
  queryClient.setQueryData(["feed"], { pages: [{ items: [other, post()] }], pageParams: [undefined] });
  queryClient.setQueryData(["post"], post(), { updatedAt: 1000 });
  queryClient.setQueryData(["spaces"], { spaces: [{ id: "s1" }] });
  const spaces = queryClient.getQueryData(["spaces"]);
  patchRecord(queryClient, "p1", (record) => withReaction(record, "👍", true));
  const feed = queryClient.getQueryData<{ pages: { items: ReturnType<typeof post>[] }[] }>(["feed"])!;
  expect(feed.pages[0]!.items[1]!.reactions).toEqual([{ emoji: "👍", count: 3, reactedByMe: true }]);
  expect(feed.pages[0]!.items[0]).toBe(other as never);
  expect(queryClient.getQueryData<ReturnType<typeof post>>(["post"])!.reactions[0]!.count).toBe(3);
  // The patched answer keeps its age, so it is refetched when it was going to be.
  expect(queryClient.getQueryState(["post"])!.dataUpdatedAt).toBe(1000);
  expect(queryClient.getQueryData(["spaces"])).toBe(spaces);
});

test("dates and other objects pass through untouched", () => {
  const data = { at: new Date(), list: [post()] };
  expect(mapRecord(data, "missing", (r) => ({ ...r }))).toBe(data);
});

test("setting a reaction twice changes nothing the second time", () => {
  const once = withReaction(post(), "👍", true);
  expect(withReaction(once, "👍", true)).toBe(once);
  expect(withReaction(once, "👍", false).reactions).toEqual([{ emoji: "👍", count: 2, reactedByMe: false }]);
  expect(withReaction(post({ reactions: [] }), "❤️", true).reactions).toEqual([{ emoji: "❤️", count: 1, reactedByMe: true }]);
  expect(withReaction(withReaction(post({ reactions: [] }), "❤️", true), "❤️", false).reactions).toEqual([]);
});

test("a count the viewer may not see stays unknown, and a total moves with the reaction", () => {
  const hidden = post({ reactions: [], likeCount: null });
  const liked = withReaction(hidden, "👍", true);
  expect(liked.reactions).toEqual([{ emoji: "👍", count: null, reactedByMe: true }]);
  expect(liked.likeCount).toBeNull();
  expect(withReaction(liked, "👍", false).reactions).toEqual([]);
  expect(withReaction(post({ likeCount: 2 }), "👍", true).likeCount).toBe(3);
});

test("a vote moves the counts the viewer may see, and takes them back", () => {
  const poll = { totalVotes: 3, options: [{ id: "a", votes: 1 }, { id: "b", votes: 2 }], myVote: null };
  const voted = withVote(poll, "a");
  expect(voted.totalVotes).toBe(4);
  expect(voted.options.map((o) => o.votes)).toEqual([2, 2]);
  expect(voted.myVote!.optionId).toBe("a");
  expect(withVote(voted, null)).toEqual(poll);
  const secret = { totalVotes: null, options: [{ id: "a", votes: null }], myVote: null };
  expect(withVote(secret, "a").options[0]!.votes).toBeNull();
});
