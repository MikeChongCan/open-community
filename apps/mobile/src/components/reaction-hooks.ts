import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";

export type ReactionSummary = { emoji: string; count: number; reactedByMe: boolean };
export type ReactionSubject = "post" | "comment";

export function useReactionSet() {
  return useQuery({ ...orpc.reactions.settings.queryOptions(), staleTime: 5 * 60_000 });
}

export function useToggleReaction(onSuccess?: () => void) {
  const queryClient = useQueryClient();
  return useMutation(orpc.reactions.toggle.mutationOptions({
    onSuccess: () => {
      const invalidation = queryClient.invalidateQueries();
      onSuccess?.();
      return invalidation;
    },
    onError: (error: Error) => notice(error.message),
  }));
}

export function useReactionBreakdown(subjectType: ReactionSubject, subjectId: string) {
  return useQuery(orpc.reactions.breakdown.queryOptions({ input: { subjectType, subjectId } }));
}
