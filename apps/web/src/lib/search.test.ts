import { expect, test } from "bun:test";
import { needsRelated, resultGroups, type SearchType } from "@/lib/search";

const group = (type: SearchType, ...ids: string[]) => ({ type, items: ids.map((id) => ({ id })) as never[] });
const shape = (groups: ReturnType<typeof group>[]) => groups.map((g) => [g.type, g.items.map((i: { id: string }) => i.id)]);

test("All shows every type that has results, people first, and nothing empty", () => {
  const words = [group("posts", "p1"), group("comments"), group("messages", "m1"), group("members", "a1"), group("spaces", "s1")];
  expect(shape(resultGroups(words))).toEqual([["members", ["a1"]], ["posts", ["p1"]], ["spaces", ["s1"]], ["messages", ["m1"]]]);
});

test("a type the words missed is filled by meaning; word matches stay as they are", () => {
  const words = [group("posts", "p1"), group("comments"), group("lessons")];
  const related = [group("posts", "p1", "p9"), group("comments", "c9"), group("lessons")];
  expect(shape(resultGroups(words, related))).toEqual([["posts", ["p1"]], ["comments", ["c9"]]]);
});

test("asking by meaning is only worth it when a type that supports it came back empty", () => {
  expect(needsRelated([group("posts", "p1"), group("events")])).toBe(false);
  expect(needsRelated([group("posts", "p1"), group("lessons")])).toBe(true);
});
