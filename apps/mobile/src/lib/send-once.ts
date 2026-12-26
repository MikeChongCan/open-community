import type { QueryClient } from "@tanstack/react-query";

/** No answer, or a broken one: it may have arrived. A refusal, or no connection to send on, is an answer. */
const unclear = (error: Error) => {
  const { status, code } = error as { status?: number; code?: string };
  return code !== "OFFLINE" && (status === undefined || status >= 500);
};
/** Past this the person is told, and decides. */
const GIVE_UP_MS = 10_000;

/**
 * Send something that carries its `clientKey`, so asking again cannot send it twice: when no answer comes back it asks
 * again, and "not sent" is not said of what did arrive. It outlives the screen that made it, and the app's mutation
 * cache still sees its errors (an expired session goes back to sign in).
 */
export function sendOnce<T>(queryClient: QueryClient, call: () => Promise<T>, wait = (tries: number) => 1000 * 2 ** tries): Promise<T> {
  const started = Date.now();
  return queryClient
    .getMutationCache()
    .build<T, Error, void, unknown>(queryClient, { mutationFn: call, retry: (tries, error) => tries < 2 && unclear(error) && Date.now() - started < GIVE_UP_MS, retryDelay: wait })
    .execute();
}
