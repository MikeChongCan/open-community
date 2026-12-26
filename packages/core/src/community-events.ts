import { previewText } from "@terminus/contract/richtext";
import { signedToken, readSignedToken } from "./signed-token";
import { intlLocale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import type { MessageDescriptor } from "@lingui/core";
import { actorLanguages, communityLanguage, emailLanguage, viewerLanguage, type EmailLanguage } from "./email-language";
import { and, asc, desc, eq, exists, gt, gte, inArray, isNull, lt, lte, ne, not, notExists, notInArray, or, sql, type SQL } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { savedIds } from "./saved-flags";
import { audit, notify, type Tx } from "./audit";
import { loadActorSummaries } from "./actors";
import { assertScope, isStaff, loadSpaceAccess, meetsAccessCondition, moderatesSpace, spaceAudience, spaceMembership, viewableSpaceIds, viewerLevel } from "./permissions";
import { createPost, getPost, getPostRow } from "./posts";
import { closeEndedLiveRoom, finishLiveForEvent } from "./live";
import { moderatedSpaceIds, seesAuthor } from "./post-privacy";
import { closedEvents, postNotBlockedByViewer } from "./blocks";
import { toPlainText, validateRichText } from "./richtext";
import { setPostTopics } from "./topics";
import type { EventHandlers } from "./events";
import type { DeliveryDeps } from "./notification-delivery";
import { withActionLink } from "./email";
import { absoluteWebLink } from "./web-links";
import {
  expandRecurrence,
  formatEventTime,
  googleCalendarUrl,
  isTimeZone,
  renderReminder,
  toICalendar,
  type CalendarEntry,
} from "./event-calendar";

/**
 * Events (event spaces, a calendar). An event is a post in an event space plus an `events` row (same
 * id): times and time zone, location (in person, or an external link such as Zoom; or a small live room, see live.ts), hosts,
 * capacity with a waitlist, an RSVP restriction, public RSVP and reminders. Comments are the post's comments.
 *
 * Invitations (also #14's rule for cohorts): they go out only when the event is published (drafts, scheduled and
 * held posts send nothing); members who join the space later are invited automatically, and members who leave lose
 * their invitations and RSVPs (a database trigger puts every join and leave on the outbox). Changing an event's time
 * or place tells everyone going or waiting. Recurring events are materialized: each occurrence is its own event
 * (and post) with its own RSVPs and comments; the series keeps the rule for "this and following" edits.
 */

const { actors, accessGroupMembers, accessGroups, calendarTokens, eventGuests, eventHosts, eventInvitations, eventReminderDeliveries, eventReminders, eventRsvps, eventSeries, events, outboxEvents, posts, spaceMembers, spaces } = schema;

type EventRow = typeof events.$inferSelect;
type PostRow = typeof posts.$inferSelect;
type SpaceRow = typeof spaces.$inferSelect;
type RecurrenceRule = schema.RecurrenceRule;
type RsvpRestriction = schema.RsvpRestriction;
type RichText = PostRow["body"];
export type RsvpStatus = (typeof schema.eventRsvpStatus.enumValues)[number];
export type ReminderAudience = (typeof schema.eventReminderAudience.enumValues)[number];
export type LocationType = (typeof schema.eventLocationType.enumValues)[number];

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Reminders whose time passed longer ago than this (e.g. added after the fact) are not sent. */
const REMINDER_GRACE = 6 * 60 * MINUTE;
/** Public RSVPs per source address per hour. */
export const PUBLIC_RSVP_LIMIT = 5;

/** The template variables, passed to the messages below as themselves so translations keep them. */
const REMINDER_PLACEHOLDERS = { name: "{name}", event: "{event}", start: "{start}", timezone: "{timezone}", location: "{location}", link: "{link}" };

/** The reminder every new event gets, written in the community's default language (hosts edit it like any other). */
export const defaultReminder = (language: EmailLanguage) => ({
  subject: translate(language, /* i18n */ { id: "Event reminder: {event}", comment: "Default event reminder subject; {event} is a template variable filled in when it is sent" }, REMINDER_PLACEHOLDERS),
  body: translate(
    language,
    /* i18n */ { id: "{name}, your event {event} starts at {start} ({timezone}).\nLocation: {location}\n{link}", comment: "Default event reminder body; the braces are template variables filled in when it is sent" },
    REMINDER_PLACEHOLDERS,
  ),
  anchor: "start" as const,
  offsetMinutes: 24 * 60,
  audience: "going" as const,
});

const live = and(isNull(posts.deletedAt), eq(posts.status, "published"));

export type LocationInput = { type: LocationType; address?: string | null; url?: string | null };
export type ReminderInput = { subject: string; body: string; anchor?: "start" | "end"; offsetMinutes: number; audience?: ReminderAudience; senderId?: string | null };

/** Where an event happens, as one line (calendars, reminders); the link only when `withUrl`. */
function locationText(ev: Pick<EventRow, "locationType" | "address" | "url">, withUrl: boolean, language: EmailLanguage = "en") {
  if (ev.locationType === "in_person") return ev.address || translate(language, /* i18n */ { id: "In person", comment: "Event location" });
  if (ev.locationType === "online") return withUrl && ev.url ? ev.url : translate(language, /* i18n */ { id: "Online (link available after registration)", comment: "Event location" });
  return translate(language, /* i18n */ { id: "To be announced", comment: "Event location not decided yet" });
}

const untitledEvent = (language: EmailLanguage) => translate(language, /* i18n */ { id: "Event", comment: "Title of an event that has none" });

/**
 * "Book club (Sat, Oct 17 at 8:00 PM (GMT+8))": fallback label in the community's default language, kept in `data.name`
 * for old rows and clients while newer renderers format `eventTitle` / `startsAt` / `timezone` in the recipient's language.
 */
async function eventLabel(conn: Conn, title: string | null, ev: Pick<EventRow, "startsAt" | "timezone" | "spaceId">) {
  const [row] = await conn.select({ language: schema.communities.defaultLanguage }).from(spaces).innerJoin(schema.communities, eq(schema.communities.id, spaces.communityId)).where(eq(spaces.id, ev.spaceId));
  const language = emailLanguage(row?.language);
  return translate(language, /* i18n */ { id: "{event} ({time})", comment: "An event's title, then when it starts" }, { event: title ?? untitledEvent(language), time: formatEventTime(ev.startsAt, ev.timezone, { withZone: true, locale: language }) });
}

/** Structured event fields stored on event notifications so server delivery and clients can format the time in the recipient's language. */
async function eventNotificationData(conn: Conn, title: string | null, ev: Pick<EventRow, "startsAt" | "timezone" | "spaceId">) {
  return {
    name: await eventLabel(conn, title, ev),
    eventTitle: title,
    startsAt: ev.startsAt.toISOString(),
    timezone: ev.timezone,
  };
}

/** A seat or a place in line. */
const holdsPlace = (status: RsvpStatus | null | undefined) => status === "going" || status === "waitlist";

// --- Loading and permissions ---------------------------------------------------------------------

/** The events in which the viewer has a seat or a place in line. */
const placesOf = (db: Conn, actorId: string) => inArray(events.postId, db.select({ id: eventRsvps.eventId }).from(eventRsvps).where(and(eq(eventRsvps.actorId, actorId), inArray(eventRsvps.status, ["going", "waitlist"]))));

/** An event the viewer may see (the post's rules: space access, drafts for their author and moderators, blocks). */
export async function loadEvent(ctx: Ctx, eventId: string, opts?: { includeBlocked: boolean }) {
  const post = await getPostRow(ctx, eventId, opts);
  assertScope(ctx, "events.read", post.spaceId);
  const [event] = await ctx.db.select().from(events).where(eq(events.postId, post.id));
  if (!event) throw new DomainError("NOT_FOUND", "Event not found", "EVENT_NOT_FOUND");
  return { event, post };
}

/** Every host, the post's author included: for who may do what. What a viewer is told goes through `visibleHostIds`. */
async function hostIdsOf(conn: Conn, eventIds: string[]) {
  const rows = eventIds.length ? await conn.select().from(eventHosts).where(inArray(eventHosts.eventId, eventIds)).orderBy(asc(eventHosts.createdAt)) : [];
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(r.eventId, [...(map.get(r.eventId) ?? []), r.actorId]);
  return map;
}

/**
 * The hosts the viewer may know. The author hosts their event unless they chose others, so while the author is hidden
 * from the viewer (see post-privacy.ts) they are left out here too; the other hosts stay.
 */
async function visibleHostIds(ctx: Ctx, rows: PostRow[]) {
  const [hosts, moderated] = await Promise.all([hostIdsOf(ctx.db, rows.map((p) => p.id)), moderatedSpaceIds(ctx, rows.map((p) => p.spaceId))]);
  return new Map(rows.map((p) => [p.id, (hosts.get(p.id) ?? []).filter((id) => id !== p.authorId || seesAuthor(ctx, p, moderated))]));
}

/** Who an event's notifications come from: its first host, else the post's author. */
async function eventVoice(conn: Conn, eventId: string) {
  const [host] = await conn.select({ id: eventHosts.actorId }).from(eventHosts).where(eq(eventHosts.eventId, eventId)).orderBy(asc(eventHosts.createdAt)).limit(1);
  if (host) return host.id;
  const [post] = await conn.select({ authorId: posts.authorId }).from(posts).where(eq(posts.id, eventId));
  return post!.authorId;
}

/** Hosts, the post's author, and (people only) the space's admins and moderators manage an event. */
export async function canManage(ctx: Ctx, event: EventRow, post: PostRow) {
  if (post.authorId === ctx.viewer.id) return true;
  const [host] = await ctx.db.select().from(eventHosts).where(and(eq(eventHosts.eventId, event.postId), eq(eventHosts.actorId, ctx.viewer.id)));
  if (host) return true;
  return ctx.viewer.kind === "human" && (await moderatesSpace(ctx, event.spaceId));
}

async function assertManage(ctx: Ctx, event: EventRow, post: PostRow, action = "events.update") {
  assertScope(ctx, action, event.spaceId);
  if (!(await canManage(ctx, event, post))) throw new DomainError("FORBIDDEN", "Only the event's hosts, admins and moderators can do this", "EVENTS_HOSTS_ADMINS_MODERATORS_DO");
}

/**
 * Reminders and recaps: whoever manages the event, or an agent whose key names `events.reminders` (or `events.*`)
 * explicitly, e.g. a reminder or summarizer agent. Its reminders say "Sent by X" and hosts see and edit them.
 */
async function assertReminderEditor(ctx: Ctx, event: EventRow, post: PostRow) {
  assertScope(ctx, "events.reminders", event.spaceId);
  if (await canManage(ctx, event, post)) return;
  const explicit = ctx.viewer.kind === "agent" && ctx.viewer.scopes?.actions.some((a) => a === "events.reminders" || a === "events.*");
  if (!explicit) throw new DomainError("FORBIDDEN", "Only the event's hosts, admins and moderators can change its reminders", "EVENTS_HOSTS_ADMINS_MODERATORS_CHANGE_REMINDERS");
}

/** Active actors of the community; throws on anyone else. */
async function checkActors(ctx: Ctx, ids: string[], what: string) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = await ctx.db
    .select({ id: actors.id, kind: actors.kind })
    .from(actors)
    .where(and(inArray(actors.id, unique), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")));
  if (rows.length !== unique.length) throw new DomainError("BAD_REQUEST", `Every ${what} must be an active member of this community`, "EVERY_MEMBER_MUST_ACTIVE_MEMBER_COMMUNITY");
  return rows;
}

async function checkRestriction(ctx: Ctx, restriction: RsvpRestriction | null | undefined) {
  if (!restriction) return null;
  const ids = [...new Set(restriction.accessGroupIds)];
  if (ids.length) {
    const found = await ctx.db
      .select({ id: accessGroups.id })
      .from(accessGroups)
      .where(and(inArray(accessGroups.id, ids), eq(accessGroups.communityId, ctx.viewer.communityId)));
    if (found.length !== ids.length) throw new DomainError("BAD_REQUEST", "Unknown access group", "UNKNOWN_ACCESS_GROUP");
  }
  const minLevel = restriction.minLevel && restriction.minLevel > 1 ? restriction.minLevel : null;
  return ids.length || minLevel ? { accessGroupIds: ids, minLevel } : null;
}

export function checkTimes(startsAt: Date, endsAt: Date, timezone: string) {
  if (endsAt < startsAt) throw new DomainError("BAD_REQUEST", "An event cannot end before it starts", "EVENT_CANNOT_END_BEFORE_STARTS");
  if (endsAt.getTime() - startsAt.getTime() > 31 * DAY) throw new DomainError("BAD_REQUEST", "An event can last at most 31 days", "EVENT_LAST_MOST_31_DAYS");
  if (!isTimeZone(timezone)) throw new DomainError("BAD_REQUEST", "Unknown time zone", "UNKNOWN_TIME_ZONE");
}

export function checkLocation(location: LocationInput) {
  if (location.type === "online" && location.url && !/^https?:\/\//i.test(location.url)) throw new DomainError("BAD_REQUEST", "The event link must be an http(s) URL", "EVENT_LINK_MUST_HTTP_S_URL");
  return {
    locationType: location.type,
    address: location.type === "in_person" ? location.address?.trim() || null : null,
    url: location.type === "online" ? location.url?.trim() || null : null,
  };
}

function checkRule(rule: RecurrenceRule) {
  if (!rule.count && !rule.until) throw new DomainError("BAD_REQUEST", "A repeating event ends on a date or after a number of times", "REPEATING_EVENT_ENDS_DATE_AFTER_NUMBER");
  if (rule.byWeekday?.some((d) => d < 0 || d > 6)) throw new DomainError("BAD_REQUEST", "Weekdays are 0 (Monday) to 6 (Sunday)", "WEEKDAYS_0_MONDAY_6_SUNDAY");
  return { freq: rule.freq, interval: Math.max(1, rule.interval || 1), ...(rule.byWeekday?.length ? { byWeekday: rule.byWeekday } : {}), ...(rule.count ? { count: rule.count } : {}), ...(rule.until ? { until: rule.until } : {}) };
}

// --- Presenting ----------------------------------------------------------------------------------

async function rsvpCounts(conn: Conn, ids: string[]) {
  const counts = new Map<string, { going: number; waitlist: number; notGoing: number }>();
  for (const id of ids) counts.set(id, { going: 0, waitlist: 0, notGoing: 0 });
  if (ids.length === 0) return counts;
  const [members, guests] = await Promise.all([
    conn.select({ eventId: eventRsvps.eventId, status: eventRsvps.status, n: sql<number>`count(*)::int` }).from(eventRsvps).where(inArray(eventRsvps.eventId, ids)).groupBy(eventRsvps.eventId, eventRsvps.status),
    conn.select({ eventId: eventGuests.eventId, status: eventGuests.status, n: sql<number>`count(*)::int` }).from(eventGuests).where(inArray(eventGuests.eventId, ids)).groupBy(eventGuests.eventId, eventGuests.status),
  ]);
  for (const r of [...members, ...guests]) {
    const c = counts.get(r.eventId)!;
    if (r.status === "going") c.going += r.n;
    else if (r.status === "waitlist") c.waitlist += r.n;
    else c.notGoing += r.n;
  }
  return counts;
}

/**
 * Why the viewer cannot answer each event (RSVP or take an answer back), keyed by event id; null: they can. The RSVP
 * call and every event they are shown read this one answer. Hosts, invitees and admins/moderators always can, others
 * must be members of the space and, when the event restricts RSVPs, in one of its access groups or at the required
 * level. Whoever holds a place (going or waitlisted) may always answer until the event ends, or losing a level, a group
 * or the membership would keep their seat taken. The event itself stays visible to everyone who can read the space.
 * A fixed number of queries for any page.
 */
async function rsvpGates(ctx: Ctx, items: { event: EventRow; post: PostRow; manages: boolean; invited: boolean; holds: boolean }[]) {
  const now = new Date();
  // A key or an agent matrix can read events it may not answer.
  const refusal = (spaceId: string) => {
    try {
      assertScope(ctx, "events.rsvp", spaceId);
      return null;
    } catch (error) {
      if (error instanceof DomainError) return error.message;
      throw error;
    }
  };
  const checked = items.map((item) => {
    const { event, post } = item;
    const denied = refusal(event.spaceId);
    const closed = denied ? ("not_allowed" as const) : event.endsAt < now ? ("ended" as const) : post.status !== "published" && !item.holds ? ("not_published" as const) : null;
    return { ...item, denied, closed, open: !closed && (item.holds || item.manages || item.invited || isStaff(ctx)) };
  });
  const gated = checked.filter((c) => !c.closed && !c.open);
  const spaceIds = [...new Set(gated.map((c) => c.event.spaceId))];
  const groupIds = [...new Set(gated.flatMap((c) => c.event.rsvpRestriction?.accessGroupIds ?? []))];
  const [memberships, inGroups, groups, level] = await Promise.all([
    spaceIds.length ? ctx.db.select({ id: spaceMembers.spaceId }).from(spaceMembers).where(and(eq(spaceMembers.actorId, ctx.viewer.id), inArray(spaceMembers.spaceId, spaceIds))) : [],
    groupIds.length ? ctx.db.select({ id: accessGroupMembers.accessGroupId }).from(accessGroupMembers).where(and(eq(accessGroupMembers.actorId, ctx.viewer.id), inArray(accessGroupMembers.accessGroupId, groupIds))) : [],
    groupIds.length ? ctx.db.select({ id: accessGroups.id, name: accessGroups.name }).from(accessGroups).where(inArray(accessGroups.id, groupIds)) : [],
    gated.some((c) => c.event.rsvpRestriction?.minLevel) ? viewerLevel(ctx) : null,
  ]);
  const member = new Set(memberships.map((m) => m.id));
  const mine = new Set(inGroups.map((g) => g.id));
  const blocked = checked.map((c) => {
    if (c.open) return { ...c, code: null };
    if (c.closed) return { ...c, code: c.closed };
    if (!member.has(c.event.spaceId)) return { ...c, code: "join_space" as const };
    const r = c.event.rsvpRestriction;
    // Agents never earn levels; their keys govern what they do.
    const allowed = !r || r.accessGroupIds.some((id) => mine.has(id)) || (!!r.minLevel && (ctx.viewer.kind === "agent" || (level ?? 1) >= r.minLevel));
    return { ...c, code: allowed ? null : ("restricted" as const) };
  });
  const language = blocked.some((c) => c.code) ? await viewerLanguage(ctx) : "en";
  return new Map(
    blocked.map((c): [string, RsvpGate] => {
      const id = c.event.postId;
      if (!c.code) return [id, null];
      if (c.code === "not_allowed") return [id, { code: c.code, reason: c.denied! }];
      if (c.code === "not_published") return [id, { code: c.code, reason: translate(language, /* i18n */ { id: "This event hasn't been published yet" }) }];
      if (c.code === "ended") return [id, { code: c.code, reason: translate(language, /* i18n */ { id: "This event has ended" }) }];
      if (c.code === "join_space") return [id, { code: c.code, reason: translate(language, /* i18n */ { id: "Join this space to register" }) }];
      const r = c.event.rsvpRestriction!;
      const accessGroups = groups.filter((g) => r.accessGroupIds.includes(g.id));
      const names = new Intl.ListFormat(intlLocale(language), { type: "disjunction" }).format(accessGroups.map((g) => g.name));
      const reason =
        accessGroups.length && r.minLevel
          ? translate(language, /* i18n */ { id: "Only members of {groups} or members at level {level} and above can register" }, { groups: names, level: r.minLevel })
          : r.minLevel
            ? translate(language, /* i18n */ { id: "Only members at level {level} and above can register" }, { level: r.minLevel })
            : translate(language, /* i18n */ { id: "Only members of {groups} can register" }, { groups: names });
      return [id, { code: c.code, reason, accessGroups, minLevel: r.minLevel, level: r.minLevel ? (level ?? 1) : null }];
    }),
  );
}

export type RsvpGate = null | {
  code: "not_published" | "ended" | "join_space" | "restricted" | "not_allowed";
  reason: string;
  /** Restricted: what the event asks for, and the viewer's own level when it asks for one. */
  accessGroups?: { id: string; name: string }[];
  minLevel?: number | null;
  level?: number | null;
};

export async function hydrateEvents(ctx: Ctx, rows: { event: EventRow; post: PostRow }[]) {
  const ids = rows.map((r) => r.event.postId);
  const spaceIds = [...new Set(rows.map((r) => r.event.spaceId))];
  const seriesIds = [...new Set(rows.flatMap((r) => (r.event.seriesId ? [r.event.seriesId] : [])))];
  const [counts, hosts, mine, invited, spaceRows, seriesRows, moderated, marked] = await Promise.all([
    rsvpCounts(ctx.db, ids),
    visibleHostIds(ctx, rows.map((r) => r.post)),
    ids.length ? ctx.db.select().from(eventRsvps).where(and(inArray(eventRsvps.eventId, ids), eq(eventRsvps.actorId, ctx.viewer.id))) : [],
    ids.length ? ctx.db.select().from(eventInvitations).where(and(inArray(eventInvitations.eventId, ids), eq(eventInvitations.actorId, ctx.viewer.id))) : [],
    spaceIds.length ? ctx.db.select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji }).from(spaces).where(inArray(spaces.id, spaceIds)) : [],
    seriesIds.length ? ctx.db.select().from(eventSeries).where(inArray(eventSeries.id, seriesIds)) : [],
    moderatedSpaceIds(ctx, spaceIds),
    savedIds(ctx, "event", ids),
  ]);
  const rsvpOf = new Map(mine.map((r) => [r.eventId, r.status]));
  // Only a held place brings an event of someone the viewer blocked this far (`listEvents`).
  const [people, closed] = await Promise.all([
    loadActorSummaries(ctx, [...hosts.values()].flat()),
    closedEvents(ctx.db, ids.filter((id) => holdsPlace(rsvpOf.get(id))).map((eventId) => ({ readerId: ctx.viewer.id, eventId }))),
  ]);
  const invitedTo = new Set(invited.filter((i) => i.notifiedAt).map((i) => i.eventId));
  const manages = (e: EventRow, p: PostRow) => (hosts.get(e.postId) ?? []).includes(ctx.viewer.id) || p.authorId === ctx.viewer.id || moderated.has(e.spaceId);
  // An invitation counts for answering as soon as it exists, sent or not.
  const onTheList = new Set(invited.map((i) => i.eventId));
  const gates = await rsvpGates(ctx, rows.map(({ event, post }) => ({ event, post, manages: manages(event, post), invited: onTheList.has(event.postId), holds: holdsPlace(rsvpOf.get(event.postId)) })));
  const spaceOf = new Map(spaceRows.map((s) => [s.id, s]));
  const seriesOf = new Map(seriesRows.map((s) => [s.id, s]));
  return rows.map(({ event: e, post: p }) => {
    const c = counts.get(e.postId)!;
    const hostIds = hosts.get(e.postId) ?? [];
    // Closed to the viewer: only what says which place they hold, so that they can give it up.
    const authorBlocked = closed.has(`${ctx.viewer.id}:${e.postId}`);
    const host = !authorBlocked && hostIds.includes(ctx.viewer.id);
    const manage = !authorBlocked && manages(e, p);
    const rsvp = rsvpOf.get(e.postId) ?? null;
    // The meeting link is for people going, hosts and staff ("link available after registration").
    const seesUrl = !authorBlocked && (manage || rsvp === "going" || isStaff(ctx));
    const series = e.seriesId ? seriesOf.get(e.seriesId) : undefined;
    const space = spaceOf.get(e.spaceId);
    return {
      id: e.postId,
      spaceId: e.spaceId,
      spaceName: space?.name ?? "",
      spaceEmoji: space?.emoji ?? null,
      title: p.title ?? previewText(p.bodyText).slice(0, 60),
      excerpt: authorBlocked ? "" : previewText(p.bodyText).slice(0, 200),
      coverUrl: authorBlocked ? null : p.coverUrl,
      status: p.status,
      startsAt: e.startsAt,
      endsAt: e.endsAt,
      timezone: e.timezone,
      location: { type: e.locationType, address: e.address, url: seesUrl ? e.url : null, urlHidden: !seesUrl && !authorBlocked && !!e.url },
      ended: e.endsAt.getTime() < Date.now(),
      /** Once it is over, the card's "Join" becomes "Watch the replay" (cohort events, Maven). */
      recordingUrl: authorBlocked ? null : e.recordingUrl,
      capacity: e.capacity,
      goingCount: c.going,
      waitlistCount: c.waitlist,
      full: e.capacity !== null && c.going >= e.capacity,
      hosts: authorBlocked ? [] : hostIds.flatMap((id) => people.get(id) ?? []),
      publicRsvp: e.publicRsvp,
      series: series ? { id: series.id, rule: series.rule, occurrence: e.occurrence ?? 0 } : null,
      bookmarked: marked.has(e.postId),
      viewer: { rsvp, invited: invitedTo.has(e.postId), host, canManage: manage, rsvpGate: gates.get(e.postId)!, authorBlocked },
    };
  });
}

export type EventSummary = Awaited<ReturnType<typeof hydrateEvents>>[number];

/** Reminders for whoever may edit them. A co-host or an agent may not know the author, who sends them by default. */
async function presentReminders(ctx: Ctx, event: EventRow, post: PostRow) {
  const rows = await ctx.db.select().from(eventReminders).where(eq(eventReminders.eventId, event.postId)).orderBy(desc(eventReminders.isDefault), asc(eventReminders.createdAt));
  const ids = rows.map((r) => r.id);
  const sent = ids.length
    ? await ctx.db.select({ id: eventReminderDeliveries.reminderId, n: sql<number>`count(*)::int` }).from(eventReminderDeliveries).where(inArray(eventReminderDeliveries.reminderId, ids)).groupBy(eventReminderDeliveries.reminderId)
    : [];
  const sentOf = new Map(sent.map((s) => [s.id, s.n]));
  const secretId = seesAuthor(ctx, post, await moderatedSpaceIds(ctx, [post.spaceId])) ? null : post.authorId;
  const people = await loadActorSummaries(ctx, rows.flatMap((r) => [r.senderId, r.updatedById]).filter((id) => id !== secretId));
  return rows.map((r) => ({
    id: r.id,
    subject: r.subject,
    body: r.body,
    anchor: r.anchor,
    offsetMinutes: r.offsetMinutes,
    audience: r.audience,
    isDefault: r.isDefault,
    sender: people.get(r.senderId) ?? null,
    updatedBy: r.updatedById ? (people.get(r.updatedById) ?? null) : null,
    sendAt: reminderSendAt(event, r),
    sentCount: sentOf.get(r.id) ?? 0,
  }));
}

const reminderSendAt = (event: Pick<EventRow, "startsAt" | "endsAt">, r: { anchor: "start" | "end"; offsetMinutes: number }) =>
  new Date((r.anchor === "start" ? event.startsAt : event.endsAt).getTime() - r.offsetMinutes * MINUTE);

export async function getEvent(ctx: Ctx, eventId: string) {
  const { event, post } = await loadEvent(ctx, eventId);
  const [summary] = await hydrateEvents(ctx, [{ event, post }]);
  const s = summary!;
  const [postView, going, restrictionGroups, space] = await Promise.all([
    getPost(ctx, post.id),
    ctx.db.select({ id: eventRsvps.actorId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, event.postId), eq(eventRsvps.status, "going"))).orderBy(asc(eventRsvps.respondedAt)).limit(12),
    event.rsvpRestriction?.accessGroupIds.length ? ctx.db.select({ id: accessGroups.id, name: accessGroups.name }).from(accessGroups).where(inArray(accessGroups.id, event.rsvpRestriction.accessGroupIds)) : [],
    ctx.db.select({ mode: spaces.eventRsvpMode, visibility: spaces.visibility }).from(spaces).where(eq(spaces.id, event.spaceId)),
  ]);
  const attendees = await loadActorSummaries(ctx, going.map((g) => g.id));
  const eventUrl = absoluteWebLink(ctx.webUrl, `/events/${event.postId}`);
  const description = [previewText(post.bodyText), eventUrl].filter(Boolean).join("\n\n").trim();
  return {
    ...s,
    post: postView,
    rsvpGate: s.viewer.rsvpGate,
    attendeesPreview: going.flatMap((g) => attendees.get(g.id) ?? []),
    rsvpRestriction: event.rsvpRestriction ? { accessGroups: restrictionGroups, minLevel: event.rsvpRestriction.minLevel } : null,
    rsvpMode: space[0]?.mode ?? "self",
    publicRsvpAvailable: space[0]?.visibility !== "secret",
    googleCalendarUrl: googleCalendarUrl({ title: s.title, description, startsAt: event.startsAt, endsAt: event.endsAt, location: locationText(event, !!s.location.url, await viewerLanguage(ctx)) }),
    calendarPath: ctx.viewer.kind === "human" ? ctx.secret ? `/api/public/event-calendar/${eventCalendarToken(ctx.secret, ctx.viewer.id, event.postId)}.ics` : `/api/public/calendar/${await calendarTokenOf(ctx.db, ctx.viewer.id)}.ics?event=${event.postId}` : null,
    reminders: s.viewer.canManage ? await presentReminders(ctx, event, post) : null,
  };
}

/**
 * Events the viewer can see, in spaces they can read: upcoming (by start), past (latest first), the ones they are
 * going to or waiting for, or hosting; or every event overlapping a range (calendar views). As with posts, a block
 * takes its author's events out, except from the viewer's own places (`going`).
 */
export async function listEvents(
  ctx: Ctx,
  input: { spaceId?: string; filter?: "upcoming" | "past" | "going" | "hosting" | "all"; from?: Date; to?: Date; topicId?: string; limit: number },
) {
  assertScope(ctx, "events.read", input.spaceId);
  let spaceIds: string[];
  if (input.spaceId) {
    await loadSpaceAccess(ctx, input.spaceId);
    spaceIds = [input.spaceId];
  } else {
    const all = await ctx.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.communityId, ctx.viewer.communityId), eq(spaces.type, "events"), isNull(spaces.deletedAt)));
    const visible = await viewableSpaceIds(ctx, all.map((s) => s.id));
    const scoped = ctx.viewer.scopes?.spaceIds;
    spaceIds = [...visible].filter((id) => !scoped || scoped.includes(id));
  }
  if (spaceIds.length === 0) return { items: [] };
  const now = new Date();
  const filter = input.filter ?? (input.from || input.to ? "all" : "upcoming");
  const where: (SQL | undefined)[] = [inArray(events.spaceId, spaceIds), live];
  if (input.from) where.push(gte(events.endsAt, input.from));
  if (input.to) where.push(lt(events.startsAt, input.to));
  if (filter === "upcoming" || filter === "going" || filter === "hosting") where.push(gte(events.endsAt, now));
  if (filter === "past") where.push(lt(events.endsAt, now));
  where.push(filter === "going" ? placesOf(ctx.db, ctx.viewer.id) : postNotBlockedByViewer(ctx));
  if (filter === "hosting") where.push(inArray(events.postId, ctx.db.select({ id: eventHosts.eventId }).from(eventHosts).where(eq(eventHosts.actorId, ctx.viewer.id))));
  if (input.topicId) where.push(inArray(events.postId, ctx.db.select({ id: schema.postTopics.postId }).from(schema.postTopics).where(eq(schema.postTopics.topicId, input.topicId))));
  const rows = await ctx.db
    .select({ event: events, post: posts })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .where(and(...where))
    .orderBy(filter === "past" ? desc(events.startsAt) : asc(events.startsAt))
    .limit(input.limit);
  return { items: await hydrateEvents(ctx, rows) };
}

// --- Creating and editing ------------------------------------------------------------------------

type EventFields = {
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  location: LocationInput;
  capacity?: number | null;
  rsvpRestriction?: RsvpRestriction | null;
  publicRsvp?: boolean;
  hostIds?: string[];
};

async function checkSender(ctx: Ctx, senderId: string | null | undefined, hostIds: string[]) {
  if (!senderId || senderId === ctx.viewer.id) return ctx.viewer.id;
  if (hostIds.includes(senderId)) return senderId;
  // Besides hosts, an agent of the community may send it (a reminder or summarizer agent).
  const [agent] = await ctx.db.select({ id: actors.id }).from(actors).where(and(eq(actors.id, senderId), eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "agent"), eq(actors.status, "active")));
  if (!agent) throw new DomainError("BAD_REQUEST", "A reminder is sent by a host or by one of the community's agents", "REMINDER_SENT_HOST_COMMUNITYS_AGENTS");
  return senderId;
}

function checkReminder(r: ReminderInput) {
  if (!r.subject.trim() || !r.body.trim()) throw new DomainError("BAD_REQUEST", "A reminder needs a subject and a body", "REMINDER_NEEDS_SUBJECT_BODY");
  if (Math.abs(r.offsetMinutes) > 60 * 24 * 60) throw new DomainError("BAD_REQUEST", "Reminders go out at most 60 days before or after", "REMINDERS_GO_OUT_MOST_60_DAYS");
}

/**
 * Creates an event (a post in an event space plus its event row), or a recurring series: every occurrence is created
 * up front (at most 100, within two years; ten for yearly ones), each its own event and post. Hosts default to the creator. Every event
 * gets the default reminder (24 hours before, to people going) unless turned off, plus any custom reminders.
 * Manual invitees and the space's members (in `auto` or `invited` mode) hear about it once it is published.
 */
export async function createEvent(
  ctx: Ctx,
  input: EventFields & {
    spaceId: string;
    title: string;
    body: RichText;
    coverUrl?: string | null;
    topicIds?: string[];
    draft?: boolean;
    publishAt?: Date;
    recurrence?: RecurrenceRule | null;
    inviteeIds?: string[];
    defaultReminder?: boolean;
    reminders?: ReminderInput[];
  },
) {
  assertScope(ctx, "events.create", input.spaceId);
  const { space } = await loadSpaceAccess(ctx, input.spaceId);
  if (space.type !== "events") throw new DomainError("BAD_REQUEST", "Events are created in event spaces", "EVENTS_CREATED_EVENT_SPACES");
  checkTimes(input.startsAt, input.endsAt, input.timezone);
  const location = checkLocation(input.location);
  const restriction = await checkRestriction(ctx, input.rsvpRestriction);
  if (input.publicRsvp && space.visibility === "secret") throw new DomainError("BAD_REQUEST", "Events in secret spaces cannot take public RSVPs", "EVENTS_SECRET_SPACES_CANNOT_TAKE_PUBLIC");
  const hostIds = [...new Set(input.hostIds?.length ? input.hostIds : [ctx.viewer.id])];
  await checkActors(ctx, hostIds, "host");
  const inviteeIds = await inviteesWhoCanSee(ctx, space, input.inviteeIds ?? []);
  const reminders = input.reminders ?? [];
  reminders.forEach(checkReminder);
  const senders = await Promise.all(reminders.map((r) => checkSender(ctx, r.senderId, hostIds)));
  const rule = input.recurrence ? checkRule(input.recurrence) : null;
  const occurrences = rule ? expandRecurrence({ startsAt: input.startsAt, endsAt: input.endsAt, timezone: input.timezone, rule }) : [{ startsAt: input.startsAt, endsAt: input.endsAt }];
  if (occurrences.length === 0) throw new DomainError("BAD_REQUEST", "This rule has no occurrences", "RULE_HAS_NO_OCCURRENCES");
  const [series] = rule ? await ctx.db.insert(eventSeries).values({ spaceId: space.id, rule, timezone: input.timezone, createdById: ctx.viewer.id }).returning() : [];
  const fields = {
    timezone: input.timezone,
    ...location,
    capacity: input.capacity ?? null,
    rsvpRestriction: restriction,
    publicRsvp: input.publicRsvp ?? false,
  };
  const newReminder = defaultReminder(await communityLanguage(ctx.db, ctx.viewer.communityId));
  let firstId: string | null = null;
  for (const [i, occ] of occurrences.entries()) {
    const post = await createPost(
      ctx,
      { spaceId: space.id, title: input.title, body: input.body, coverUrl: input.coverUrl, topicIds: input.topicIds, draft: input.draft, publishAt: input.publishAt },
      async (tx, created) => {
        await tx.insert(events).values({ postId: created.id, spaceId: space.id, seriesId: series?.id ?? null, occurrence: series ? i : null, startsAt: occ.startsAt, endsAt: occ.endsAt, ...fields });
        await tx.insert(eventHosts).values(hostIds.map((actorId) => ({ eventId: created.id, actorId })));
        if (inviteeIds.length) {
          await tx.insert(eventInvitations).values(inviteeIds.map((actorId) => ({ eventId: created.id, actorId, source: "manual" as const, invitedById: ctx.viewer.id })));
        }
        const rows = [
          ...(input.defaultReminder === false ? [] : [{ ...newReminder, senderId: hostIds[0]!, isDefault: true }]),
          ...reminders.map((r, j) => ({ subject: r.subject.trim(), body: r.body.trim(), anchor: r.anchor ?? "start", offsetMinutes: r.offsetMinutes, audience: r.audience ?? "going", senderId: senders[j]!, isDefault: false })),
        ];
        if (rows.length) await tx.insert(eventReminders).values(rows.map((r) => ({ ...r, eventId: created.id, createdById: ctx.viewer.id })));
        await audit(ctx, tx, "events.create", "event", created.id, { spaceId: space.id, startsAt: occ.startsAt, seriesId: series?.id ?? null, hostIds });
      },
    );
    firstId ??= post.id;
  }
  return getEvent(ctx, firstId!);
}

/** Of the given actors, those who can read the space (others cannot be invited: they would not see the event). */
async function inviteesWhoCanSee(ctx: Ctx, space: SpaceRow, ids: string[]) {
  if (ids.length === 0) return [];
  await checkActors(ctx, ids, "invitee");
  const audience = await spaceAudience(ctx, space, ids);
  if (audience.length !== new Set(ids).size) throw new DomainError("BAD_REQUEST", "Invite only people who can see this space", "INVITE_PEOPLE_WHO_SEE_SPACE");
  return audience;
}

/** The occurrences an edit applies to: this one, or this and the later ones of its series. */
async function targetsOf(conn: Conn, event: EventRow, scope: "this" | "following") {
  if (scope === "this" || !event.seriesId) return [event];
  return conn
    .select({ event: events })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .where(and(eq(events.seriesId, event.seriesId), gte(events.startsAt, event.startsAt), isNull(posts.deletedAt)))
    .orderBy(asc(events.startsAt))
    .then((rows) => rows.map((r) => r.event));
}

/** Hosts the viewer is not told about, per event: they cannot have meant to take them off. */
async function unseenHostIds(ctx: Ctx, eventIds: string[]) {
  const rows = await ctx.db.select().from(posts).where(inArray(posts.id, eventIds));
  const [all, visible] = await Promise.all([hostIdsOf(ctx.db, eventIds), visibleHostIds(ctx, rows)]);
  return new Map(rows.map((p) => [p.id, (all.get(p.id) ?? []).filter((id) => !visible.get(p.id)!.includes(id))]));
}

/** People going or waiting for an event (members), and its guests. */
async function attendeesOf(conn: Conn, eventId: string) {
  const [members, guests] = await Promise.all([
    conn.select({ id: eventRsvps.actorId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, eventId), inArray(eventRsvps.status, ["going", "waitlist"]))),
    conn.select({ id: eventGuests.id }).from(eventGuests).where(and(eq(eventGuests.eventId, eventId), inArray(eventGuests.status, ["going", "waitlist"]))),
  ]);
  return { memberIds: members.map((m) => m.id), guestIds: guests.map((g) => g.id) };
}

/** Puts an email to a public-RSVP guest on the outbox (the worker sends it). */
async function emailGuests(tx: Tx, communityId: string, actorId: string, eventId: string, guestIds: string[], kind: GuestEmailKind) {
  if (guestIds.length === 0) return;
  await tx.insert(outboxEvents).values({ type: "events.guest_email", payload: { communityId, actorId, subjectType: "event", subjectId: eventId, guestIds, kind } });
}

type GuestEmailKind = "confirmed" | "waitlisted" | "promoted" | "updated" | "canceled";

/**
 * Hosts, the author and space moderators edit an event: this occurrence, or this and the following ones of its
 * series (times move by the same amount; a new rule replaces the following occurrences). Moving the time or the
 * place tells everyone going or waiting (members in-app and by email, guests by email). Raising the capacity lets
 * people in from the waitlist.
 */
export async function updateEvent(
  ctx: Ctx,
  input: Partial<EventFields> & {
    eventId: string;
    scope?: "this" | "following";
    title?: string;
    body?: RichText;
    coverUrl?: string | null;
    topicIds?: string[];
    recurrence?: RecurrenceRule | null;
    recordingUrl?: string | null;
  },
) {
  const { event, post } = await loadEvent(ctx, input.eventId);
  await assertManage(ctx, event, post);
  if (input.recordingUrl && !/^https?:\/\//i.test(input.recordingUrl)) throw new DomainError("BAD_REQUEST", "The recording link must be an http(s) URL", "RECORDING_LINK_MUST_HTTP_S_URL");
  const scope = input.scope ?? "this";
  const startsAt = input.startsAt ?? event.startsAt;
  const endsAt = input.endsAt ?? (input.startsAt ? new Date(input.startsAt.getTime() + (event.endsAt.getTime() - event.startsAt.getTime())) : event.endsAt);
  const timezone = input.timezone ?? event.timezone;
  checkTimes(startsAt, endsAt, timezone);
  const location = input.location ? checkLocation(input.location) : null;
  const restriction = input.rsvpRestriction === undefined ? undefined : await checkRestriction(ctx, input.rsvpRestriction);
  const [space] = await ctx.db.select().from(spaces).where(eq(spaces.id, event.spaceId));
  if (input.publicRsvp && space!.visibility === "secret") throw new DomainError("BAD_REQUEST", "Events in secret spaces cannot take public RSVPs", "EVENTS_SECRET_SPACES_CANNOT_TAKE_PUBLIC");
  if (input.capacity !== undefined && input.capacity !== null && input.capacity < 1) throw new DomainError("BAD_REQUEST", "Capacity must be at least 1", "CAPACITY_MUST_LEAST_1");
  const hostIds = input.hostIds ? [...new Set(input.hostIds)] : null;
  if (hostIds) {
    if (hostIds.length === 0) throw new DomainError("BAD_REQUEST", "An event needs a host", "EVENT_NEEDS_HOST");
    await checkActors(ctx, hostIds, "host");
  }
  const title = input.title?.trim();
  if (input.body) input = { ...input, body: validateRichText(input.body) };
  const bodyText = input.body ? toPlainText(input.body) : undefined;
  if (input.title !== undefined && !title) throw new DomainError("BAD_REQUEST", "An event needs a title", "EVENT_NEEDS_TITLE");
  const targets = await targetsOf(ctx.db, event, scope);
  const unseenHosts = hostIds ? await unseenHostIds(ctx, targets.map((t) => t.postId)) : null;
  const shift = startsAt.getTime() - event.startsAt.getTime();
  const duration = endsAt.getTime() - startsAt.getTime();
  const moved = shift !== 0 || endsAt.getTime() !== event.endsAt.getTime() || timezone !== event.timezone;
  const relocated = !!location && (location.locationType !== event.locationType || location.address !== event.address || location.url !== event.url);
  const ruleChanged = input.recurrence !== undefined && scope === "following";

  await ctx.db.transaction(async (tx) => {
    for (const t of targets) {
      const tStart = new Date(t.startsAt.getTime() + shift);
      await tx
        .update(events)
        .set({
          startsAt: tStart,
          endsAt: new Date(tStart.getTime() + duration),
          timezone,
          ...(location ?? {}),
          capacity: input.capacity,
          rsvpRestriction: restriction,
          publicRsvp: input.publicRsvp,
          // The recording belongs to this occurrence only.
          recordingUrl: t.postId === event.postId && input.recordingUrl !== undefined ? input.recordingUrl?.trim() || null : undefined,
          updatedAt: new Date(),
        })
        .where(eq(events.postId, t.postId));
      if (title !== undefined || input.body || input.coverUrl !== undefined) {
        await tx.update(posts).set({ title, body: input.body, bodyText, coverUrl: input.coverUrl, updatedAt: new Date() }).where(eq(posts.id, t.postId));
      }
      if (input.topicIds) await setPostTopics(tx, t.postId, input.topicIds);
      if (hostIds) {
        await tx.delete(eventHosts).where(eq(eventHosts.eventId, t.postId));
        await tx.insert(eventHosts).values([...new Set([...hostIds, ...(unseenHosts?.get(t.postId) ?? [])])].map((actorId) => ({ eventId: t.postId, actorId })));
      }
      if (input.capacity !== undefined) await promoteWaitlist(tx, t.postId, ctx.viewer.communityId);
      if ((moved || relocated) && post.status === "published") {
        const { memberIds, guestIds } = await attendeesOf(tx, t.postId);
        const eventData = await eventNotificationData(tx, title ?? post.title, { startsAt: tStart, timezone, spaceId: t.spaceId });
        await notify(tx, {
          recipientIds: memberIds,
          actorId: ctx.viewer.id,
          type: "event.updated",
          subjectType: "event",
          subjectId: t.postId,
          spaceId: t.spaceId,
          data: { ...eventData, changed: [...(moved ? ["time"] : []), ...(relocated ? ["location"] : [])] },
        });
        await emailGuests(tx, ctx.viewer.communityId, ctx.viewer.id, t.postId, guestIds, "updated");
      }
    }
    const { eventId: _, body: __, ...rest } = input;
    await audit(ctx, tx, "events.update", "event", event.postId, { spaceId: event.spaceId, scope, occurrences: targets.length, changed: [...Object.keys(rest), ...(input.body ? ["body"] : [])] });
  });
  if (ruleChanged) await replaceFollowing(ctx, event.postId, input.recurrence ?? null);
  return getEvent(ctx, event.postId);
}

/**
 * "This and following" with a new rule: the later occurrences of the old series are cancelled (their attendees are
 * told), and this occurrence starts a new series (or stands alone when the rule is removed).
 */
async function replaceFollowing(ctx: Ctx, eventId: string, rule: RecurrenceRule | null) {
  const { event, post } = await loadEvent(ctx, eventId);
  const later = event.seriesId ? (await targetsOf(ctx.db, event, "following")).filter((e) => e.postId !== event.postId) : [];
  await cancelEvents(ctx, later.map((e) => e.postId));
  const checked = rule ? checkRule(rule) : null;
  const occurrences = checked ? expandRecurrence({ startsAt: event.startsAt, endsAt: event.endsAt, timezone: event.timezone, rule: checked }) : [];
  const [series] = checked ? await ctx.db.insert(eventSeries).values({ spaceId: event.spaceId, rule: checked, timezone: event.timezone, createdById: ctx.viewer.id }).returning() : [];
  await ctx.db.update(events).set({ seriesId: series?.id ?? null, occurrence: series ? 0 : null }).where(eq(events.postId, event.postId));
  if (!series) return;
  const [hosts, invitees, reminders, topicRows] = await Promise.all([
    ctx.db.select().from(eventHosts).where(eq(eventHosts.eventId, event.postId)),
    ctx.db.select().from(eventInvitations).where(and(eq(eventInvitations.eventId, event.postId), eq(eventInvitations.source, "manual"))),
    ctx.db.select().from(eventReminders).where(eq(eventReminders.eventId, event.postId)),
    ctx.db.select({ id: schema.postTopics.topicId }).from(schema.postTopics).where(eq(schema.postTopics.postId, event.postId)),
  ]);
  for (const [i, occ] of occurrences.entries()) {
    if (occ.startsAt.getTime() === event.startsAt.getTime()) continue;
    await createPost(
      ctx,
      { spaceId: event.spaceId, title: post.title ?? undefined, body: post.body, coverUrl: post.coverUrl, topicIds: topicRows.map((t) => t.id), draft: post.status === "draft" || undefined },
      async (tx, created) => {
        const { postId: _, seriesId: __, occurrence: ___, startsAt: ____, endsAt: _____, createdAt: ______, updatedAt: _______, ...same } = event;
        await tx.insert(events).values({ ...same, postId: created.id, seriesId: series.id, occurrence: i, startsAt: occ.startsAt, endsAt: occ.endsAt });
        // An event whose author is hidden goes on as theirs and hidden: under the editor's name, the copied hosts would name them.
        if (post.authorHidden) await tx.update(posts).set({ authorId: post.authorId, viaAgentId: post.viaAgentId, authorHidden: true }).where(eq(posts.id, created.id));
        if (hosts.length) await tx.insert(eventHosts).values(hosts.map((h) => ({ eventId: created.id, actorId: h.actorId })));
        if (invitees.length) await tx.insert(eventInvitations).values(invitees.map((v) => ({ eventId: created.id, actorId: v.actorId, source: "manual" as const, invitedById: v.invitedById })));
        if (reminders.length) {
          await tx.insert(eventReminders).values(
            reminders.map(({ id: _id, eventId: _e, createdAt: _c, updatedAt: _u, ...r }) => ({ ...r, eventId: created.id })),
          );
        }
        await audit(ctx, tx, "events.create", "event", created.id, { spaceId: event.spaceId, startsAt: occ.startsAt, seriesId: series.id });
      },
    );
  }
}

/** Soft-deletes the events' posts and tells everyone going or waiting. */
async function cancelEvents(ctx: Ctx, eventIds: string[]) {
  for (const id of eventIds) {
    const endedRoom = await ctx.db.transaction(async (tx) => {
      const [row] = await tx.select({ event: events, post: posts }).from(events).innerJoin(posts, eq(posts.id, events.postId)).where(eq(events.postId, id));
      if (!row || row.post.deletedAt) return null;
      await tx.update(posts).set({ deletedAt: new Date() }).where(eq(posts.id, id));
      if (row.post.status === "published" && row.event.endsAt > new Date()) {
        const { memberIds, guestIds } = await attendeesOf(tx, id);
        await notify(tx, { recipientIds: memberIds, actorId: ctx.viewer.id, type: "event.canceled", subjectType: "event", subjectId: id, spaceId: row.event.spaceId, data: await eventNotificationData(tx, row.post.title, row.event) });
        await emailGuests(tx, ctx.viewer.communityId, ctx.viewer.id, id, guestIds, "canceled");
      }
      await audit(ctx, tx, "events.delete", "event", id, { spaceId: row.event.spaceId });
      return finishLiveForEvent(tx, id);
    });
    if (endedRoom) await closeEndedLiveRoom(ctx, endedRoom);
  }
}

/** Cancels (deletes) this occurrence, or this and the following ones of its series. */
export async function deleteEvent(ctx: Ctx, input: { eventId: string; scope?: "this" | "following" }) {
  const { event, post } = await loadEvent(ctx, input.eventId);
  await assertManage(ctx, event, post, "events.delete");
  const targets = await targetsOf(ctx.db, event, input.scope ?? "this");
  await cancelEvents(ctx, targets.map((t) => t.postId));
  return { ok: true as const, deleted: targets.length };
}

// --- RSVP, capacity and the waitlist -------------------------------------------------------------

/** Going members and guests of an event, with the event row locked so RSVPs on one event happen one at a time. */
async function lockForSeats(tx: Tx, eventId: string) {
  const [event] = await tx.select().from(events).where(eq(events.postId, eventId)).for("update");
  if (!event) return null;
  const counts = (await rsvpCounts(tx, [eventId])).get(eventId)!;
  return { event, going: counts.going };
}

/**
 * Lets people in from the waitlist, in the order they joined it, while seats are free (all of them when the event
 * has no capacity any more). Members hear "You are registered for the event", guests get an email.
 */
async function promoteWaitlist(tx: Tx, eventId: string, communityId: string) {
  const seats = await lockForSeats(tx, eventId);
  if (!seats) return;
  const free = seats.event.capacity === null ? Number.MAX_SAFE_INTEGER : seats.event.capacity - seats.going;
  if (free <= 0) return;
  const [members, guests] = await Promise.all([
    tx.select({ id: eventRsvps.actorId, at: eventRsvps.respondedAt }).from(eventRsvps).where(and(eq(eventRsvps.eventId, eventId), eq(eventRsvps.status, "waitlist"))).orderBy(asc(eventRsvps.respondedAt)),
    tx.select({ id: eventGuests.id, at: eventGuests.respondedAt }).from(eventGuests).where(and(eq(eventGuests.eventId, eventId), eq(eventGuests.status, "waitlist"))).orderBy(asc(eventGuests.respondedAt)),
  ]);
  const next = [...members.map((m) => ({ ...m, guest: false })), ...guests.map((g) => ({ ...g, guest: true }))].sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, free);
  if (next.length === 0) return;
  const memberIds = next.filter((n) => !n.guest).map((n) => n.id);
  const guestIds = next.filter((n) => n.guest).map((n) => n.id);
  const now = new Date();
  if (memberIds.length) await tx.update(eventRsvps).set({ status: "going", respondedAt: now }).where(and(eq(eventRsvps.eventId, eventId), inArray(eventRsvps.actorId, memberIds)));
  if (guestIds.length) await tx.update(eventGuests).set({ status: "going", respondedAt: now }).where(inArray(eventGuests.id, guestIds));
  const [post] = await tx.select({ title: posts.title }).from(posts).where(eq(posts.id, eventId));
  const voice = await eventVoice(tx, eventId);
  await notify(tx, { recipientIds: memberIds, actorId: voice, type: "event.promoted", subjectType: "event", subjectId: eventId, spaceId: seats.event.spaceId, data: await eventNotificationData(tx, post?.title ?? null, seats.event) });
  await emailGuests(tx, communityId, voice, eventId, guestIds, "promoted");
}

/**
 * RSVP going or not going. When the event is full, "going" puts the member on the waitlist; giving up a seat lets
 * the next person in. Who may RSVP is `rsvpGates`' answer, the one event lists show. An event closed by a block
 * still answers whoever holds a place (`closedEvents`), without the event.
 */
export async function rsvpEvent(ctx: Ctx, input: { eventId: string; status: "going" | "not_going" }) {
  const { event, post } = await loadEvent(ctx, input.eventId, { includeBlocked: true });
  const closed = await closedEvents(ctx.db, [{ readerId: ctx.viewer.id, eventId: event.postId }]);
  const key = `${ctx.viewer.id}:${event.postId}`;
  // A repeated cancel (a retry) is answered too.
  if (closed.has(key) && !holdsPlace(closed.get(key)) && !(input.status === "not_going" && closed.get(key))) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  assertScope(ctx, "events.rsvp", event.spaceId);
  const [summary] = await hydrateEvents(ctx, [{ event, post }]);
  const gate = summary!.viewer.rsvpGate;
  if (gate) throw new DomainError(gate.code === "restricted" || gate.code === "join_space" ? "FORBIDDEN" : "BAD_REQUEST", gate.reason);
  const status = await ctx.db.transaction(async (tx) => {
    const seats = (await lockForSeats(tx, event.postId))!;
    const [current] = await tx.select().from(eventRsvps).where(and(eq(eventRsvps.eventId, event.postId), eq(eventRsvps.actorId, ctx.viewer.id)));
    if (input.status === "going" && holdsPlace(current?.status)) return current!.status;
    // Someone let through only for the place they held keeps it or gives it up: if it went meanwhile, they get no new one.
    if (input.status === "going" && holdsPlace(summary!.viewer.rsvp)) return current?.status ?? "not_going";
    if (input.status === "not_going" && current?.status === "not_going") return current.status;
    const next: RsvpStatus = input.status === "not_going" ? "not_going" : seats.event.capacity !== null && seats.going >= seats.event.capacity ? "waitlist" : "going";
    await tx
      .insert(eventRsvps)
      .values({ eventId: event.postId, actorId: ctx.viewer.id, status: next })
      .onConflictDoUpdate({ target: [eventRsvps.eventId, eventRsvps.actorId], set: { status: next, auto: false, respondedAt: new Date() } });
    await audit(ctx, tx, "events.rsvp", "event", event.postId, { spaceId: event.spaceId, status: next, previous: current?.status ?? null });
    if (next === "going") {
      await notify(tx, { recipientIds: [ctx.viewer.id], actorId: await eventVoice(tx, event.postId), type: "event.confirmed", subjectType: "event", subjectId: event.postId, spaceId: event.spaceId, data: await eventNotificationData(tx, post.title, event) });
    }
    if (current?.status === "going" && next === "not_going") await promoteWaitlist(tx, event.postId, ctx.viewer.communityId);
    return next;
  });
  return { status, event: closed.has(key) ? null : await getEvent(ctx, event.postId) };
}

/** Who is going, waiting or not going. Guests (public RSVPs) are listed by name; their emails only for those who manage the event. */
export async function listAttendees(ctx: Ctx, input: { eventId: string; status?: RsvpStatus }) {
  const { event, post } = await loadEvent(ctx, input.eventId);
  const manage = await canManage(ctx, event, post);
  const [members, guests] = await Promise.all([
    ctx.db
      .select()
      .from(eventRsvps)
      .innerJoin(actors, eq(actors.id, eventRsvps.actorId))
      .where(and(eq(eventRsvps.eventId, event.postId), input.status ? eq(eventRsvps.status, input.status) : undefined, eq(actors.status, "active")))
      .orderBy(asc(eventRsvps.respondedAt)),
    ctx.db.select().from(eventGuests).where(and(eq(eventGuests.eventId, event.postId), input.status ? eq(eventGuests.status, input.status) : undefined)).orderBy(asc(eventGuests.respondedAt)),
  ]);
  const people = await loadActorSummaries(ctx, members.map((m) => m.event_rsvps.actorId));
  return {
    items: members.map((m) => ({ actor: people.get(m.event_rsvps.actorId)!, status: m.event_rsvps.status, auto: m.event_rsvps.auto, respondedAt: m.event_rsvps.respondedAt })),
    guests: guests.map((g) => ({ id: g.id, name: g.name, email: manage ? g.email : null, status: g.status, respondedAt: g.respondedAt })),
  };
}

/** Invites people by hand (hosts, the author, moderators). They hear about it now, or when the event is published. */
export async function inviteToEvent(ctx: Ctx, input: { eventId: string; actorIds: string[] }) {
  const { event, post } = await loadEvent(ctx, input.eventId);
  await assertManage(ctx, event, post, "events.invite");
  const [space] = await ctx.db.select().from(spaces).where(eq(spaces.id, event.spaceId));
  const ids = await inviteesWhoCanSee(ctx, space!, input.actorIds);
  const added = await ctx.db.transaction(async (tx) => {
    const published = post.status === "published";
    const rows = ids.length
      ? await tx
          .insert(eventInvitations)
          .values(ids.map((actorId) => ({ eventId: event.postId, actorId, source: "manual" as const, invitedById: ctx.viewer.id, notifiedAt: published ? new Date() : null })))
          .onConflictDoNothing()
          .returning({ actorId: eventInvitations.actorId })
      : [];
    if (published) {
      await notify(tx, { recipientIds: rows.map((r) => r.actorId), actorId: ctx.viewer.id, type: "event.invited", subjectType: "event", subjectId: event.postId, spaceId: event.spaceId, data: await eventNotificationData(tx, post.title, event) });
    }
    await audit(ctx, tx, "events.invite", "event", event.postId, { spaceId: event.spaceId, actorIds: rows.map((r) => r.actorId) });
    return rows.length;
  });
  return { invited: added };
}

// --- Invitations follow the space -----------------------------------------------------------------

/**
 * Runs when an event is published (from `announcePost`): the space's members are invited (`auto` / `invited`
 * modes; `auto` also marks them going while seats last), and every invitation not yet sent goes out. Later
 * occurrences of a series send nothing: the first one's invitation speaks for the series. Returns "quiet" when the
 * generic new-post notifications should be skipped (the invitation replaces them, or a later occurrence).
 */
export async function onEventPublished(ctx: Ctx, tx: Tx, space: SpaceRow, postId: string) {
  const [event] = await tx.select().from(events).where(eq(events.postId, postId));
  if (!event) return "announce" as const;
  const later = !!event.seriesId && (event.occurrence ?? 0) > 0;
  if (space.eventRsvpMode !== "self") {
    const members = await tx
      .select({ id: spaceMembers.actorId })
      .from(spaceMembers)
      .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
      .where(and(eq(spaceMembers.spaceId, space.id), eq(actors.status, "active")))
      .orderBy(asc(spaceMembers.joinedAt));
    if (members.length) {
      await tx.insert(eventInvitations).values(members.map((m) => ({ eventId: postId, actorId: m.id, source: "space" as const }))).onConflictDoNothing();
    }
    if (space.eventRsvpMode === "auto") await autoRsvp(tx, event, members.map((m) => m.id));
  }
  const pending = await tx
    .update(eventInvitations)
    .set({ notifiedAt: new Date() })
    .where(and(eq(eventInvitations.eventId, postId), isNull(eventInvitations.notifiedAt)))
    .returning({ actorId: eventInvitations.actorId });
  if (!later) {
    const [post] = await tx.select({ title: posts.title }).from(posts).where(eq(posts.id, postId));
    const count = event.seriesId ? (await tx.select({ n: sql<number>`count(*)::int` }).from(events).where(eq(events.seriesId, event.seriesId)))[0]!.n : 1;
    await notify(tx, {
      recipientIds: pending.map((p) => p.actorId),
      actorId: await eventVoice(tx, postId),
      type: "event.invited",
      subjectType: "event",
      subjectId: postId,
      spaceId: space.id,
      data: { ...(await eventNotificationData(tx, post?.title ?? null, event)), going: space.eventRsvpMode === "auto", occurrences: count },
    });
  }
  return later || space.eventRsvpMode !== "self" ? ("quiet" as const) : ("announce" as const);
}

/** Auto-RSVP: the given members are marked going (in order) while seats last; people who already answered keep their answer. */
async function autoRsvp(tx: Tx, event: EventRow, actorIds: string[]) {
  if (actorIds.length === 0) return;
  const seats = (await lockForSeats(tx, event.postId))!;
  const answered = new Set((await tx.select({ id: eventRsvps.actorId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, event.postId), inArray(eventRsvps.actorId, actorIds)))).map((r) => r.id));
  const free = seats.event.capacity === null ? actorIds.length : Math.max(0, seats.event.capacity - seats.going);
  // Nobody is signed up for an event their own block closes to them.
  const closed = await closedEvents(tx, actorIds.map((readerId) => ({ readerId, eventId: event.postId })));
  const take = actorIds.filter((id) => !answered.has(id) && !closed.has(`${id}:${event.postId}`)).slice(0, free);
  if (take.length) await tx.insert(eventRsvps).values(take.map((actorId) => ({ eventId: event.postId, actorId, status: "going" as const, auto: true }))).onConflictDoNothing();
}

/**
 * Brings one member's invitations to a space's upcoming events in line with their membership. Joined (and active):
 * invited to every upcoming published event when the space is in `auto` or `invited` mode, with one notification
 * per event or series. Left, removed or no longer active: their space invitations and their RSVPs are withdrawn, and
 * the seats they free go to the waitlist. Hosts and people invited by hand keep their RSVPs while they can still see
 * the space: a seat its holder cannot open could never be given up. Idempotent; it looks
 * at the current state, so outbox events may arrive in any order.
 */
export async function syncEventMembership(db: Db, spaceId: string, actorId: string, now = new Date()) {
  const [space] = await db.select().from(spaces).where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  if (!space || space.type !== "events") return { invited: 0, withdrawn: 0 };
  const [actor] = await db.select().from(actors).where(eq(actors.id, actorId));
  const [membership] = await db.select().from(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.actorId, actorId)));
  const stays = !!membership && actor?.status === "active";
  const upcoming = await db
    .select({ event: events, title: posts.title })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .where(and(eq(events.spaceId, spaceId), gt(events.endsAt, now), live))
    .orderBy(asc(events.startsAt));
  if (upcoming.length === 0) return { invited: 0, withdrawn: 0 };
  const ids = upcoming.map((u) => u.event.postId);
  return db.transaction(async (tx) => {
    if (stays) {
      if (space.eventRsvpMode === "self") return { invited: 0, withdrawn: 0 };
      const added = await tx
        .insert(eventInvitations)
        .values(ids.map((eventId) => ({ eventId, actorId, source: "space" as const, notifiedAt: now })))
        .onConflictDoNothing()
        .returning({ eventId: eventInvitations.eventId });
      const fresh = new Set(added.map((a) => a.eventId));
      const seen = new Set<string>();
      for (const { event, title } of upcoming) {
        if (!fresh.has(event.postId)) continue;
        if (space.eventRsvpMode === "auto") await autoRsvp(tx, event, [actorId]);
        // One notification per single event, and per series (its next occurrence).
        const key = event.seriesId ?? event.postId;
        if (seen.has(key)) continue;
        seen.add(key);
        await notify(tx, {
          recipientIds: [actorId],
          actorId: await eventVoice(tx, event.postId),
          type: "event.invited",
          subjectType: "event",
          subjectId: event.postId,
          spaceId,
          data: { ...(await eventNotificationData(tx, title, event)), going: space.eventRsvpMode === "auto" },
        });
      }
      return { invited: fresh.size, withdrawn: 0 };
    }
    // Admins and moderators may RSVP without being members; they keep their RSVPs while active.
    const staff = actor?.status === "active" && (actor.role === "admin" || actor.role === "moderator");
    const canSee = actor?.status === "active" && (space.visibility === "open" || staff);
    const keep = new Set(
      canSee
        ? [
            ...(await tx.select({ id: eventHosts.eventId }).from(eventHosts).where(and(eq(eventHosts.actorId, actorId), inArray(eventHosts.eventId, ids)))).map((r) => r.id),
            ...(await tx.select({ id: eventInvitations.eventId }).from(eventInvitations).where(and(eq(eventInvitations.actorId, actorId), eq(eventInvitations.source, "manual"), inArray(eventInvitations.eventId, ids)))).map((r) => r.id),
          ]
        : [],
    );
    const withdrawable = ids.filter((id) => !keep.has(id));
    const invitations = await tx
      .delete(eventInvitations)
      .where(and(eq(eventInvitations.actorId, actorId), eq(eventInvitations.source, "space"), inArray(eventInvitations.eventId, ids)))
      .returning({ eventId: eventInvitations.eventId });
    const rsvps =
      withdrawable.length && !staff
        ? await tx.delete(eventRsvps).where(and(eq(eventRsvps.actorId, actorId), inArray(eventRsvps.eventId, withdrawable))).returning({ eventId: eventRsvps.eventId, status: eventRsvps.status })
        : [];
    for (const r of rsvps) if (r.status === "going") await promoteWaitlist(tx, r.eventId, space.communityId);
    return { invited: 0, withdrawn: invitations.length + rsvps.length };
  });
}

/**
 * A sweep over every event space (or one), for anything the outbox missed: members of `auto` / `invited` spaces
 * without an invitation to an upcoming published event, and invitations or RSVPs of people who are no longer
 * active members. Each pair found is fixed with `syncEventMembership`.
 */
export async function reconcileEventInvitations(db: Db, opts: { spaceId?: string; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const upcoming = and(gt(events.endsAt, now), live, isNull(spaces.deletedAt), opts.spaceId ? eq(events.spaceId, opts.spaceId) : undefined);
  const missing = await db
    .selectDistinct({ spaceId: events.spaceId, actorId: spaceMembers.actorId })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .innerJoin(spaces, eq(spaces.id, events.spaceId))
    .innerJoin(spaceMembers, eq(spaceMembers.spaceId, events.spaceId))
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(
      and(
        upcoming,
        ne(spaces.eventRsvpMode, "self"),
        eq(actors.status, "active"),
        notExists(db.select({ x: sql`1` }).from(eventInvitations).where(and(eq(eventInvitations.eventId, events.postId), eq(eventInvitations.actorId, spaceMembers.actorId)))),
      ),
    );
  const notMember = (actorCol: typeof eventInvitations.actorId | typeof eventRsvps.actorId) =>
    and(notInArray(actors.role, ["admin", "moderator"]), notExists(db.select({ x: sql`1` }).from(spaceMembers).where(and(eq(spaceMembers.spaceId, events.spaceId), eq(spaceMembers.actorId, actorCol)))));
  const gone = or(eq(actors.status, "banned"), eq(actors.status, "deactivated"));
  const outsiders = (actorCol: typeof eventInvitations.actorId | typeof eventRsvps.actorId) => and(upcoming, or(gone, notMember(actorCol)));
  // An RSVP a host or a hand-picked guest keeps: only in a space they can still see (`syncEventMembership`).
  const kept = or(
    exists(db.select({ x: sql`1` }).from(eventHosts).where(and(eq(eventHosts.eventId, events.postId), eq(eventHosts.actorId, eventRsvps.actorId)))),
    exists(db.select({ x: sql`1` }).from(eventInvitations).where(and(eq(eventInvitations.eventId, events.postId), eq(eventInvitations.actorId, eventRsvps.actorId), eq(eventInvitations.source, "manual")))),
  )!;
  const [staleInvites, staleRsvps] = await Promise.all([
    db
      .selectDistinct({ spaceId: events.spaceId, actorId: eventInvitations.actorId })
      .from(eventInvitations)
      .innerJoin(events, eq(events.postId, eventInvitations.eventId))
      .innerJoin(posts, eq(posts.id, events.postId))
      .innerJoin(spaces, eq(spaces.id, events.spaceId))
      .innerJoin(actors, eq(actors.id, eventInvitations.actorId))
      .where(and(eq(eventInvitations.source, "space"), outsiders(eventInvitations.actorId))),
    db
      .selectDistinct({ spaceId: events.spaceId, actorId: eventRsvps.actorId })
      .from(eventRsvps)
      .innerJoin(events, eq(events.postId, eventRsvps.eventId))
      .innerJoin(posts, eq(posts.id, events.postId))
      .innerJoin(spaces, eq(spaces.id, events.spaceId))
      .innerJoin(actors, eq(actors.id, eventRsvps.actorId))
      .where(and(outsiders(eventRsvps.actorId), or(gone, ne(spaces.visibility, "open"), not(kept)))),
  ]);
  const pairs = new Map([...missing, ...staleInvites, ...staleRsvps].map((p) => [`${p.spaceId}:${p.actorId}`, p]));
  let fixed = 0;
  for (const p of pairs.values()) {
    const r = await syncEventMembership(db, p.spaceId, p.actorId, now);
    if (r.invited || r.withdrawn) fixed++;
  }
  return fixed;
}

/** Re-applies invitations after a space's RSVP mode changes (called by space settings). */
export async function applyEventRsvpMode(db: Db, spaceId: string) {
  return reconcileEventInvitations(db, { spaceId });
}

// --- Reminders -----------------------------------------------------------------------------------

export async function listReminders(ctx: Ctx, eventId: string) {
  const { event, post } = await loadEvent(ctx, eventId);
  await assertReminderEditor(ctx, event, post);
  return { items: await presentReminders(ctx, event, post) };
}

/** Adds a reminder or recap. An agent adding one is its sender ("Sent by X"); hosts may pick a host or an agent as sender. */
export async function createReminder(ctx: Ctx, input: ReminderInput & { eventId: string }) {
  const { event, post } = await loadEvent(ctx, input.eventId);
  await assertReminderEditor(ctx, event, post);
  checkReminder(input);
  const senderId = ctx.viewer.kind === "agent" ? ctx.viewer.id : await checkSender(ctx, input.senderId, (await visibleHostIds(ctx, [post])).get(post.id)!);
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(eventReminders)
      .values({
        eventId: event.postId,
        subject: input.subject.trim(),
        body: input.body.trim(),
        anchor: input.anchor ?? "start",
        offsetMinutes: input.offsetMinutes,
        audience: input.audience ?? "going",
        senderId,
        createdById: ctx.viewer.id,
      })
      .returning();
    await audit(ctx, tx, "events.reminders.create", "event_reminder", row!.id, { eventId: event.postId, spaceId: event.spaceId, senderId });
  });
  return { items: await presentReminders(ctx, event, post) };
}

async function loadReminder(ctx: Ctx, reminderId: string) {
  const [row] = await ctx.db.select().from(eventReminders).where(eq(eventReminders.id, reminderId));
  if (!row) throw new DomainError("NOT_FOUND", "Reminder not found", "REMINDER_NOT_FOUND");
  const { event, post } = await loadEvent(ctx, row.eventId);
  await assertReminderEditor(ctx, event, post);
  return { reminder: row, event, post };
}

export async function updateReminder(ctx: Ctx, input: Partial<ReminderInput> & { reminderId: string }) {
  const { reminder, event, post } = await loadReminder(ctx, input.reminderId);
  const next = { ...reminder, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as typeof reminder & ReminderInput;
  checkReminder(next);
  const senderId =
    input.senderId === undefined ? undefined : ctx.viewer.kind === "agent" ? ctx.viewer.id : await checkSender(ctx, input.senderId, (await visibleHostIds(ctx, [post])).get(post.id)!);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(eventReminders)
      .set({ subject: input.subject?.trim(), body: input.body?.trim(), anchor: input.anchor, offsetMinutes: input.offsetMinutes, audience: input.audience, senderId, updatedById: ctx.viewer.id })
      .where(eq(eventReminders.id, reminder.id));
    const { reminderId: _, ...changed } = input;
    await audit(ctx, tx, "events.reminders.update", "event_reminder", reminder.id, { eventId: event.postId, spaceId: event.spaceId, changed: Object.keys(changed) });
  });
  return { items: await presentReminders(ctx, event, post) };
}

export async function deleteReminder(ctx: Ctx, reminderId: string) {
  const { reminder, event, post } = await loadReminder(ctx, reminderId);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(eventReminders).where(eq(eventReminders.id, reminder.id));
    await audit(ctx, tx, "events.reminders.delete", "event_reminder", reminder.id, { eventId: event.postId, spaceId: event.spaceId });
  });
  return { items: await presentReminders(ctx, event, post) };
}

/**
 * Run by the worker: sends reminders whose time has come, once per reminder, recipient and send time (moving the
 * event sends them again for the new time). Variables are filled in each member's own time zone (the event's when
 * they never told us theirs). Members get a notification (in-app, email, push: event reminders are system
 * notifications); guests get an email.
 */
export async function sendEventReminders(db: Db, opts: { now?: Date; webUrl?: string } = {}) {
  const now = opts.now ?? new Date();
  const sendAt = sql`(case when ${eventReminders.anchor} = 'start' then ${events.startsAt} else ${events.endsAt} end) - make_interval(mins => ${eventReminders.offsetMinutes})`;
  const due = await db
    .select({ reminder: eventReminders, event: events, post: posts, space: spaces })
    .from(eventReminders)
    .innerJoin(events, eq(events.postId, eventReminders.eventId))
    .innerJoin(posts, eq(posts.id, events.postId))
    .innerJoin(spaces, eq(spaces.id, events.spaceId))
    .where(and(live, isNull(spaces.deletedAt), sql`${sendAt} <= ${now.toISOString()}::timestamptz`, sql`${sendAt} > ${new Date(now.getTime() - REMINDER_GRACE).toISOString()}::timestamptz`));
  let sent = 0;
  for (const { reminder, event, post, space } of due) {
    const at = reminderSendAt(event, reminder);
    const statuses: RsvpStatus[] = reminder.audience === "going" ? ["going"] : reminder.audience === "not_going" ? ["not_going"] : ["going", "waitlist", "not_going"];
    const [rsvped, invited, guests] = await Promise.all([
      db.select({ id: eventRsvps.actorId }).from(eventRsvps).where(and(eq(eventRsvps.eventId, event.postId), inArray(eventRsvps.status, statuses))),
      reminder.audience === "invited" ? db.select({ id: eventInvitations.actorId }).from(eventInvitations).where(and(eq(eventInvitations.eventId, event.postId), sql`${eventInvitations.notifiedAt} is not null`)) : [],
      reminder.audience === "not_going" ? [] : db.select().from(eventGuests).where(and(eq(eventGuests.eventId, event.postId), inArray(eventGuests.status, reminder.audience === "going" ? ["going"] : ["going", "waitlist"]))),
    ]);
    const memberIds = [...new Set([...rsvped, ...invited].map((r) => r.id))];
    const people = memberIds.length
      ? await db.select({ id: actors.id, displayName: actors.displayName, timezone: actors.timezone, status: actors.status }).from(actors).where(inArray(actors.id, memberIds))
      : [];
    const active = people.filter((p) => p.status === "active");
    const languages = await actorLanguages(db, active.map((p) => p.id));
    const [sender] = await db.select({ id: actors.id, kind: actors.kind, displayName: actors.displayName }).from(actors).where(eq(actors.id, reminder.senderId));
    const link = absoluteWebLink(opts.webUrl, `/events/${event.postId}`) ?? "";
    const title = post.title ?? previewText(post.bodyText).slice(0, 60);
    await db.transaction(async (tx) => {
      const claimed = [...active.map((p) => p.id), ...guests.map((g) => g.id)];
      if (claimed.length === 0) return;
      const fresh = new Set(
        (
          await tx
            .insert(eventReminderDeliveries)
            .values(claimed.map((recipientId) => ({ reminderId: reminder.id, recipientId, sendAt: at })))
            .onConflictDoNothing()
            .returning({ id: eventReminderDeliveries.recipientId })
        ).map((r) => r.id),
      );
      for (const p of active) {
        if (!fresh.has(p.id)) continue;
        const tz = p.timezone && isTimeZone(p.timezone) ? p.timezone : event.timezone;
        const locale = languages.get(p.id) ?? "en";
        const vars = { name: p.displayName, title, startsAt: event.startsAt, endsAt: event.endsAt, timezone: tz, location: locationText(event, true, locale), link, locale };
        await notify(tx, {
          recipientIds: [p.id],
          actorId: reminder.senderId,
          type: "event.reminder",
          subjectType: "event",
          subjectId: event.postId,
          spaceId: space.id,
          data: {
            subject: renderReminder(reminder.subject, vars),
            body: renderReminder(reminder.body, vars),
            reminderId: reminder.id,
            // Sent by an agent: labelled "Sent by X" wherever it is shown.
            sentBy: sender?.kind === "agent" ? sender.displayName : null,
          },
        });
        sent++;
      }
      const freshGuests = guests.filter((g) => fresh.has(g.id));
      if (freshGuests.length) {
        await tx.insert(outboxEvents).values({
          type: "events.guest_email",
          payload: {
            communityId: space.communityId,
            actorId: reminder.senderId,
            subjectType: "event",
            subjectId: event.postId,
            guestIds: freshGuests.map((g) => g.id),
            kind: "reminder",
            reminderId: reminder.id,
          },
        });
        sent += freshGuests.length;
      }
    });
  }
  return sent;
}

// --- Public RSVP (visitors) ----------------------------------------------------------------------

export class RateLimitedError extends Error {}

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

async function loadPublicEvent(db: Db, eventId: string) {
  if (!isUuid(eventId)) throw new DomainError("NOT_FOUND", "Event not found", "EVENT_NOT_FOUND");
  const [row] = await db
    .select({ event: events, post: posts, space: spaces })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .innerJoin(spaces, eq(spaces.id, events.spaceId))
    .where(and(eq(events.postId, eventId), live, isNull(spaces.deletedAt)));
  // Only events whose hosts turned public RSVP on exist here; secret spaces never.
  if (!row || !row.event.publicRsvp || row.space.visibility === "secret") throw new DomainError("NOT_FOUND", "Event not found", "EVENT_NOT_FOUND");
  return row;
}

/** What the public RSVP page shows: no comments, no attendee names, no meeting link (guests get it by email once going). */
export async function publicEvent(db: Db, eventId: string) {
  const { event, post, space } = await loadPublicEvent(db, eventId);
  const counts = (await rsvpCounts(db, [eventId])).get(eventId)!;
  // Visitors moderate nothing: a hidden author is hidden from all of them.
  const hostRows = await db
    .select({ name: actors.displayName })
    .from(eventHosts)
    .innerJoin(actors, eq(actors.id, eventHosts.actorId))
    .where(and(eq(eventHosts.eventId, eventId), post.authorHidden ? ne(eventHosts.actorId, post.authorId) : undefined));
  const [community] = await db.select({ name: schema.communities.name }).from(schema.communities).where(eq(schema.communities.id, space.communityId));
  return {
    id: event.postId,
    communityName: community?.name ?? "",
    title: post.title ?? "",
    description: previewText(post.bodyText),
    coverUrl: post.coverUrl,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    location: { type: event.locationType, address: event.address },
    hosts: hostRows.map((h) => h.name),
    capacity: event.capacity,
    goingCount: counts.going,
    full: event.capacity !== null && counts.going >= event.capacity,
    ended: event.endsAt < new Date(),
  };
}

const sourceHash = (source: string) => new Bun.CryptoHasher("sha256").update(`event-rsvp:${source}`).digest("hex");

/**
 * A visitor RSVPs with a name and an email (free events with public RSVP on). At most `PUBLIC_RSVP_LIMIT` per
 * source address per hour; one per email per event (a repeat answers with the existing RSVP). Full events put the
 * guest on the waitlist. The confirmation email (with a cancel link) is sent by the worker.
 */
export async function publicRsvp(db: Db, input: { eventId: string; name: string; email: string; source: string }) {
  const { event, space } = await loadPublicEvent(db, input.eventId);
  if (event.endsAt < new Date()) throw new DomainError("BAD_REQUEST", "This event has ended", "EVENT_HAS_ENDED");
  const hash = sourceHash(input.source);
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(eventGuests)
    .where(and(eq(eventGuests.sourceHash, hash), gt(eventGuests.createdAt, new Date(Date.now() - 60 * MINUTE))));
  if ((recent?.n ?? 0) >= PUBLIC_RSVP_LIMIT) throw new RateLimitedError("Too many RSVPs from this address; try again later");
  const email = input.email.trim();
  const [existing] = await db.select().from(eventGuests).where(and(eq(eventGuests.eventId, event.postId), sql`lower(${eventGuests.email}) = lower(${email})`));
  if (existing && existing.status !== "not_going") return { status: existing.status };
  const voice = await eventVoice(db, event.postId);
  return db.transaction(async (tx) => {
    const seats = (await lockForSeats(tx, event.postId))!;
    const status: RsvpStatus = seats.event.capacity !== null && seats.going >= seats.event.capacity ? "waitlist" : "going";
    const token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
    const [guest] = existing
      ? await tx.update(eventGuests).set({ status, name: input.name.trim(), respondedAt: new Date() }).where(eq(eventGuests.id, existing.id)).returning()
      : await tx.insert(eventGuests).values({ eventId: event.postId, name: input.name.trim(), email, status, token, sourceHash: hash }).returning();
    await emailGuests(tx, space.communityId, voice, event.postId, [guest!.id], status === "going" ? "confirmed" : "waitlisted");
    return { status };
  });
}

/** The guest's cancel link: gives up the seat (the waitlist moves up). */
export async function cancelGuestRsvp(db: Db, token: string) {
  const [guest] = await db.select().from(eventGuests).where(eq(eventGuests.token, token));
  if (!guest) throw new DomainError("NOT_FOUND", "This link is not valid", "LINK_NOT_VALID");
  const [space] = await db.select({ communityId: spaces.communityId }).from(spaces).innerJoin(events, eq(events.spaceId, spaces.id)).where(eq(events.postId, guest.eventId));
  await db.transaction(async (tx) => {
    await tx.update(eventGuests).set({ status: "not_going", respondedAt: new Date() }).where(eq(eventGuests.id, guest.id));
    if (guest.status === "going") await promoteWaitlist(tx, guest.eventId, space!.communityId);
  });
  return { ok: true as const };
}

const GUEST_SUBJECTS: Record<GuestEmailKind, MessageDescriptor> = {
  confirmed: /* i18n */ { id: "Registration confirmed" },
  waitlisted: /* i18n */ { id: "Event full, you are on the waitlist" },
  promoted: /* i18n */ { id: "You are registered for the event", comment: "A guest moved from the waitlist to going" },
  updated: /* i18n */ { id: "Event time or location changed" },
  canceled: /* i18n */ { id: "Event canceled" },
};

/** Sends the emails of one `events.guest_email` outbox event. */
export async function sendGuestEmails(db: Db, deps: DeliveryDeps, payload: { eventId: string; guestIds: string[]; kind: GuestEmailKind | "reminder"; reminderId?: string }) {
  if (!deps.sendEmail || payload.guestIds.length === 0) return 0;
  const [row] = await db.select({ event: events, post: posts }).from(events).innerJoin(posts, eq(posts.id, events.postId)).where(eq(events.postId, payload.eventId));
  if (!row) return 0;
  const { event, post } = row;
  const [space] = await db.select({ communityId: spaces.communityId }).from(spaces).where(eq(spaces.id, event.spaceId));
  // Guests are not members: they read the community's default language.
  const language = await communityLanguage(db, space?.communityId);
  const fallbackReminder = defaultReminder(language);
  const guests = await db.select().from(eventGuests).where(inArray(eventGuests.id, payload.guestIds));
  const [reminder] = payload.reminderId ? await db.select().from(eventReminders).where(eq(eventReminders.id, payload.reminderId)) : [];
  const title = post.title ?? untitledEvent(language);
  let n = 0;
  for (const g of guests) {
    const going = g.status === "going";
    const where = locationText(event, going, language);
    const link = absoluteWebLink(deps.webUrl, `/e/${event.postId}`);
    const vars = { name: g.name, title, startsAt: event.startsAt, endsAt: event.endsAt, timezone: event.timezone, location: where, link: link ?? "", locale: language };
    const status = payload.kind === "reminder" ? "" : translate(language, GUEST_SUBJECTS[payload.kind]);
    const subject = payload.kind === "reminder" ? renderReminder(reminder?.subject ?? fallbackReminder.subject, vars) : translate(language, /* i18n */ { id: "{status}: {event}", comment: "Guest email subject, e.g. 'Registration confirmed: Book club'" }, { status, event: title });
    const lines =
      payload.kind === "reminder"
        ? [renderReminder(reminder?.body ?? fallbackReminder.body, vars)]
        : [
            translate(language, /* i18n */ { id: "Hello {name},", comment: "Greeting at the top of an email" }, { name: g.name }),
            "",
            translate(language, /* i18n */ { id: "{status}.", comment: "A guest email's news as a sentence, e.g. 'Registration confirmed.'" }, { status }),
            "",
            title,
            translate(language, /* i18n */ { id: "Time: {time}" }, { time: formatEventTime(event.startsAt, event.timezone, { withZone: true, locale: language }) }),
            translate(language, /* i18n */ { id: "Location: {location}" }, { location: where }),
          ];
    const cancelUrl = absoluteWebLink(deps.webUrl, `/e/${event.postId}?cancel=${g.token}`);
    const text = payload.kind === "canceled" ? lines : [...(link ? withActionLink(lines.join("\n"), translate(language, /* i18n */ { id: "Event page", comment: "Email button" }), link, language) : lines), ...(cancelUrl ? [translate(language, /* i18n */ { id: "Cancel registration: {link}" }, { link: cancelUrl })] : [])];
    await deps.sendEmail({ to: g.email, language, communityId: space?.communityId, subject, text: text.join("\n") });
    n++;
  }
  return n;
}

/** Outbox handlers: invitations follow space membership (any order, idempotent) and guest emails. */
export function eventEventHandlers(deps: DeliveryDeps = {}): EventHandlers {
  const sync = async (e: { subjectId: string; actorId: string }, { db }: { db: Db }) => {
    await syncEventMembership(db, e.subjectId, e.actorId);
  };
  return {
    "events.member_joined": [sync],
    "events.member_left": [sync],
    "events.guest_email": [
      async (e, { db }) => {
        await sendGuestEmails(db, deps, {
          eventId: e.subjectId,
          guestIds: Array.isArray(e.payload.guestIds) ? (e.payload.guestIds as string[]) : [],
          kind: e.payload.kind as GuestEmailKind | "reminder",
          reminderId: typeof e.payload.reminderId === "string" ? e.payload.reminderId : undefined,
        });
      },
    ],
  };
}

// --- Calendars -----------------------------------------------------------------------------------

function calendarEntry(event: EventRow, post: PostRow, withUrl: boolean, webUrl: string | undefined, language: EmailLanguage, closed = false): CalendarEntry {
  const link = absoluteWebLink(webUrl, `/events/${event.postId}`);
  return {
    id: event.postId,
    title: post.title ?? previewText(post.bodyText).slice(0, 60),
    description: [closed ? "" : previewText(post.bodyText).slice(0, 2000), link].filter(Boolean).join("\n\n").trim(),
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    location: locationText(event, withUrl && !closed, language),
    url: link ?? null,
    updatedAt: event.updatedAt > post.updatedAt ? event.updatedAt : post.updatedAt,
  };
}

/** One event as an .ics file (the "add to calendar" download). */
export async function eventIcs(ctx: Ctx, eventId: string) {
  const ev = await getEvent(ctx, eventId);
  const { event, post } = await loadEvent(ctx, eventId);
  return { filename: `event-${eventId.slice(-8)}.ics`, content: toICalendar([calendarEntry(event, post, !!ev.location.url, ctx.webUrl, await viewerLanguage(ctx))], { name: ev.title }) };
}

/** The member's secret calendar token (created on first use). */
export async function calendarTokenOf(conn: Conn, actorId: string) {
  const [row] = await conn.select().from(calendarTokens).where(eq(calendarTokens.actorId, actorId));
  if (row) return row.token;
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
  await conn.insert(calendarTokens).values({ actorId, token }).onConflictDoNothing();
  const [saved] = await conn.select().from(calendarTokens).where(eq(calendarTokens.actorId, actorId));
  return saved!.token;
}

/**
 * Subscription URLs (paths on the API): the member's own calendar (events they are going to, waiting for, invited
 * to or hosting) and one per event space they can read. Whoever has the URL sees what the member sees, so it can be
 * reset, which ends every old subscription.
 */
export async function calendarFeeds(ctx: Ctx) {
  assertScope(ctx, "events.read");
  const token = await calendarTokenOf(ctx.db, ctx.viewer.id);
  const all = await ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji })
    .from(spaces)
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), eq(spaces.type, "events"), isNull(spaces.deletedAt)))
    .orderBy(asc(spaces.position));
  const visible = await viewableSpaceIds(ctx, all.map((s) => s.id));
  return {
    personal: `/api/public/calendar/${token}.ics`,
    spaces: all.filter((s) => visible.has(s.id)).map((s) => ({ spaceId: s.id, name: s.name, emoji: s.emoji, path: `/api/public/calendar/${token}.ics?space=${s.id}` })),
  };
}

export async function resetCalendarToken(ctx: Ctx) {
  assertScope(ctx, "events.read");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(calendarTokens).where(eq(calendarTokens.actorId, ctx.viewer.id));
    await audit(ctx, tx, "events.resetCalendarToken", "actor", ctx.viewer.id);
  });
  return calendarFeeds(ctx);
}

/**
 * The iCalendar feed behind a token, evaluated as the member right now: events from the last 30 days on, in spaces
 * they can still read. Leaving a space or losing an invitation removes its events from their calendar.
 */
/** A signed link for one actor and event, independent of their calendar subscription. */
export function eventCalendarToken(secret: string, actorId: string, eventId: string) {
  return signedToken(secret, "event-calendar", `${actorId}.${eventId}`);
}

/** Verify a single-event calendar link. */
export function readEventCalendarToken(secret: string, token: string) {
  const payload = readSignedToken(secret, "event-calendar", token.replace(/\.ics$/, ""));
  const parts = payload?.split(".");
  if (!parts || parts.length !== 2 || !isUuid(parts[0]!) || !isUuid(parts[1]!)) return null;
  return { actorId: parts[0]!, eventId: parts[1]! };
}

export async function calendarFeedIcs(db: Db, input: ({ token: string } | { actorId: string }) & { spaceId?: string; eventId?: string; webUrl?: string }) {
  if (input.spaceId && !isUuid(input.spaceId)) throw new DomainError("NOT_FOUND", "Calendar not found", "CALENDAR_NOT_FOUND");
  if (input.eventId && !isUuid(input.eventId)) throw new DomainError("NOT_FOUND", "Calendar not found", "CALENDAR_NOT_FOUND");
  const [actor] = "actorId" in input
    ? await db.select().from(actors).where(eq(actors.id, input.actorId))
    : await db.select({ actor: actors }).from(calendarTokens).innerJoin(actors, eq(actors.id, calendarTokens.actorId)).where(eq(calendarTokens.token, input.token.replace(/\.ics$/, ""))).then((rows) => rows.map((row) => row.actor));
  if (!actor || actor.status !== "active") throw new DomainError("NOT_FOUND", "Calendar not found", "CALENDAR_NOT_FOUND");
  const ctx: Ctx = { db, viewer: { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role }, webUrl: input.webUrl };
  const since = new Date(Date.now() - 30 * DAY);
  const mine = or(
    placesOf(db, actor.id),
    inArray(events.postId, db.select({ id: eventInvitations.eventId }).from(eventInvitations).where(and(eq(eventInvitations.actorId, actor.id), sql`${eventInvitations.notifiedAt} is not null`))),
    inArray(events.postId, db.select({ id: eventHosts.eventId }).from(eventHosts).where(eq(eventHosts.actorId, actor.id))),
  );
  const rows = await db
    .select({ event: events, post: posts, space: spaces })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .innerJoin(spaces, eq(spaces.id, events.spaceId))
    .where(
      and(
        live,
        isNull(spaces.deletedAt),
        eq(spaces.communityId, actor.communityId),
        // One event ("add to calendar"): any event the member can read, past ones included.
        input.eventId ? eq(events.postId, input.eventId) : gte(events.endsAt, since),
        input.eventId ? undefined : input.spaceId ? eq(events.spaceId, input.spaceId) : mine,
        // A space's feed is for browsing; my own calendar, and one event of it, keep the places I hold.
        input.spaceId ? postNotBlockedByViewer(ctx) : or(postNotBlockedByViewer(ctx), placesOf(db, actor.id)),
      ),
    )
    .orderBy(asc(events.startsAt))
    .limit(1000);
  const visible = await viewableSpaceIds(ctx, rows.map((r) => r.event.spaceId));
  if (input.spaceId && !visible.has(input.spaceId)) throw new DomainError("NOT_FOUND", "Calendar not found", "CALENDAR_NOT_FOUND");
  if (input.eventId && !rows.some((r) => visible.has(r.event.spaceId))) throw new DomainError("NOT_FOUND", "Calendar not found", "CALENDAR_NOT_FOUND");
  const ids = rows.map((r) => r.event.postId);
  const [going, hosting] = await Promise.all([
    ids.length ? db.select({ id: eventRsvps.eventId }).from(eventRsvps).where(and(eq(eventRsvps.actorId, actor.id), eq(eventRsvps.status, "going"), inArray(eventRsvps.eventId, ids))) : [],
    ids.length ? db.select({ id: eventHosts.eventId }).from(eventHosts).where(and(eq(eventHosts.actorId, actor.id), inArray(eventHosts.eventId, ids))) : [],
  ]);
  const seesUrl = new Set([...going, ...hosting].map((r) => r.id));
  const staff = actor.role === "admin" || actor.role === "moderator";
  const [community] = await db.select({ name: schema.communities.name }).from(schema.communities).where(eq(schema.communities.id, actor.communityId));
  const spaceName = input.spaceId ? rows[0]?.space.name : null;
  const language = await viewerLanguage(ctx);
  const communityName = community?.name ?? "";
  const closed = await closedEvents(db, ids.map((eventId) => ({ readerId: actor.id, eventId })));
  return toICalendar(
    rows.filter((r) => visible.has(r.event.spaceId)).map((r) => calendarEntry(r.event, r.post, staff || seesUrl.has(r.event.postId), input.webUrl, language, closed.has(`${actor.id}:${r.event.postId}`))),
    {
      name: input.eventId
        ? (rows[0]?.post.title ?? `${communityName} · ${untitledEvent(language)}`)
        : spaceName
          ? `${communityName} · ${spaceName}`
          : `${communityName} · ${translate(language, /* i18n */ { id: "My events", comment: "Name of a member's calendar feed" })}`,
    },
  );
}

// --- Digest --------------------------------------------------------------------------------------

/** Upcoming published events (next 14 days) in the given spaces, soonest first, for the weekly digest. */
export async function upcomingEventsForDigest(db: Db, memberId: string, spaceIds: string[], now: Date, limit = 5) {
  if (spaceIds.length === 0) return [];
  const [me] = await db.select().from(actors).where(eq(actors.id, memberId));
  if (!me) return [];
  const rows = await db
    .select({ event: events, post: posts })
    .from(events)
    .innerJoin(posts, eq(posts.id, events.postId))
    .where(and(inArray(events.spaceId, spaceIds), live, eq(posts.excludeFromFeed, false), gte(events.startsAt, now), lt(events.startsAt, new Date(now.getTime() + 14 * DAY)), postNotBlockedByViewer({ db, viewer: { id: me.id, communityId: me.communityId, kind: me.kind, role: me.role } })))
    .orderBy(asc(events.startsAt))
    .limit(limit);
  const ids = rows.map((r) => r.event.postId);
  const [counts, mine] = await Promise.all([
    rsvpCounts(db, ids),
    ids.length ? db.select().from(eventRsvps).where(and(eq(eventRsvps.actorId, memberId), inArray(eventRsvps.eventId, ids))) : [],
  ]);
  const language = (await actorLanguages(db, [memberId])).get(memberId) ?? "en";
  const rsvpOf = new Map(mine.map((r) => [r.eventId, r.status]));
  return rows.map(({ event, post }) => {
    const tz = me.timezone && isTimeZone(me.timezone) ? me.timezone : event.timezone;
    return {
      id: event.postId,
      title: post.title ?? previewText(post.bodyText).slice(0, 60),
      spaceId: event.spaceId,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      timezone: event.timezone,
      /** The start in the member's time zone and language, e.g. "Sat, Oct 17 at 8:00 PM (GMT+8)". */
      when: formatEventTime(event.startsAt, tz, { withZone: true, locale: language }),
      goingCount: counts.get(event.postId)?.going ?? 0,
      rsvp: rsvpOf.get(event.postId) ?? null,
    };
  });
}

// --- Member time zone ----------------------------------------------------------------------------

/** The member's time zone (the apps report the device's), used for event times and reminders. */
export async function setMyTimezone(ctx: Ctx, timezone: string) {
  if (!isTimeZone(timezone)) throw new DomainError("BAD_REQUEST", "Unknown time zone", "UNKNOWN_TIME_ZONE");
  // A zone the member picked in their settings wins over what the device reports.
  const [kept] = await ctx.db
    .update(actors)
    .set({ timezone: sql`case when ${actors.timezoneManual} then ${actors.timezone} else ${timezone} end` })
    .where(eq(actors.id, ctx.viewer.id))
    .returning({ timezone: actors.timezone });
  return { timezone: kept?.timezone ?? timezone };
}
