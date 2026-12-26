import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { orpc } from "@/lib/api";

/* What to fetch again after a change that the screen cannot work out by itself. Nothing else is touched. */

const refetch = (queryClient: QueryClient, keys: QueryKey[]) => Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

/** A post was written, edited, moved, published or deleted. */
export const postsChanged = (queryClient: QueryClient) =>
  refetch(queryClient, [orpc.posts.key(), orpc.feed.key(), orpc.topics.key(), orpc.spaces.key(), orpc.events.key(), orpc.bookmarks.key(), orpc.search.key(), orpc.onboarding.key()]);

/** A comment was written, edited or deleted, or an answer accepted: the thread, and the post's counts wherever it shows. */
export const commentsChanged = (queryClient: QueryClient) =>
  refetch(queryClient, [orpc.comments.key(), orpc.posts.key(), orpc.feed.key(), orpc.bookmarks.key(), orpc.onboarding.key()]);

/** The viewer joined, left or asked to join a space. */
export const membershipChanged = (queryClient: QueryClient) =>
  refetch(queryClient, [orpc.spaces.key(), orpc.posts.key(), orpc.feed.key(), orpc.chat.key(), orpc.events.key(), orpc.me.communities.key()]);
