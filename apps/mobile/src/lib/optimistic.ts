import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { createIntents } from "@/lib/intents";
import { patchTree, type Patch } from "@/lib/patches";

const intents = createIntents();

export type Optimistic<T> = {
  key: string;
  from: T;
  to: T;
  /** The cached queries that hold the thing; they change on press and are refreshed once the server agrees. */
  roots: QueryKey[];
  patch: (value: T) => Patch;
  send: (value: T) => Promise<unknown>;
  outcome?: (answer: unknown) => T;
  /** Queries the change also affects but does not patch (the saved list). */
  also?: QueryKey[];
  /** After the rollback; a notice with the server's words unless given. */
  failed?: (error: Error) => void;
};

/** Change what is on screen now, with its haptic; tell the server; put it back with a notice if it says no. */
export async function optimistic<T>(queryClient: QueryClient, { key, from, to, roots, patch, send, outcome, also = [], failed = (error) => notice(error.message) }: Optimistic<T>) {
  haptics.selection();
  const settled = await intents.set({
    key,
    from,
    to,
    send,
    outcome,
    apply: async (value) => {
      // A fetch already on its way would answer with the old value over the new one. A query with no data yet is left
      // to finish: cancelling it would leave it empty.
      await Promise.all(roots.map((queryKey) => queryClient.cancelQueries({ queryKey, predicate: (q) => q.state.data !== undefined })));
      for (const queryKey of roots) queryClient.setQueriesData({ queryKey }, (data: unknown) => patchTree(data, patch(value)));
    },
    failed,
  });
  if (settled) await Promise.all([...roots, ...also].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function useOptimistic() {
  const queryClient = useQueryClient();
  return <T>(change: Optimistic<T>) => void optimistic(queryClient, change);
}
