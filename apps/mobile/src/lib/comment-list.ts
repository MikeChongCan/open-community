import type { Comment } from "./types";

type Page = { items: Comment[]; sort?: "oldest" | "latest" };
/** The cached comments of a post: all in one, or page by page. */
export type CommentList = Page | { pages: Page[]; pageParams: unknown[] };

/** A comment just sent, where the list will have it: replies and the oldest-first order at the end, else at the top. */
export function withComment(list: CommentList, comment: Comment): CommentList {
  const pages = "pages" in list ? list.pages : [list];
  if (!pages.length || pages.some((page) => page.items.some((c) => c.id === comment.id))) return list;
  const first = pages[0]!.sort === "latest" && !comment.parentId;
  const at = first ? 0 : pages.length - 1;
  const next = pages.map((page, i) => (i !== at ? page : { ...page, items: first ? [comment, ...page.items] : [...page.items, comment] }));
  return "pages" in list ? { ...list, pages: next } : next[0]!;
}
