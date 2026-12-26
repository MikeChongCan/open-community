import { useInfiniteQuery } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { client, orpc } from "@/lib/api";
import { useOptimistic } from "@/lib/optimistic";
import { flagPatch, savedRowPatch } from "@/lib/patches";
import type { SavedItem, SavedKind } from "@/lib/types";
import { t } from "@lingui/core/macro";

/** The saved-list filters; labels are read at render, in the app's language. */
export const SAVED_TYPES = {
  get all() {
    return t({ message: "All", context: "saved filter" });
  },
  get post() {
    return t`Posts`;
  },
  get comment() {
    return t`Comments`;
  },
  get event() {
    return t`Events`;
  },
  get lesson() {
    return t`Lessons`;
  },
  get message() {
    return t`Messages`;
  },
} as const;
export type SavedType = keyof typeof SAVED_TYPES;

export const SAVED_KIND_LABELS: Record<SavedKind, string> = {
  get post() {
    return t({ message: "Post", context: "noun" });
  },
  get comment() {
    return t({ message: "Comment", context: "noun" });
  },
  get event() {
    return t`Event`;
  },
  get lesson() {
    return t`Lesson`;
  },
  get message() {
    return t`Message`;
  },
};

const DETAIL_KEYS = {
  post: () => [orpc.posts.key(), orpc.feed.key()],
  comment: () => [orpc.comments.key()],
  event: () => [orpc.events.key(), orpc.feed.key()],
  lesson: () => [orpc.courses.key()],
  message: () => [orpc.chat.key()],
} satisfies Record<SavedKind, () => unknown[]>;

/** Save or unsave a post, comment, event, lesson or chat message: the icon flips on press. */
export function useSavedToggle(kind: SavedKind, id: string, bookmarked: boolean) {
  const optimistic = useOptimistic();
  return {
    saved: bookmarked,
    toggle: () =>
      optimistic({
        key: `saved:${kind}:${id}`,
        from: bookmarked,
        to: !bookmarked,
        roots: [...DETAIL_KEYS[kind](), orpc.bookmarks.key()],
        patch: (saved) => {
          const flag = flagPatch(id, "bookmarked", saved);
          const row = savedRowPatch(kind, id, saved);
          return (o) => row(flag(o));
        },
        send: (saved) => (saved ? client.bookmarks.save({ kind, id }) : client.bookmarks.unsave({ kind, id })),
      }),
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

/** Where a saved item opens; a comment opens its post at that comment, a message its conversation (or thread). */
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
    case "message":
      // Thread messages open their thread; others open the conversation.
      if (!item.roomId) return null;
      return { pathname: "/messages/[roomId]", params: item.threadId ? { roomId: item.roomId, thread: item.threadId } : { roomId: item.roomId } };
  }
}
