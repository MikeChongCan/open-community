import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, spaces } from "./community";
import { posts } from "./content";

export const eventLocationType = pgEnum("event_location_type", ["in_person", "online", "tbd"]);
export const eventRsvpStatus = pgEnum("event_rsvp_status", ["going", "not_going", "waitlist"]);
/** `space`: a member of a space in `auto` or `invited` mode (withdrawn when they leave); `manual`: invited by a host. */
export const eventInviteSource = pgEnum("event_invite_source", ["space", "manual"]);
/** Who a reminder goes to: people going, people who said no, or everyone invited (and everyone going). */
export const eventReminderAudience = pgEnum("event_reminder_audience", ["going", "not_going", "invited"]);
export const eventReminderAnchor = pgEnum("event_reminder_anchor", ["start", "end"]);

/** RRULE-style repetition: every `interval` days / weeks (on `byWeekday`, 0 = Monday) / months / years, until a local date or `count` times. */
export type RecurrenceRule = {
  freq: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  byWeekday?: number[];
  /** Last day (YYYY-MM-DD, in the event's time zone) an occurrence may start on. */
  until?: string;
  count?: number;
};

/** Who may RSVP besides hosts, invitees and staff: members of one of the access groups, or at least this level. */
export type RsvpRestriction = { accessGroupIds: string[]; minLevel: number | null };

/**
 * A recurring event. Every occurrence is materialized as its own event (and post), so each has its own RSVPs,
 * attendees, comments and reminders; the series keeps the rule, for "edit this and following".
 */
export const eventSeries = pgTable("event_series", {
  id: id(),
  spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
  rule: jsonb().$type<RecurrenceRule>().notNull(),
  timezone: text().notNull(),
  createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/**
 * An event is a post in an event space (title, description, cover, comments, topics) plus this row; its id is the
 * post's id. Drafts, scheduling and review follow the post: invitations go out only once the post is published.
 */
export const events = pgTable(
  "events",
  {
    postId: uuid()
      .primaryKey()
      .references(() => posts.id, { onDelete: "cascade" }),
    spaceId: uuid().notNull().references(() => spaces.id, { onDelete: "cascade" }),
    seriesId: uuid().references(() => eventSeries.id, { onDelete: "set null" }),
    /** Position in its series (0 = first occurrence). */
    occurrence: integer(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    /** IANA time zone the host planned in; members see times in their own. */
    timezone: text().notNull(),
    locationType: eventLocationType().notNull().default("tbd"),
    /** In person: the address. */
    address: text(),
    /** Online: an external link (Zoom, 腾讯会议…), shown to people going, hosts and staff. Live rooms are separate (live_rooms). */
    url: text(),
    /** The recording, once the event is over: the event card's "加入" becomes "看回放". */
    recordingUrl: text(),
    /** Null: unlimited. Going members and public guests count; the rest go on the waitlist. */
    capacity: integer(),
    rsvpRestriction: jsonb().$type<RsvpRestriction>(),
    /** Free events only: visitors RSVP with a name and an email on the public page. */
    publicRsvp: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.spaceId, t.startsAt), index().on(t.startsAt), index().on(t.seriesId, t.startsAt), check("events_ends_after_start", sql`${t.endsAt} >= ${t.startsAt}`)],
);

export const eventHosts = pgTable(
  "event_hosts",
  {
    eventId: uuid().notNull().references(() => events.postId, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.actorId] }), index().on(t.actorId)],
);

/** Invitations; `notifiedAt` is set when the invitation went out (only ever after the event is published). */
export const eventInvitations = pgTable(
  "event_invitations",
  {
    eventId: uuid().notNull().references(() => events.postId, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    source: eventInviteSource().notNull(),
    invitedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    notifiedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.actorId] }), index().on(t.actorId)],
);

export const eventRsvps = pgTable(
  "event_rsvps",
  {
    eventId: uuid().notNull().references(() => events.postId, { onDelete: "cascade" }),
    actorId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    status: eventRsvpStatus().notNull(),
    /** Set by the space's auto-RSVP rather than by the member. */
    auto: boolean().notNull().default(false),
    /** When the current status was set: the waitlist is served in this order. */
    respondedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.actorId] }), index().on(t.eventId, t.status, t.respondedAt), index().on(t.actorId)],
);

/** Visitors who RSVP'd on the public page (free events with public RSVP on). */
export const eventGuests = pgTable(
  "event_guests",
  {
    id: id(),
    eventId: uuid().notNull().references(() => events.postId, { onDelete: "cascade" }),
    name: text().notNull(),
    email: text().notNull(),
    status: eventRsvpStatus().notNull(),
    /** Secret for the guest's cancel link. */
    token: text().notNull().unique(),
    /** Hash of the address the RSVP came from, for rate limiting (never the address itself). */
    sourceHash: text().notNull(),
    respondedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("event_guests_one_per_email").on(t.eventId, sql`lower(${t.email})`), index().on(t.sourceHash, t.createdAt)],
);

/**
 * Reminders (and post-event recaps): a subject and body with variables, sent `offsetMinutes` before the start or the
 * end (negative: after it). Every event gets the default one (24 hours before, to people going), which hosts can
 * edit or delete. `senderId` is who it comes from: a host, or an agent ("由 X 发送").
 */
export const eventReminders = pgTable(
  "event_reminders",
  {
    id: id(),
    eventId: uuid().notNull().references(() => events.postId, { onDelete: "cascade" }),
    subject: text().notNull(),
    body: text().notNull(),
    anchor: eventReminderAnchor().notNull().default("start"),
    offsetMinutes: integer().notNull(),
    audience: eventReminderAudience().notNull().default("going"),
    senderId: uuid().notNull().references(() => actors.id, { onDelete: "cascade" }),
    isDefault: boolean().notNull().default(false),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    updatedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.eventId)],
);

/** One row per reminder, recipient (member or guest) and send time: the worker sends each at most once. */
export const eventReminderDeliveries = pgTable(
  "event_reminder_deliveries",
  {
    reminderId: uuid().notNull().references(() => eventReminders.id, { onDelete: "cascade" }),
    /** An actor id, or an `event_guests` id. */
    recipientId: uuid().notNull(),
    /** The send time it was due at; a reminder goes out again if the event moves. */
    sendAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.reminderId, t.recipientId, t.sendAt] })],
);

/** A member's secret iCalendar feed token (their events, or one space's), reset to revoke old subscriptions. */
export const calendarTokens = pgTable("calendar_tokens", {
  actorId: uuid()
    .primaryKey()
    .references(() => actors.id, { onDelete: "cascade" }),
  token: text().notNull().unique(),
  createdAt: createdAt(),
});
