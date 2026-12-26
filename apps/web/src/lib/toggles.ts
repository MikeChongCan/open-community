import { t } from "@lingui/core/macro";
import { useQueryClient } from "@tanstack/react-query";
import { toast, undoToast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { usePress } from "@/lib/optimistic";
import { patchRecord, staleRecord, withReaction, withVote } from "@/lib/records";

/* The presses a member makes all day, each shown at once and undone if the server refuses (see optimistic.ts). */

const failed = (error: Error) => toast({ message: error.message, tone: "error" });

/** Adds or takes back the viewer's reaction on a post or comment. */
export function useReact(subjectType: "post" | "comment", subjectId: string) {
  const queryClient = useQueryClient();
  const press = usePress();
  return (emoji: string, on: boolean) => {
    const toggle = () => client.reactions.toggle({ subjectType, subjectId, emoji });
    return press(
      {
        key: `reaction:${subjectId}:${emoji}`,
        shown: !on,
        show: (value) => patchRecord(queryClient, subjectId, (record) => withReaction(record, emoji, value)),
        // The API toggles. If it says it now holds the other value (changed on another device), toggle once more.
        write: async (value: boolean) => {
          if ((await toggle()).reacted !== value) await toggle();
        },
        settled: () => {
          void staleRecord(queryClient, subjectId);
          if (subjectType === "post") void queryClient.invalidateQueries({ queryKey: orpc.posts.get.key({ input: { postId: subjectId } }) });
          void queryClient.invalidateQueries({ queryKey: orpc.reactions.breakdown.key() });
        },
        failed,
      },
      on,
    );
  };
}

export type SavedKind = "post" | "comment" | "event" | "lesson" | "message";

/** Saves or unsaves, with a line that says so and, after saving, Undo. */
export function useSetSaved(kind: SavedKind, id: string) {
  const queryClient = useQueryClient();
  const press = usePress();
  const set = (on: boolean): Promise<void> =>
    press(
      {
        key: `saved:${id}`,
        shown: !on,
        show: (value) => patchRecord(queryClient, id, (record) => ("bookmarked" in record ? { ...record, bookmarked: value } : record)),
        write: (value: boolean) => (value ? client.bookmarks.save({ kind, id }) : client.bookmarks.unsave({ kind, id })),
        settled: (value, written) => {
          void staleRecord(queryClient, id);
          void queryClient.invalidateQueries({ queryKey: orpc.bookmarks.key() });
          if (!written) return;
          if (value) undoToast(t({ message: "Saved", context: "toast" }), () => set(false));
          else toast({ message: t`Removed from saved` });
        },
        failed,
      },
      on,
    );
  return set;
}

/** Follows a post (news of every new comment) or stops. */
export function useFollowPost(postId: string) {
  const queryClient = useQueryClient();
  const press = usePress();
  return (on: boolean) =>
    press(
      {
        key: `follow:${postId}`,
        shown: !on,
        show: (value) => patchRecord(queryClient, postId, (record) => ("following" in record ? { ...record, following: value } : record)),
        write: (value: boolean) => (value ? client.posts.follow({ postId }) : client.posts.unfollow({ postId })),
        settled: () => staleRecord(queryClient, postId),
        failed,
      },
      on,
    );
}

/** Votes for an option of a post's poll, or (null) takes the vote back. */
export function useVote(postId: string) {
  const queryClient = useQueryClient();
  const press = usePress();
  return (shown: string | null, optionId: string | null) =>
    press(
      {
        key: `vote:${postId}`,
        shown,
        show: (value) => patchRecord(queryClient, postId, (record) => (record.poll ? { ...record, poll: withVote(record.poll as Parameters<typeof withVote>[0], value) } : record)),
        write: (value: string | null) => (value ? client.polls.vote({ postId, optionId: value }) : client.polls.undoVote({ postId })),
        // The server's poll carries how long the vote can still be taken back.
        settled: (_value, poll) => {
          if (poll) patchRecord(queryClient, postId, (record) => (record.poll ? { ...record, poll } : record));
          void staleRecord(queryClient, postId);
        },
        failed,
      },
      optionId,
    );
}
