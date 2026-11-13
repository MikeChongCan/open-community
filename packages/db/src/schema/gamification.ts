import { index, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, communities } from "./community";

/**
 * like_received / like_removed: a member liked (or took back their like on) someone's post or comment, +1 / -1.
 * reset: an admin reset the member's points; `points` cancels what they had, so the ledger always sums to the total.
 */
export const pointEventKind = pgEnum("point_event_kind", ["like_received", "like_removed", "reset"]);

/** The points ledger (event-sourced): every point a member gains or loses, per community. */
export const pointEvents = pgTable(
  "point_events",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    /** Who gains or loses the points. */
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    kind: pointEventKind().notNull(),
    points: integer().notNull(),
    /** Who liked (likes), or the admin who reset. */
    giverId: uuid().references(() => actors.id, { onDelete: "set null" }),
    /** The liked post or comment. */
    subjectType: text(),
    subjectId: uuid(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.communityId, t.createdAt), index().on(t.actorId, t.createdAt), index().on(t.actorId, t.subjectId, t.giverId)],
);

/** Materialized from the ledger: a member's points and level now. Members without a row have 0 points (level 1). */
export const memberPoints = pgTable(
  "member_points",
  {
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    points: integer().notNull().default(0),
    level: integer().notNull().default(1),
    /** Last reset: leaderboard windows count only likes after it. */
    resetAt: timestamp({ withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId] }), index().on(t.communityId, t.points)],
);
