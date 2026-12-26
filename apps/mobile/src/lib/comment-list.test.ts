import { expect, test } from "bun:test";
import { withComment } from "./comment-list";
import type { Comment } from "./types";

const c = (id: string, parentId: string | null = null) => ({ id, parentId }) as Comment;
const ids = (list: ReturnType<typeof withComment>) => ("pages" in list ? list.pages : [list]).map((p) => p.items.map((i) => i.id).join(""));

test("a comment just sent shows where the list will have it, once", () => {
  const pages = (sort: "oldest" | "latest") => ({ pages: [{ sort, items: [c("a")] }, { sort, items: [c("b")] }], pageParams: [undefined, "x"] });
  expect(ids(withComment(pages("oldest"), c("n")))).toEqual(["a", "bn"]);
  expect(ids(withComment(pages("latest"), c("n")))).toEqual(["na", "b"]);
  expect(ids(withComment(pages("latest"), c("n", "a")))).toEqual(["a", "bn"]);
  expect(ids(withComment({ items: [c("a")] }, c("n")))).toEqual(["an"]);
  const had = pages("oldest");
  expect(withComment(had, c("b"))).toBe(had);
});
