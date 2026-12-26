import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import {
  NOTIFICATION_FILTERS,
  NOTIFICATION_TABS,
  NOTIFICATION_TYPES,
  notificationFilterOf,
  notificationFilterTypes,
  notificationTypeInfo,
  type NotificationCategory,
  type NotificationFilter,
  type NotificationTab,
} from "@terminus/contract/notification-types";
import { previewText } from "@terminus/contract/richtext";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage } from "./email-language";
import { assertScope, viewableSpaceIds } from "./permissions";
import { loadActorSummaries } from "./actors";
import { readableMessageIds } from "./chat";
import { blockedByViewer, closedEvents, silencedByBlocks } from "./blocks";
import { namingHiddenAuthor, withoutActor } from "./post-privacy";

const { chatMessages, comments, notifications, posts } = schema;

type NotificationRow = typeof notifications.$inferSelect;

/**
 * The space of each notification about content (a post or comment, or a reaction to either).
 * Space-level notifications (join requests and decisions) are about access itself and are always shown.
 */
async function subjectSpaces(ctx: Ctx, rows: NotificationRow[]) {
  const ids = (type: string) => rows.filter((n) => n.subjectType === type).map((n) => n.subjectId);
  const postIds = ids("post");
  const commentIds = ids("comment");
  const [postRows, commentRows] = await Promise.all([
    postIds.length ? ctx.db.select({ id: posts.id, spaceId: posts.spaceId }).from(posts).where(inArray(posts.id, postIds)) : [],
    commentIds.length
      ? ctx.db
          .select({ id: comments.id, spaceId: posts.spaceId })
          .from(comments)
          .innerJoin(posts, eq(posts.id, comments.postId))
          .where(inArray(comments.id, commentIds))
      : [],
  ]);
  const spaceOf = new Map([...postRows, ...commentRows].map((r) => [r.id, r.spaceId]));
  return spaceOf;
}

/** The in-app rows of a notification-center tab. */
const inTab = (tab: NotificationTab = "all") =>
  and(eq(notifications.inApp, true), tab === "all" ? undefined : inArray(notifications.category, [...NOTIFICATION_TABS[tab]]));

/** The rows under a filter chip (types from the registry; module types show under "All" only). */
const inFilter = (filter: NotificationFilter = "all") => {
  const types = notificationFilterTypes(filter);
  return types ? inArray(notifications.type, types) : undefined;
};

const EXCERPT = 140;
const excerptOf = (text: string) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t ? (t.length > EXCERPT ? `${t.slice(0, EXCERPT)}…` : t) : null;
};

type Preview = { postId: string | null; postTitle: string | null; excerpt: string | null };

/**
 * Inline context for each notification: the post's title, and an excerpt of the comment, message or post it is
 * about. Only rows the viewer may still see reach here; deleted content has no preview.
 */
async function previews(ctx: Ctx, rows: NotificationRow[]) {
  const ids = (...types: string[]) => [...new Set(rows.filter((n) => types.includes(n.subjectType)).map((n) => n.subjectId))];
  const postIds = ids("post", "event");
  const commentIds = ids("comment");
  const messageIds = ids("message");
  const [commentRows, messageRows] = await Promise.all([
    commentIds.length
      ? ctx.db
          .select({ id: comments.id, postId: comments.postId, bodyText: comments.bodyText })
          .from(comments)
          .where(and(inArray(comments.id, commentIds), isNull(comments.deletedAt)))
      : [],
    messageIds.length
      ? ctx.db
          .select({ id: chatMessages.id, bodyText: chatMessages.bodyText })
          .from(chatMessages)
          .where(and(inArray(chatMessages.id, messageIds), isNull(chatMessages.deletedAt)))
      : [],
  ]);
  const allPostIds = [...new Set([...postIds, ...commentRows.map((c) => c.postId)])];
  const postRows = allPostIds.length
    ? await ctx.db
        .select({ id: posts.id, title: posts.title, bodyText: posts.bodyText })
        .from(posts)
        .where(and(inArray(posts.id, allPostIds), isNull(posts.deletedAt)))
    : [];
  const postOf = new Map(postRows.map((p) => [p.id, p]));
  const closed = await closedEventsIn(ctx, rows);
  const out = new Map<string, Preview>();
  // A closed event is named (the reader holds a place there) and not quoted.
  for (const p of postRows) out.set(p.id, { postId: p.id, postTitle: p.title, excerpt: closed.has(`${ctx.viewer.id}:${p.id}`) ? null : excerptOf(previewText(p.bodyText)) });
  for (const c of commentRows) {
    const post = postOf.get(c.postId);
    if (post) out.set(c.id, { postId: post.id, postTitle: post.title, excerpt: excerptOf(previewText(c.bodyText)) });
  }
  for (const m of messageRows) out.set(m.id, { postId: null, postTitle: null, excerpt: excerptOf(m.bodyText) });
  return out;
}

const closedEventsIn = (ctx: Ctx, rows: NotificationRow[]) =>
  closedEvents(ctx.db, rows.filter((n) => n.subjectType === "event").map((n) => ({ readerId: ctx.viewer.id, eventId: n.subjectId })));

/**
 * Of the given notifications, those the viewer may still see: never activity from a space they can no
 * longer read (left, removed, deleted, made secret), nor chat messages from a conversation they left, nor what
 * someone they blocked did. When a post's author is hidden from them, what the author did about it (published it,
 * mentioned them in it) keeps no name and stays whoever they blocked (going away would say who it was), and "someone
 * you follow posted" goes: it says who by being there. About an event a block closes to them, only the rows about a
 * place they hold stay.
 */
export async function visibleNotifications(ctx: Ctx, rows: NotificationRow[]) {
  const secret = await namingHiddenAuthor(ctx, rows);
  const spaceOf = await subjectSpaces(ctx, rows);
  const viewable = await viewableSpaceIds(ctx, [...spaceOf.values(), ...rows.flatMap((n) => (n.spaceId ? [n.spaceId] : []))]);
  const messages = await readableMessageIds(ctx, rows.filter((n) => n.subjectType === "message").map((n) => n.subjectId));
  const blocked = await blockedByViewer(ctx);
  const closed = await closedEventsIn(ctx, rows);
  const visible = rows.filter((n) => {
    const place = n.subjectType === "event" ? closed.get(`${ctx.viewer.id}:${n.subjectId}`) : undefined;
    if (place === null || place === "not_going") return false;
    if (secret.has(n.id) && n.type === "member.posted") return false;
    if (n.actorId && !secret.has(n.id) && blocked.has(n.actorId) && silencedByBlocks(n.category as NotificationCategory)) return false;
    if (n.subjectType === "message") return messages.has(n.subjectId);
    if (n.spaceId && !viewable.has(n.spaceId)) return false;
    const spaceId = spaceOf.get(n.subjectId);
    return spaceId === undefined || viewable.has(spaceId);
  });
  return visible.map((n) => (secret.has(n.id) ? withoutActor(n) : n));
}

export async function listNotifications(ctx: Ctx, input: { cursor?: string; limit: number; tab?: NotificationTab; filter?: NotificationFilter }) {
  assertScope(ctx, "notifications.read");
  const rows = await ctx.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.recipientId, ctx.viewer.id), inTab(input.tab), inFilter(input.filter), input.cursor ? lt(notifications.id, input.cursor) : undefined))
    .orderBy(desc(notifications.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const items = await visibleNotifications(ctx, page);
  const [actors, previewOf] = await Promise.all([loadActorSummaries(ctx, items.map((n) => n.actorId)), previews(ctx, items)]);
  return {
    items: items.map((n) => ({
      id: n.id,
      type: n.type,
      category: n.category as NotificationCategory,
      filter: notificationFilterOf(n.type),
      actor: n.actorId ? (actors.get(n.actorId) ?? null) : null,
      subjectType: n.subjectType,
      subjectId: n.subjectId,
      preview: previewOf.get(n.subjectId) ?? null,
      data: n.data,
      readAt: n.readAt,
      createdAt: n.createdAt,
    })),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!.id : null,
  };
}

/**
 * The viewer's unread in-app notifications, only those the list can show: rows about content they can no longer see
 * (left or deleted spaces, chats they left) are left out, exactly as `listNotifications` does. Every count uses this.
 */
export async function unreadNotifications(ctx: Ctx) {
  const unread = await ctx.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.recipientId, ctx.viewer.id), eq(notifications.inApp, true), isNull(notifications.readAt)));
  return visibleNotifications(ctx, unread);
}

/** Unread in-app notifications per notification-center tab. */
export async function notificationCounts(ctx: Ctx) {
  assertScope(ctx, "notifications.read");
  const by = new Map<string, number>();
  const filters = Object.fromEntries(NOTIFICATION_FILTERS.map((f) => [f, 0])) as Record<NotificationFilter, number>;
  for (const n of await unreadNotifications(ctx)) {
    by.set(n.category, (by.get(n.category) ?? 0) + 1);
    filters.all += 1;
    const f = notificationFilterOf(n.type);
    if (f) filters[f] += 1;
  }
  const sum = (categories: readonly string[]) => categories.reduce((total, c) => total + (by.get(c) ?? 0), 0);
  return {
    inbox: sum(NOTIFICATION_TABS.inbox),
    content: sum(NOTIFICATION_TABS.content),
    mentions: sum(NOTIFICATION_TABS.mentions),
    following: sum(NOTIFICATION_TABS.following),
    moderation: sum(NOTIFICATION_TABS.moderation),
    all: sum([...by.keys()]),
    filters,
  };
}

export async function markNotificationsRead(ctx: Ctx, input: { ids?: string[]; tab?: NotificationTab; filter?: NotificationFilter } = {}) {
  assertScope(ctx, "notifications.read");
  await ctx.db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.recipientId, ctx.viewer.id),
        isNull(notifications.readAt),
        input.ids ? inArray(notifications.id, input.ids) : undefined,
        input.tab && input.tab !== "all" ? inArray(notifications.category, [...NOTIFICATION_TABS[input.tab]]) : undefined,
        inFilter(input.filter),
      ),
    );
  return { ok: true as const };
}

/** What opening a post reads: the notifications about the post itself, and about comments on it. */
export async function markPostNotificationsRead(ctx: Ctx, postId: string) {
  assertScope(ctx, "notifications.read");
  await ctx.db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(notifications.recipientId, ctx.viewer.id),
        isNull(notifications.readAt),
        // A comment's notification carries its post in `data`, as `notificationPostId` reads it.
        or(and(eq(notifications.subjectType, "post"), eq(notifications.subjectId, postId)), sql`${notifications.data}->>'postId' = ${postId}`),
      ),
    );
  return { ok: true as const };
}

/** Outbox events hold IDs, not foreign keys; delivery safely skips deleted rows. */
export async function deleteNotification(ctx: Ctx, id: string) {
  assertScope(ctx, "notifications.read");
  const [deleted] = await ctx.db.delete(notifications)
    .where(and(eq(notifications.id, id), eq(notifications.recipientId, ctx.viewer.id)))
    .returning({ id: notifications.id });
  if (!deleted) throw new DomainError("NOT_FOUND", "Notification not found", "NOTIFICATION_NOT_FOUND");
  return { ok: true as const };
}

export async function deleteReadNotifications(ctx: Ctx) {
  assertScope(ctx, "notifications.read");
  const deleted = await ctx.db.delete(notifications)
    .where(and(eq(notifications.recipientId, ctx.viewer.id), isNotNull(notifications.readAt)))
    .returning({ id: notifications.id });
  return { count: deleted.length };
}

/** The type registry, for clients and agents: which category each type is in, its label in the viewer's language, and whether it can be turned off. */
export async function listNotificationTypes(ctx: Ctx) {
  const language = await viewerLanguage(ctx);
  return {
    items: Object.keys(NOTIFICATION_TYPES).map((type) => {
      const info = notificationTypeInfo(type);
      return { type, ...info, label: translate(language, info.label) };
    }),
  };
}
