import { and, asc, desc, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";

/**
 * Domain events written to the outbox by core services, in the same transaction as the change.
 * This is the public, stable way for modules to react to what happens in a community;
 * modules must not reach into core internals to observe changes.
 */
export type DomainEvent = {
  id: string;
  type: string;
  communityId: string;
  actorId: string;
  subjectType: string;
  subjectId: string;
  payload: Record<string, unknown>;
  createdAt: Date;
};

export type EventHandler = (event: DomainEvent, deps: { db: Db }) => Promise<void> | void;

/** Event type → handlers. `*` receives every event. */
export type EventHandlers = Record<string, EventHandler[]>;

export const MAX_DELIVERY_ATTEMPTS = 5;

/** Several handler sets as one: handlers for the same event type run in the order given. */
export function mergeEventHandlers(...sets: EventHandlers[]): EventHandlers {
  const out: EventHandlers = {};
  for (const set of sets) for (const [type, list] of Object.entries(set)) (out[type] ??= []).push(...list);
  return out;
}

/**
 * Deliver pending outbox events to handlers, oldest first. Each event is locked while it is
 * processed so several workers can drain concurrently. When a handler throws, the event is
 * retried later with exponential backoff, and marked failed after MAX_DELIVERY_ATTEMPTS so one
 * bad event never blocks the queue. A retry skips the handlers that already succeeded, so one failing handler does
 * not repeat another's email. Handlers must still be idempotent (delivery is at-least-once). A delivered event keeps no
 * email address: consumers get it at delivery time only.
 * `onGiveUp` hears about events that just failed for good (for error reporting).
 */
export async function drainOutbox(
  db: Db,
  handlers: EventHandlers,
  batchSize = 100,
  onGiveUp?: (error: unknown, event: DomainEvent) => void,
) {
  const { outboxEvents } = schema;
  let delivered = 0;
  for (let i = 0; i < batchSize; i++) {
    const done = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(outboxEvents)
        .where(and(isNull(outboxEvents.processedAt), isNull(outboxEvents.failedAt), lte(outboxEvents.availableAt, sql`now()`)))
        .orderBy(asc(outboxEvents.id))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!row) return false;
      const { subjectType, subjectId, actorId, communityId, ...payload } = row.payload as Record<string, string>;
      const event: DomainEvent = {
        id: row.id,
        type: row.type,
        communityId: communityId!,
        actorId: actorId!,
        subjectType: subjectType!,
        subjectId: subjectId!,
        payload,
        createdAt: row.createdAt,
      };
      const list = [...(handlers[row.type] ?? []), ...(handlers["*"] ?? [])];
      let done = row.handlersDone;
      try {
        for (; done < list.length; done++) await list[done]!(event, { db });
        await tx.update(outboxEvents).set({ processedAt: sql`now()`, payload: sql`${outboxEvents.payload} - 'email'` }).where(eq(outboxEvents.id, row.id));
      } catch (error) {
        const attempts = row.attempts + 1;
        await tx
          .update(outboxEvents)
          .set({
            handlersDone: done,
            attempts,
            lastError: String(error instanceof Error ? (error.stack ?? error.message) : error).slice(0, 2000),
            availableAt: sql`now() + make_interval(secs => ${2 ** attempts})`,
            failedAt: attempts >= MAX_DELIVERY_ATTEMPTS ? sql`now()` : null,
          })
          .where(eq(outboxEvents.id, row.id));
        if (attempts >= MAX_DELIVERY_ATTEMPTS) onGiveUp?.(error, event);
      }
      return true;
    });
    if (!done) break;
    delivered++;
  }
  return delivered;
}

/**
 * Deliver until no event is due, however many are queued (tests and one-off runs; the worker drains in batches).
 * An event whose handler throws waits for its retry time, so it ends the loop instead of repeating.
 */
export async function drainOutboxUntilEmpty(db: Db, handlers: EventHandlers, onGiveUp?: (error: unknown, event: DomainEvent) => void) {
  let delivered = 0;
  for (let n = 1; n > 0; delivered += n) n = await drainOutbox(db, handlers, 1000, onGiveUp);
  return delivered;
}

/** Delivered events are kept a week (to look into what happened), events that failed for good a month. */
export async function pruneOutbox(db: Db) {
  const { outboxEvents } = schema;
  await db.delete(outboxEvents).where(or(lt(outboxEvents.processedAt, sql`now() - interval '7 days'`), lt(outboxEvents.failedAt, sql`now() - interval '30 days'`)));
}

/** Records that a worker just finished draining the outbox. */
export async function recordWorkerHeartbeat(db: Db, name: string) {
  const { workerHeartbeats } = schema;
  await db
    .insert(workerHeartbeats)
    .values({ name, lastDrainAt: sql`now()` })
    .onConflictDoUpdate({ target: workerHeartbeats.name, set: { lastDrainAt: sql`now()` } });
}

/** Every worker's last drain, newest first, with its age in seconds (database clock). */
export async function workerHeartbeats(db: Db) {
  const { workerHeartbeats } = schema;
  return db
    .select({
      name: workerHeartbeats.name,
      lastDrainAt: workerHeartbeats.lastDrainAt,
      ageSeconds: sql<number>`extract(epoch from now() - ${workerHeartbeats.lastDrainAt})::int`,
    })
    .from(workerHeartbeats)
    .orderBy(desc(workerHeartbeats.lastDrainAt));
}

/**
 * Runs a scheduled task unless another worker (or API process) is running it right now, under a Postgres advisory
 * lock held by a transaction for the task's duration (the task itself uses its own connections). Returns undefined
 * when the task was skipped. Tasks stay idempotent on their own; the lock keeps two workers from doing the same
 * work at the same moment (two digests racing, the same post embedded twice).
 */
export async function withJobLock<T>(db: Db, name: string, run: () => Promise<T>): Promise<T | undefined> {
  return db.transaction(async (tx) => {
    const [row] = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${`terminus.job.${name}`})) as locked`);
    return row?.locked ? run() : undefined;
  });
}
