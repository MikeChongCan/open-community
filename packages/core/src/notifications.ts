import { and, desc, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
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
import { DomainError, type Ctx } from "./context";
import { assertScope, viewableSpaceIds } from "./permissions";
import { loadActorSummaries } from "./actors";
import { readableMessageIds } from "./chat";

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

/** The rows under a filter chip (types from the registry; module types show under 全部 only). */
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
  const out = new Map<string, Preview>();
  for (const p of postRows) out.set(p.id, { postId: p.id, postTitle: p.title, excerpt: excerptOf(p.bodyText) });
  for (const c of commentRows) {
    const post = postOf.get(c.postId);
    if (post) out.set(c.id, { postId: post.id, postTitle: post.title, excerpt: excerptOf(c.bodyText) });
  }
  for (const m of messageRows) out.set(m.id, { postId: null, postTitle: null, excerpt: excerptOf(m.bodyText) });
  return out;
}

/**
 * Of the given notifications, those the viewer may still see: never activity from a space they can no
 * longer read (left, removed, deleted, made secret), nor chat messages from a conversation they left.
 */
export async function visibleNotifications(ctx: Ctx, rows: NotificationRow[]) {
  const spaceOf = await subjectSpaces(ctx, rows);
  const viewable = await viewableSpaceIds(ctx, [...spaceOf.values(), ...rows.flatMap((n) => (n.spaceId ? [n.spaceId] : []))]);
  const messages = await readableMessageIds(ctx, rows.filter((n) => n.subjectType === "message").map((n) => n.subjectId));
  return rows.filter((n) => {
    if (n.subjectType === "message") return messages.has(n.subjectId);
    if (n.spaceId && !viewable.has(n.spaceId)) return false;
    const spaceId = spaceOf.get(n.subjectId);
    return spaceId === undefined || viewable.has(spaceId);
  });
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
 * Unread in-app notifications per notification-center tab. Counts only what the list can show: rows about content the
 * viewer can no longer see (left or deleted spaces, chats they left) are left out, exactly as `listNotifications` does.
 */
export async function notificationCounts(ctx: Ctx) {
  assertScope(ctx, "notifications.read");
  const unread = await ctx.db
    .select()
    .from(notifications)
    .where(and(eq(notifications.recipientId, ctx.viewer.id), eq(notifications.inApp, true), isNull(notifications.readAt)));
  const by = new Map<string, number>();
  const filters = Object.fromEntries(NOTIFICATION_FILTERS.map((f) => [f, 0])) as Record<NotificationFilter, number>;
  for (const n of await visibleNotifications(ctx, unread)) {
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

/** The type registry, for clients and agents: which category each type is in and whether it can be turned off. */
export function listNotificationTypes() {
  return { items: Object.keys(NOTIFICATION_TYPES).map((type) => ({ type, ...notificationTypeInfo(type) })) };
}
