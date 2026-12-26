import type { FetchStatus, QueryClient } from "@tanstack/react-query";

/** A first load that has not answered by now is shown as an error, with a way to try again. */
export const LOAD_TIMEOUT_MS = 10_000;

/** What a screen with nothing to show yet says: it is loading, there is no network, or it is taking too long. */
export type Waiting = "loading" | "offline" | "slow";

export function waiting(fetchStatus: FetchStatus, deadlinePassed: boolean): Waiting {
  // Queries wait (paused) while there is no connection: say so at once.
  if (fetchStatus === "paused") return "offline";
  return deadlinePassed ? "slow" : "loading";
}

/** The server answered that this is not there, or not this person's to see: asking again will not help. */
export function isGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return code === "NOT_FOUND" || code === "FORBIDDEN" || code === "BAD_REQUEST";
}

/**
 * The error that takes a page's place, if any. A refetch that fails (after a rolled-back like, or back without a
 * network) keeps what is on screen; only a refusal replaces it, as the saved copy is no longer theirs to see.
 */
export function pageError<E>(query: { data?: unknown; error: E }): E | null {
  return query.data === undefined || isGone(query.error) ? query.error : null;
}

export function startDeadline(expired: () => void, ms = LOAD_TIMEOUT_MS): () => void {
  const timer = setTimeout(expired, ms);
  return () => clearTimeout(timer);
}

/**
 * Start again every load that has nothing to show. A request that hangs has to be cancelled first: asking TanStack Query
 * to refetch one without data only hands back the same hanging promise.
 */
export async function restartFirstLoads(client: QueryClient): Promise<void> {
  const empty = { predicate: (q: { state: { data: unknown } }) => q.state.data === undefined };
  await client.cancelQueries(empty);
  await client.refetchQueries({ ...empty, type: "active" });
}
