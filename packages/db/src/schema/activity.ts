import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createdAt, id } from "./_shared";
import { actors, communities } from "./community";

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    recipientId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    type: text().notNull(),
    actorId: uuid().references(() => actors.id, { onDelete: "set null" }),
    subjectType: text().notNull(),
    subjectId: uuid().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** From the type registry (`@terminus/contract/notification-types`): the preference row and notification-center tab. */
    category: text().notNull().default("activity"),
    /** The space the notification is about, when preferences depend on it (new posts). */
    spaceId: uuid(),
    // Channels chosen from the recipient's preferences when it was created. Off in-app: kept only for email or push.
    inApp: boolean().notNull().default(true),
    email: boolean().notNull().default(false),
    push: boolean().notNull().default(false),
    /** Set by the worker once delivered (or skipped, e.g. already read or no address). */
    emailedAt: timestamp({ withTimezone: true }),
    pushedAt: timestamp({ withTimezone: true }),
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.recipientId, t.createdAt), index().on(t.recipientId, t.category, t.id)],
);

/** Every write by any actor; agent writes are attributable and reversible from here. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    /** Who acted; null for the deployment's operator, who acts from the server (the admin CLI) as nobody in the community. */
    actorId: uuid().references(() => actors.id),
    viaAgentId: uuid().references(() => actors.id),
    /** How the write came in: "mcp" (a tool call), "cli" (the operator's admin CLI on the server); null for the apps and REST/RPC. */
    via: text(),
    action: text().notNull(),
    subjectType: text().notNull(),
    subjectId: uuid().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.createdAt), index().on(t.actorId, t.createdAt), index().on(t.viaAgentId, t.createdAt)],
);

/** Transactional outbox: written in the same transaction as the change, drained by the worker. */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: id(),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
    processedAt: timestamp({ withTimezone: true }),
    /** Failed deliveries are retried with backoff and given up after a few attempts. */
    attempts: integer().notNull().default(0),
    lastError: text(),
    availableAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    failedAt: timestamp({ withTimezone: true }),
    /** How many of the event's handlers already succeeded: a retry starts after them (an email is not sent twice). */
    handlersDone: integer().notNull().default(0),
  },
  // Pending events in id order (the drain's order), so claiming the next one reads only pending rows however many are processed.
  (t) => [index("outbox_events_pending_idx").on(t.id, t.availableAt).where(sql`${t.processedAt} is null and ${t.failedAt} is null`)],
);

/** Liveness of background workers, one row per worker name: when it last finished draining the outbox (see `/ready`). */
export const workerHeartbeats = pgTable("worker_heartbeats", {
  name: text().primaryKey(),
  lastDrainAt: timestamp({ withTimezone: true }).notNull(),
});
