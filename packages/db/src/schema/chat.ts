import { sql } from "drizzle-orm";
import { boolean, check, index, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, jsonb, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors, communities, spaces } from "./community";
import type { RichText } from "./content";

/** space: the room of a chat space (one per space); dm: two people; group: a group DM (up to 10). */
export const chatRoomKind = pgEnum("chat_room_kind", ["space", "dm", "group"]);
export const chatParticipantRole = pgEnum("chat_participant_role", ["admin", "member"]);

export const chatRooms = pgTable(
  "chat_rooms",
  {
    id: id(),
    communityId: uuid().notNull().references(() => communities.id, { onDelete: "cascade" }),
    kind: chatRoomKind().notNull(),
    /** The chat space this room belongs to (kind `space`); who may read and write follows the space. */
    spaceId: uuid().references(() => spaces.id, { onDelete: "cascade" }),
    /** 1:1 DMs: the two actor ids, sorted and joined, so a pair has exactly one conversation. */
    dmKey: text(),
    /** Optional name of a group DM. */
    title: text(),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    lastMessageAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex().on(t.spaceId),
    uniqueIndex().on(t.communityId, t.dmKey),
    check("chat_rooms_space_kind", sql`(${t.kind} = 'space') = (${t.spaceId} is not null)`),
  ],
);

/** Who is in a DM or group DM. Chat spaces have no rows here: their members are the space's. */
export const chatParticipants = pgTable(
  "chat_participants",
  {
    roomId: uuid().notNull().references(() => chatRooms.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    /** Group DMs: the creator is admin (renames, adds and removes people). */
    role: chatParticipantRole().notNull().default("member"),
    /** Kept at the top of this person's inbox until they read it (the automatic welcome DM). */
    pinnedUntilRead: boolean().notNull().default(false),
    /** Suppresses ordinary message notifications and the inbox badge for this participant. */
    mutedAt: timestamp({ withTimezone: true }),
    joinedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.actorId] }), index().on(t.actorId)],
);

/**
 * Where each person has read up to, in any room (chat spaces included). Message ids are time-ordered,
 * so everything after `lastReadMessageId` that someone else wrote is unread. Marking a message unread
 * moves the marker back to just before it.
 */
export const chatReadStates = pgTable(
  "chat_read_states",
  {
    roomId: uuid().notNull().references(() => chatRooms.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    lastReadMessageId: uuid(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.actorId] })],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: id(),
    roomId: uuid().notNull().references(() => chatRooms.id, { onDelete: "cascade" }),
    /** Thread replies point at the top-level message they answer (one level). */
    parentId: uuid().references((): AnyPgColumn => chatMessages.id, { onDelete: "cascade" }),
    authorId: uuid().notNull().references(() => actors.id),
    viaAgentId: uuid().references(() => actors.id),
    body: jsonb().$type<RichText>().notNull(),
    bodyText: text().notNull().default(""),
    editedAt: timestamp({ withTimezone: true }),
    /** Deleted messages keep their place (and thread) as "message deleted"; the body is cleared. */
    deletedAt: timestamp({ withTimezone: true }),
    pinnedAt: timestamp({ withTimezone: true }),
    pinnedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    /** As in `posts.clientKey`. */
    clientKey: uuid(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.roomId, t.id),
    index().on(t.parentId, t.id),
    uniqueIndex("chat_messages_author_client_key").on(t.authorId, t.clientKey).where(sql`${t.clientKey} is not null`),
  ],
);

/**
 * The threads someone follows, and how far they have read each. Writing in a thread, starting it (once it has a
 * reply) or being @mentioned in it follows it; unfollowing keeps the row with `following` off, so later replies by
 * others do not bring it back (replying again does). The cross-room thread inbox lists rows with `following` on;
 * replies after `lastReadMessageId` written by someone else are unread. Message ids are time-ordered.
 */
export const chatThreadFollows = pgTable(
  "chat_thread_follows",
  {
    rootId: uuid().notNull().references(() => chatMessages.id, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    following: boolean().notNull().default(true),
    lastReadMessageId: uuid(),
    createdAt: createdAt(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.rootId, t.actorId] }), index().on(t.actorId, t.following)],
);
