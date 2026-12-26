import { useQuery } from "@tanstack/react-query";
import { client, orpc } from "@/lib/api";
import { useOptimistic } from "@/lib/optimistic";
import { reactionPatch } from "@/lib/patches";

export type ReactionSummary = { emoji: string; count: number; reactedByMe: boolean };
/** Which emoji are mine. A post whose likes are hidden tells no more than this. */
export type MyReaction = Pick<ReactionSummary, "emoji" | "reactedByMe">;
export type ReactionSubject = "post" | "comment";

export function useReactionSet() {
  return useQuery({ ...orpc.reactions.settings.queryOptions(), staleTime: 5 * 60_000 });
}

const reactionRoots = {
  post: () => [orpc.posts.key(), orpc.feed.key(), orpc.events.key()],
  comment: () => [orpc.comments.key()],
  message: () => [orpc.chat.key()],
};

/** React or take a reaction back, on screen at once. `reacted` is what the screen shows now. */
export function useToggleReaction() {
  const optimistic = useOptimistic();
  return ({ subjectType, subjectId, emoji, reacted }: { subjectType: ReactionSubject | "message"; subjectId: string; emoji: string; reacted: boolean }) =>
    optimistic({
      key: `reaction:${subjectId}:${emoji}`,
      from: reacted,
      to: !reacted,
      roots: reactionRoots[subjectType](),
      patch: (on) => reactionPatch(subjectId, emoji, on),
      also: [orpc.reactions.breakdown.key()],
      send: async (on) => {
        const input = { subjectType, subjectId, emoji };
        // The call flips: another device may have flipped it first, so flip again when it lands on the other side.
        if ((await client.reactions.toggle(input)).reacted !== on) await client.reactions.toggle(input);
      },
    });
}

export function useReactionBreakdown(subjectType: ReactionSubject, subjectId: string) {
  return useQuery(orpc.reactions.breakdown.queryOptions({ input: { subjectType, subjectId } }));
}
