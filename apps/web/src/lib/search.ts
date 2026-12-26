import type { Client } from "@terminus/client";

type Group = Awaited<ReturnType<Client["search"]["query"]>>["groups"][number];
type ResultGroup = Pick<Group, "type" | "items">;
export type SearchType = Group["type"];

/** The order results are read in: who, then what they said, then where it was said. The quick search uses it too. */
export const SEARCH_ORDER: readonly SearchType[] = ["members", "posts", "comments", "events", "lessons", "spaces", "messages"];

/** The types the server can also match by meaning. */
export const hasRelated = (type: SearchType) => type === "posts" || type === "comments" || type === "lessons";

/** The words found nothing for a type that can be matched by meaning, so it is worth asking once more. */
export const needsRelated = (groups: ResultGroup[]) => groups.some((g) => hasRelated(g.type) && g.items.length === 0);

/**
 * The groups to show, in reading order and without the empty ones. A type the words found nothing for takes its matches
 * from `related` (the same search asked by meaning); word matches are never replaced.
 */
export function resultGroups<G extends ResultGroup>(words: G[], related: G[] = []): G[] {
  const of = (groups: G[], type: SearchType) => groups.find((g) => g.type === type && g.items.length > 0);
  return SEARCH_ORDER.flatMap((type) => {
    const group = of(words, type) ?? of(related, type);
    return group ? [group] : [];
  });
}
