import { useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/lib/api";

/** Refresh what a written, changed or removed post shows up in, and nothing else. */
export function useRefreshPosts() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [orpc.posts.key(), orpc.feed.key(), orpc.events.key(), orpc.spaces.key(), orpc.search.key(), orpc.bookmarks.key(), orpc.members.key(), orpc.gamification.key()].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
}
