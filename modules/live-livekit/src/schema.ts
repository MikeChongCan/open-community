import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { schema as core } from "@terminus/db";

// Module tables are prefixed with the module id and only reference core rows by foreign key.

/** A core live room's LiveKit room (`terminus-<room id>`): opened when it goes live, closed when it ends. */
export const liveLivekitRooms = pgTable("live_livekit_rooms", {
  roomId: uuid()
    .primaryKey()
    .references(() => core.liveRooms.id, { onDelete: "cascade" }),
  communityId: uuid()
    .notNull()
    .references(() => core.communities.id, { onDelete: "cascade" }),
  name: text().notNull().unique(),
  /** LiveKit's id of the room's current instance (each go-live is a new one): webhooks about an older one are stale. */
  sid: text(),
  openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp({ withTimezone: true }),
  /** The last webhook LiveKit sent about it. */
  lastEventAt: timestamp({ withTimezone: true }),
});

/** Webhook deliveries already handled, by LiveKit's event id: a redelivery is acknowledged and skipped. Kept a week. */
export const liveLivekitWebhookEvents = pgTable(
  "live_livekit_webhook_events",
  {
    id: text().primaryKey(),
    event: text().notNull(),
    roomName: text(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.receivedAt)],
);
