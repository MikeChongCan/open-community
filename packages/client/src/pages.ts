import type { InfiniteData } from "@tanstack/react-query";

type Page = { items: object[]; nextCursor: string | null };
/** Rows carry their own `id`, or (member directory) the `id` of their `actor`. */
const keyOf = (item: object) => (item as { id?: string }).id ?? (item as { actor?: { id: string } }).actor?.id;

/**
 * Options for `orpc.x.infiniteOptions({ input: (cursor) => ({ ..., cursor }), ...pageOptions, select: flatPages })`.
 * `flatPages` returns the last page with every loaded page's items joined (an item that moved between two fetches
 * shows once), so a list reads the same whether it is one page or ten. `fetchNextPage`/`hasNextPage` page it.
 * It is passed as `select` directly, not spread, so TypeScript can infer the page type from the procedure.
 */
export const pageOptions = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: Page) => page.nextCursor ?? undefined,
};

export const flatPages = <T extends Page>(data: InfiniteData<T, string | undefined>): T => {
  const seen = new Set<string>();
  const items = data.pages.flatMap((page) => page.items).filter((item) => {
    const key = keyOf(item);
    return key === undefined || (!seen.has(key) && !!seen.add(key));
  });
  return { ...data.pages[data.pages.length - 1]!, items };
};

type SearchPage = { groups: { items: object[]; nextCursor: string | null }[] };

/**
 * `search.query` for one type returns that type's page as `groups[0]`; this pages it like the other lists:
 * `orpc.search.query.infiniteOptions({ input: (cursor) => ({ q, type, cursor }), ...searchPageOptions, select: flatSearchPages })`.
 */
export const searchPageOptions = {
  initialPageParam: undefined as string | undefined,
  getNextPageParam: (page: SearchPage) => page.groups[0]?.nextCursor ?? undefined,
};

export const flatSearchPages = <T extends SearchPage>(data: InfiniteData<T, string | undefined>) => {
  const pages = data.pages.map((page) => page.groups[0] ?? { items: [], nextCursor: null });
  const flat = flatPages({ ...data, pages });
  return { ...flat, items: flat.items as T["groups"][number]["items"] };
};
