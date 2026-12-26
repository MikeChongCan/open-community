import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

/**
 * A press that shows at once, while the server catches up: likes, votes, save, follow.
 *
 * Each `key` has one writer. Presses made while it is writing only change what is wanted, and it then writes the last
 * one, so a double click never races itself. A write that fails puts back what the server last held, and says why.
 */
export type Press<V, R = unknown> = {
  /** What is being pressed, e.g. `like:post:<id>:👍`. */
  key: string;
  /** What the screen shows before this press: the server's value when nothing is on its way. */
  shown: V;
  /** Writes a value into every cached copy. Setting what is already there changes nothing. */
  show: (value: V) => void;
  /** Makes the server hold `value`. */
  write: (value: V) => Promise<R>;
  /** After the last write went through, with what `write` returned (none when the presses cancelled each other out). */
  settled?: (value: V, result: R | undefined) => unknown;
  failed: (error: Error) => void;
};

type Writer = { wanted: unknown; done: Promise<void> };
const writers = new WeakMap<QueryClient, Map<string, Writer>>();

export function press<V, R>(queryClient: QueryClient, { key, shown, show, write, settled, failed }: Press<V, R>, wanted: V): Promise<void> {
  const mine = writers.get(queryClient) ?? new Map<string, Writer>();
  writers.set(queryClient, mine);
  show(wanted);
  const running = mine.get(key);
  if (running) {
    running.wanted = wanted;
    return running.done;
  }
  const writer: Writer = { wanted, done: Promise.resolve() };
  mine.set(key, writer);
  writer.done = (async () => {
    let held = shown;
    let result: R | undefined;
    try {
      while (!Object.is(writer.wanted, held)) {
        const next = writer.wanted as V;
        // Through the mutation cache, so the app's own handling of an expired session applies.
        result = await queryClient.getMutationCache().build(queryClient, { mutationFn: write }).execute(next);
        held = next;
      }
    } catch (error) {
      mine.delete(key);
      show(held);
      failed(error as Error);
      return;
    }
    mine.delete(key);
    // A refetch that began before the write may have put the old value back.
    show(held);
    await settled?.(held, result);
  })();
  return writer.done;
}

/** `press` bound to the app's query client. */
export function usePress() {
  const queryClient = useQueryClient();
  return useCallback(<V, R>(options: Press<V, R>, wanted: V) => press(queryClient, options, wanted), [queryClient]);
}
