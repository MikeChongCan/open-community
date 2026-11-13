import { signedToken, readSignedToken } from "./signed-token";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_INFO,
  type NotificationCategory,
  type NotificationChannels,
} from "@terminus/contract/notification-types";
import { DomainError, type Ctx } from "./context";
import { audit, type Tx } from "./audit";
import { assertAdmin, assertScope, findSpace, isStaff, viewableSpaceIds } from "./permissions";
import { channelsOf, communityDefaults, settingsOf, type PrefRow } from "./notification-channels";

const { actors, communities, notificationDefaults, notificationPreferences, notificationSettings, pushTokens, spaceGroups, spaceMembers, spaces } = schema;

type ChannelPatch = Partial<NotificationChannels>;
const POST_SPACE_TYPES = ["posts", "events"] as const;

/** Categories with their own row in the matrix (new posts are set per space). */
const categoryRows = (staff: boolean) =>
  NOTIFICATION_CATEGORIES.filter((c) => c !== "new_posts" && (staff || !NOTIFICATION_CATEGORY_INFO[c].staffOnly));

function assertChangeable(category: NotificationCategory, patch: ChannelPatch) {
  if (NOTIFICATION_CATEGORY_INFO[category].mandatory && (patch.inApp === false || patch.email === false)) {
    throw new DomainError("BAD_REQUEST", "System notifications cannot be turned off (only their push can)", "SYSTEM_NOTIFICATIONS_CANNOT_TURNED_OFF_THEIR");
  }
}

/** Spaces with new posts a member can follow: the post and event spaces they joined. */
async function joinedPostSpaces(ctx: Ctx) {
  return ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, groupId: spaces.groupId })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(and(eq(spaceMembers.actorId, ctx.viewer.id), isNull(spaces.deletedAt), inArray(spaces.type, [...POST_SPACE_TYPES])))
    .orderBy(asc(spaces.position));
}

async function groupsOf(ctx: Ctx, groupIds: (string | null)[]) {
  const ids = [...new Set(groupIds.filter((g): g is string => !!g))];
  if (ids.length === 0) return [];
  return ctx.db.select({ id: spaceGroups.id, name: spaceGroups.name }).from(spaceGroups).where(inArray(spaceGroups.id, ids)).orderBy(asc(spaceGroups.position));
}

async function upsertPreferences(tx: Tx, actorId: string, rows: (PrefRow & NotificationChannels)[]) {
  if (rows.length === 0) return;
  await tx
    .insert(notificationPreferences)
    .values(rows.map((r) => ({ actorId, ...r })))
    .onConflictDoUpdate({
      target: [notificationPreferences.actorId, notificationPreferences.scope, notificationPreferences.key],
      set: { inApp: sql`excluded.in_app`, email: sql`excluded.email`, push: sql`excluded.push`, updatedAt: new Date() },
    });
}

/** The member's matrix: a row per category and per joined post space (own choice, or the community default). */
export async function getNotificationPreferences(ctx: Ctx) {
  assertScope(ctx, "notifications.read");
  const joined = await joinedPostSpaces(ctx);
  const rows: PrefRow[] = [
    ...categoryRows(isStaff(ctx)).map((c) => ({ scope: "category" as const, key: c })),
    ...joined.map((s) => ({ scope: "space" as const, key: s.id })),
  ];
  const [own, defaults, settings, groups] = await Promise.all([
    ctx.db.select().from(notificationPreferences).where(eq(notificationPreferences.actorId, ctx.viewer.id)),
    communityDefaults(ctx.db, ctx.viewer.communityId, rows),
    settingsOf(ctx.db, [ctx.viewer.id]),
    groupsOf(ctx, joined.map((s) => s.groupId)),
  ]);
  const ownBy = new Map(own.map((o) => [`${o.scope}:${o.key}`, channelsOf(o)]));
  const value = (row: PrefRow) => {
    const mine = ownBy.get(`${row.scope}:${row.key}`);
    return { ...(mine ?? defaults.get(`${row.scope}:${row.key}`)!.channels), custom: !!mine };
  };
  const { allOff, emailUnsubscribed, dailySummary, weeklyDigest } = settings(ctx.viewer.id);
  return {
    allOff,
    emailUnsubscribed,
    dailySummary,
    weeklyDigest,
    categories: categoryRows(isStaff(ctx)).map((category) => ({
      category,
      mandatory: NOTIFICATION_CATEGORY_INFO[category].mandatory,
      ...value({ scope: "category", key: category }),
    })),
    spaces: joined.map((s) => ({ spaceId: s.id, name: s.name, emoji: s.emoji, groupId: s.groupId, ...value({ scope: "space", key: s.id }) })),
    spaceGroups: groups,
  };
}

/**
 * Change the matrix: switches, category rows, space rows, or one setting for all joined spaces (or a space
 * group's). System rows only take push. Partial channels keep the row's other channels.
 */
export async function updateNotificationPreferences(
  ctx: Ctx,
  input: {
    allOff?: boolean;
    emailUnsubscribed?: boolean;
    dailySummary?: boolean;
    weeklyDigest?: boolean;
    categories?: ({ category: NotificationCategory } & ChannelPatch)[];
    spaces?: ({ spaceId: string } & ChannelPatch)[];
    applyToSpaces?: { spaceGroupId?: string } & NotificationChannels;
  },
) {
  assertScope(ctx, "notifications.write");
  for (const c of input.categories ?? []) assertChangeable(c.category, c);
  if (input.categories?.some((c) => c.category === "new_posts")) throw new DomainError("BAD_REQUEST", "New posts are set per space", "NEW_POSTS_SET_PER_SPACE");
  if (input.categories?.some((c) => NOTIFICATION_CATEGORY_INFO[c.category].staffOnly) && !isStaff(ctx)) {
    throw new DomainError("FORBIDDEN", "Only admins and moderators get these notifications", "ADMINS_MODERATORS_GET_THESE_NOTIFICATIONS");
  }
  // A space row only for spaces the member can read: nothing reveals that a secret space exists.
  const spaceIds = (input.spaces ?? []).map((s) => s.spaceId);
  const readable = await viewableSpaceIds(ctx, spaceIds);
  if (spaceIds.some((id) => !readable.has(id))) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const current = await getNotificationPreferences(ctx);
  const currentOf = (scope: "category" | "space", key: string) =>
    (scope === "category" ? current.categories.find((c) => c.category === key) : current.spaces.find((s) => s.spaceId === key)) ?? null;
  const merge = (scope: "category" | "space", key: string, patch: ChannelPatch): PrefRow & NotificationChannels => {
    const base = currentOf(scope, key) ?? (scope === "category" ? NOTIFICATION_CATEGORY_INFO[key as NotificationCategory].defaults : NOTIFICATION_CATEGORY_INFO.new_posts.defaults);
    return { scope, key, inApp: patch.inApp ?? base.inApp, email: patch.email ?? base.email, push: patch.push ?? base.push };
  };
  const rows = [
    ...(input.categories ?? []).map(({ category, ...patch }) => merge("category", category, patch)),
    ...(input.spaces ?? []).map(({ spaceId, ...patch }) => merge("space", spaceId, patch)),
  ];
  if (input.applyToSpaces) {
    const { spaceGroupId, ...channels } = input.applyToSpaces;
    const targets = current.spaces.filter((s) => !spaceGroupId || s.groupId === spaceGroupId);
    rows.push(...targets.map((s) => ({ scope: "space" as const, key: s.spaceId, ...channels })));
  }
  const switches = { allOff: input.allOff, emailUnsubscribed: input.emailUnsubscribed, dailySummary: input.dailySummary, weeklyDigest: input.weeklyDigest };
  const changedSwitches = Object.fromEntries(Object.entries(switches).filter(([, v]) => v !== undefined));
  await ctx.db.transaction(async (tx) => {
    if (Object.keys(changedSwitches).length) {
      await tx
        .insert(notificationSettings)
        .values({ actorId: ctx.viewer.id, ...changedSwitches })
        .onConflictDoUpdate({ target: notificationSettings.actorId, set: { ...changedSwitches, updatedAt: new Date() } });
    }
    // The last write for a row wins (a space set explicitly after "apply to all").
    const unique = [...new Map(rows.map((r) => [`${r.scope}:${r.key}`, r])).values()];
    await upsertPreferences(tx, ctx.viewer.id, unique);
    await audit(ctx, tx, "notifications.updatePreferences", "actor", ctx.viewer.id, {
      ...changedSwitches,
      rows: unique.map((r) => `${r.scope}:${r.key}`),
    });
  });
  return getNotificationPreferences(ctx);
}

// --- Community defaults (admins) ------------------------------------------------------------------

/** Defaults for members who have not chosen: every category (new posts = all spaces) and every post space. */
export async function getNotificationDefaults(ctx: Ctx) {
  assertAdmin(ctx, "notifications.defaults");
  const spaceRows = await ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, groupId: spaces.groupId })
    .from(spaces)
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt), inArray(spaces.type, [...POST_SPACE_TYPES])))
    .orderBy(asc(spaces.position));
  const rows: PrefRow[] = [...NOTIFICATION_CATEGORIES.map((c) => ({ scope: "category" as const, key: c })), ...spaceRows.map((s) => ({ scope: "space" as const, key: s.id }))];
  const defaults = await communityDefaults(ctx.db, ctx.viewer.communityId, rows);
  const value = (row: PrefRow) => {
    const d = defaults.get(`${row.scope}:${row.key}`)!;
    return { ...d.channels, custom: d.custom };
  };
  return {
    categories: NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      mandatory: NOTIFICATION_CATEGORY_INFO[category].mandatory,
      ...value({ scope: "category", key: category }),
    })),
    spaces: spaceRows.map((s) => ({ spaceId: s.id, name: s.name, emoji: s.emoji, groupId: s.groupId, ...value({ scope: "space", key: s.id }) })),
    spaceGroups: await groupsOf(ctx, spaceRows.map((s) => s.groupId)),
  };
}

/** Set defaults for new members (and members who never changed a row or were reset). */
export async function updateNotificationDefaults(
  ctx: Ctx,
  input: { categories?: ({ category: NotificationCategory } & NotificationChannels)[]; spaces?: ({ spaceId: string } & NotificationChannels)[] },
) {
  assertAdmin(ctx, "notifications.defaults");
  for (const c of input.categories ?? []) assertChangeable(c.category, c);
  for (const s of input.spaces ?? []) if (!(await findSpace(ctx, s.spaceId))) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const rows = [
    ...(input.categories ?? []).map(({ category, ...ch }) => ({ scope: "category" as const, key: category, ...ch })),
    ...(input.spaces ?? []).map(({ spaceId, ...ch }) => ({ scope: "space" as const, key: spaceId, ...ch })),
  ];
  await ctx.db.transaction(async (tx) => {
    if (rows.length) {
      await tx
        .insert(notificationDefaults)
        .values(rows.map((r) => ({ communityId: ctx.viewer.communityId, ...r })))
        .onConflictDoUpdate({
          target: [notificationDefaults.communityId, notificationDefaults.scope, notificationDefaults.key],
          set: { inApp: sql`excluded.in_app`, email: sql`excluded.email`, push: sql`excluded.push`, updatedAt: new Date() },
        });
    }
    await audit(ctx, tx, "notifications.updateDefaults", "community", ctx.viewer.communityId, { rows: rows.map((r) => `${r.scope}:${r.key}`) });
  });
  return getNotificationDefaults(ctx);
}

/** Members of the community lose their own choice for a space's new posts: the default applies again. */
export async function resetSpaceNotificationPreferences(ctx: Ctx, spaceId: string) {
  assertAdmin(ctx, "notifications.defaults");
  const space = await findSpace(ctx, spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const reset = await ctx.db.transaction(async (tx) => {
    const removed = await tx
      .delete(notificationPreferences)
      .where(
        and(
          eq(notificationPreferences.scope, "space"),
          eq(notificationPreferences.key, space.id),
          inArray(notificationPreferences.actorId, tx.select({ id: actors.id }).from(actors).where(eq(actors.communityId, ctx.viewer.communityId))),
        ),
      )
      .returning({ actorId: notificationPreferences.actorId });
    await audit(ctx, tx, "notifications.resetSpace", "space", space.id, { members: removed.length });
    return removed.length;
  });
  return { reset };
}

// --- Push tokens --------------------------------------------------------------------------------

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[^\]]+\]$/;

/** The mobile app registers its Expo push token after sign-in; a device moves to whoever signed in last. */
export async function registerPushToken(ctx: Ctx, input: { token: string; platform: "ios" | "android" | "web" }) {
  assertScope(ctx, "notifications.write");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only people have devices", "PEOPLE_HAVE_DEVICES");
  if (!EXPO_TOKEN.test(input.token)) throw new DomainError("BAD_REQUEST", "Not an Expo push token", "NOT_EXPO_PUSH_TOKEN");
  await ctx.db
    .insert(pushTokens)
    .values({ token: input.token, actorId: ctx.viewer.id, platform: input.platform })
    .onConflictDoUpdate({ target: pushTokens.token, set: { actorId: ctx.viewer.id, platform: input.platform, lastSeenAt: new Date() } });
  return { ok: true as const };
}

/** On sign-out the app forgets its token. */
export async function unregisterPushToken(ctx: Ctx, token: string) {
  assertScope(ctx, "notifications.write");
  await ctx.db.delete(pushTokens).where(and(eq(pushTokens.token, token), eq(pushTokens.actorId, ctx.viewer.id)));
  return { ok: true as const };
}

// --- One-click unsubscribe ------------------------------------------------------------------------

/** What an unsubscribe link turns off: every optional email, or the daily summary, or the weekly digest. */
export type UnsubscribeList = "email" | "daily" | "weekly";
const LISTS: UnsubscribeList[] = ["email", "daily", "weekly"];

/** A signed token for an unsubscribe link: works without signing in, cannot be forged for someone else. */
export function unsubscribeToken(secret: string, actorId: string, list: UnsubscribeList) {
  const payload = `${actorId}.${list}`;
  return signedToken(secret, "unsubscribe", payload);
}

export function readUnsubscribeToken(secret: string, token: string) {
  const payload = readSignedToken(secret, "unsubscribe", token);
  if (!payload) return null;
  const [actorId, list] = payload.split(".") as [string, UnsubscribeList];
  if (!LISTS.includes(list)) return null;
  return { actorId, list };
}

async function tokenMember(db: Db, secret: string, token: string) {
  const parsed = readUnsubscribeToken(secret, token);
  if (!parsed) throw new DomainError("NOT_FOUND", "This link is not valid", "LINK_NOT_VALID");
  const [row] = await db
    .select({ actor: actors, communityName: communities.name })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(eq(actors.id, parsed.actorId));
  if (!row) throw new DomainError("NOT_FOUND", "This link is not valid", "LINK_NOT_VALID");
  return { ...parsed, ...row };
}

/** What the unsubscribe page shows before the click: the community and which emails stop. */
export async function previewUnsubscribe(db: Db, secret: string, token: string) {
  const { list, communityName } = await tokenMember(db, secret, token);
  return { list, communityName };
}

/** The one click: no sign-in needed, the token says who and what. System emails keep coming. */
export async function unsubscribe(db: Db, secret: string, token: string) {
  const { actor, list, communityName } = await tokenMember(db, secret, token);
  const change = list === "email" ? { emailUnsubscribed: true } : list === "daily" ? { dailySummary: false } : { weeklyDigest: false };
  const ctx: Ctx = { db, viewer: { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role } };
  await db.transaction(async (tx) => {
    await tx.insert(notificationSettings).values({ actorId: actor.id, ...change }).onConflictDoUpdate({ target: notificationSettings.actorId, set: { ...change, updatedAt: new Date() } });
    await audit(ctx, tx, "notifications.unsubscribe", "actor", actor.id, { list });
  });
  return { ok: true as const, list, communityName };
}
