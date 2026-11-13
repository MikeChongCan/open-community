import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { client, orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { SavedItem, SavedKind } from "@/lib/types";

export const SAVED_TYPES = { all: "全部", post: "帖子", comment: "评论", event: "活动", lesson: "课时" } as const;
export type SavedType = keyof typeof SAVED_TYPES;

export const SAVED_KIND_LABELS: Record<SavedKind, string> = { post: "帖子", comment: "评论", event: "活动", lesson: "课时" };

const DETAIL_KEYS = {
  post: () => [orpc.posts.key(), orpc.feed.key()],
  comment: () => [orpc.comments.key()],
  event: () => [orpc.events.key(), orpc.feed.key()],
  lesson: () => [orpc.courses.key()],
} satisfies Record<SavedKind, () => unknown[]>;

/** One save/unsave mutation for a comment, event or lesson: the icon flips at once and settles when the refetch lands. */
export function useSavedToggle(kind: SavedKind, id: string, bookmarked: boolean) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? client.bookmarks.save({ kind, id }) : client.bookmarks.unsave({ kind, id })),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.bookmarks.key() }),
        ...DETAIL_KEYS[kind]().map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ]),
    onError: (e) => notice(e.message),
  });
  return {
    saved: toggle.isPending ? toggle.variables : bookmarked,
    pending: toggle.isPending,
    toggle: () => {
      if (toggle.isPending) return;
      haptics.selection();
      toggle.mutate(!bookmarked);
    },
  };
}

/** The saved list of one type, newest first, a page at a time. */
export function useSavedList(type: SavedType) {
  return useInfiniteQuery(
    orpc.bookmarks.list.infiniteOptions({
      input: (cursor: string | undefined) => ({ type, limit: 20, cursor }),
      initialPageParam: undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
  );
}

/** Where a saved item opens; a comment opens its post at that comment. */
export function savedHref(item: SavedItem): Href | null {
  switch (item.kind) {
    case "post":
      return { pathname: "/posts/[postId]", params: { postId: item.subjectId } };
    case "comment":
      return item.postId ? { pathname: "/posts/[postId]", params: { postId: item.postId, comment: item.subjectId } } : null;
    case "event":
      return { pathname: "/events/[eventId]", params: { eventId: item.subjectId } };
    case "lesson":
      return { pathname: "/lessons/[lessonId]", params: { lessonId: item.subjectId } };
  }
}
