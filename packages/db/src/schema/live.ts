import { boolean, index, jsonb, pgEnum, pgTable, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { createdAt, id } from "./_shared";
import { actors, communities } from "./community";
import { events } from "./events";

/** A room exists once its event has gone live; before that the event's live state reads as scheduled. */
export const liveRoomState = pgEnum("live_room_state", ["live", "ended"]);
export const liveRole = pgEnum("live_role", ["host", "guest", "viewer"]);
/** How media flows: `mesh` (browsers connect to each other, built in) or a media server a module provides (`livekit`). */
export const liveTransport = pgEnum("live_transport", ["mesh", "livekit"]);

export const liveRooms = pgTable("live_rooms", {
  id: id(),
  eventId: uuid()
    .notNull()
    .unique()
    .references(() => events.postId, { onDelete: "cascade" }),
  communityId: uuid()
    .notNull()
    .references(() => communities.id, { onDelete: "cascade" }),
  hostActorId: uuid()
    .notNull()
    .references(() => actors.id, { onDelete: "cascade" }),
  state: liveRoomState().notNull().default("live"),
  /** Chosen each time the room goes live: the configured media server, else the mesh. */
  transport: liveTransport().notNull().default("mesh"),
  startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

/** One row per join: its id is the peer that signals are addressed to, so a rejoin is a new peer. */
export const liveParticipants = pgTable(
  "live_participants",
  {
    id: id(),
    roomId: uuid()
      .notNull()
      .references(() => liveRooms.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    role: liveRole().notNull(),
    joinedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp({ withTimezone: true }),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Removed by the host: the member cannot rejoin until the host allows it. */
    kicked: boolean().notNull().default(false),
  },
  (t) => [uniqueIndex("live_participants_one_active").on(t.roomId, t.actorId).where(sql`${t.leftAt} is null`), index().on(t.roomId, t.actorId)],
);

/** WebRTC offers, answers and ICE candidates waiting for their recipient; purged after a minute. */
export const liveSignals = pgTable(
  "live_signals",
  {
    id: id(),
    roomId: uuid()
      .notNull()
      .references(() => liveRooms.id, { onDelete: "cascade" }),
    fromParticipantId: uuid()
      .notNull()
      .references(() => liveParticipants.id, { onDelete: "cascade" }),
    toParticipantId: uuid()
      .notNull()
      .references(() => liveParticipants.id, { onDelete: "cascade" }),
    payload: jsonb().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.toParticipantId, t.id), index().on(t.roomId, t.createdAt)],
);
