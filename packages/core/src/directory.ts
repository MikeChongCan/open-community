import { and, desc, eq, exists, ilike, inArray, isNotNull, isNull, lt, ne, not, or, sql, type SQL } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import { viewerLanguage } from "./email-language";
import { loadActorSummaries } from "./actors";
import { audit } from "./audit";
import { seesAdminOnly } from "./member-tags";
import { assertAdmin, assertScope } from "./permissions";
import { canFilterByField, communityFields, type ProfileField } from "./profiles";
import { notBlockedByViewer } from "./blocks";

const { actors, communities, memberFollows, memberTagAssignments, memberTags, profileFieldValues } = schema;

// --- Online status --------------------------------------------------------------------------------

export const ONLINE_MS = 10 * 60_000;
export const IDLE_MS = 60 * 60_000;
export type OnlineStatus = "online" | "idle" | "offline";

/** Online within 10 minutes, idle within the hour, offline after that (or never seen). */
export function onlineStatus(lastSeenAt: Date | null, now = Date.now()): OnlineStatus {
  if (!lastSeenAt) return "offline";
  const ago = now - lastSeenAt.getTime();
  return ago < ONLINE_MS ? "online" : ago < IDLE_MS ? "idle" : "offline";
}

/** How often an actor's `lastSeenAt` is written at most; finer precision does not change the status. */
const TOUCH_EVERY_MS = 60_000;
const lastTouched = new Map<string, number>();

/**
 * Records that an actor made an authenticated request. Throttled in process (and in SQL, for several API
 * processes), so most requests cost nothing.
 */
export async function touchLastSeen(db: Db, actorId: string, now = Date.now()) {
  const last = lastTouched.get(actorId);
  if (last !== undefined && now - last < TOUCH_EVERY_MS) return;
  lastTouched.set(actorId, now);
  await db
    .update(actors)
    .set({ lastSeenAt: new Date(now) })
    .where(and(eq(actors.id, actorId), or(isNull(actors.lastSeenAt), lt(actors.lastSeenAt, new Date(now - TOUCH_EVERY_MS)))));
}

// --- Privacy --------------------------------------------------------------------------------------

/**
 * Members who appear in the directory and member search: active, signed up (or agents), and not hidden by their
 * own "show me in the directory" switch. Imported members who have not claimed their account yet
 * appear too, marked unclaimed, when the source platform's own setting allowed it (the importer stores "unknown" as hidden).
 */
export const listedInDirectory = (communityId: string) =>
  and(
    eq(actors.communityId, communityId),
    eq(actors.status, "active"),
    or(eq(actors.kind, "agent"), isNotNull(actors.userId), isNotNull(actors.importedFrom)),
    eq(actors.showInDirectory, true),
  )!;

/** Listed members who can sign in. Leaderboards rank these: unclaimed members have earned no Terminus points. */
export const rankedInDirectory = (communityId: string) => and(listedInDirectory(communityId), or(eq(actors.kind, "agent"), isNotNull(actors.userId)))!;

// --- Filters --------------------------------------------------------------------------------------

export const FILTER_OPS = ["is", "is_not", "contains", "not_contains", "empty", "not_empty"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export type DirectoryFilter = { key: string; op: FilterOp; value?: string };

/** Built-in filters next to profile fields: member or agent, a member tag, online status. */
const BUILTIN = {
  kind: { label: /* i18n */ { id: "Type", comment: "Member directory filter: member or Agent" }, ops: ["is", "is_not"] as FilterOp[] },
  tag: { label: /* i18n */ { id: "Member tag", comment: "Member directory filter" }, ops: ["is", "is_not", "empty", "not_empty"] as FilterOp[] },
  online: { label: /* i18n */ { id: "Online status", comment: "Member directory filter" }, ops: ["is", "is_not"] as FilterOp[] },
} as const;
type BuiltinKey = keyof typeof BUILTIN;
const isBuiltin = (key: string): key is BuiltinKey => key in BUILTIN;

const FIELD_OPS: Record<ProfileField["type"], FilterOp[]> = {
  short_text: [...FILTER_OPS],
  long_text: [...FILTER_OPS],
  headline: [...FILTER_OPS],
  link: [...FILTER_OPS],
  location: [...FILTER_OPS],
  number: ["is", "is_not", "empty", "not_empty"],
  dropdown: ["is", "is_not", "empty", "not_empty"],
  multi_select: ["is", "is_not", "empty", "not_empty"],
};

const likePattern = (v: string) => `%${v.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;

function needValue(f: DirectoryFilter) {
  const value = f.value?.trim();
  if (!value) throw new DomainError("BAD_REQUEST", `Filter "${f.key}" needs a value`, "FILTER_NEEDS_VALUE", { filter: f.key });
  return value;
}

/** One filter as a condition on `actors`. Negations (is not, does not contain) include members with no value. */
function fieldCondition(field: ProfileField, f: DirectoryFilter): SQL {
  if (field.type === "headline") {
    const filled = and(isNotNull(actors.headline), ne(actors.headline, ""))!;
    if (f.op === "empty") return not(filled);
    if (f.op === "not_empty") return filled;
    const value = needValue(f);
    const match = f.op === "is" || f.op === "is_not" ? sql`lower(${actors.headline}) = lower(${value})` : ilike(actors.headline, likePattern(value));
    return f.op === "is" || f.op === "contains" ? and(filled, match)! : sql`not coalesce(${match}, false)`;
  }
  const text = field.type === "location" ? sql`${profileFieldValues.value}->>'label'` : sql`${profileFieldValues.value} #>> '{}'`;
  const has = (cond?: SQL) =>
    exists(
      sql`(select 1 from ${profileFieldValues} where ${profileFieldValues.fieldId} = ${field.id} and ${profileFieldValues.actorId} = ${actors.id}${cond ? sql` and ${cond}` : sql``})`,
    );
  if (f.op === "empty") return not(has());
  if (f.op === "not_empty") return has();
  const value = needValue(f);
  let match: SQL;
  if (field.type === "multi_select") match = sql`${profileFieldValues.value} @> ${JSON.stringify([value])}::jsonb`;
  else if (field.type === "number") {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new DomainError("BAD_REQUEST", `${field.label}: expected a number`, "FIELD_EXPECTS_NUMBER", { field: field.label });
    match = sql`(${profileFieldValues.value})::numeric = ${n}`;
  } else if (f.op === "is" || f.op === "is_not") match = sql`lower(${text}) = lower(${value})`;
  else match = sql`${text} ilike ${likePattern(value)}`;
  return f.op === "is" || f.op === "contains" ? has(match) : not(has(match));
}

async function builtinCondition(ctx: Ctx, key: BuiltinKey, f: DirectoryFilter): Promise<SQL> {
  if (!BUILTIN[key].ops.includes(f.op)) throw new DomainError("BAD_REQUEST", `Filter "${key}" does not support "${f.op}"`, "FILTER_OP_UNSUPPORTED", { filter: key });
  const negate = f.op === "is_not";
  switch (key) {
    case "kind": {
      const value = needValue(f);
      if (value !== "human" && value !== "agent") throw new DomainError("BAD_REQUEST", "Type is human or agent", "TYPE_HUMAN_AGENT");
      return negate ? ne(actors.kind, value) : eq(actors.kind, value);
    }
    case "online": {
      const value = needValue(f);
      const seen = sql`coalesce(${actors.lastSeenAt}, 'epoch'::timestamptz)`;
      // Times as ISO text: postgres.js does not take Date parameters inside raw SQL.
      const online = sql`${new Date(Date.now() - ONLINE_MS).toISOString()}::timestamptz`;
      const idle = sql`${new Date(Date.now() - IDLE_MS).toISOString()}::timestamptz`;
      const cond =
        value === "online" ? sql`${seen} > ${online}` : value === "idle" ? sql`${seen} <= ${online} and ${seen} > ${idle}` : value === "offline" ? sql`${seen} <= ${idle}` : null;
      if (!cond) throw new DomainError("BAD_REQUEST", "Online status is online, idle or offline", "ONLINE_STATUS_ONLINE_IDLE_OFFLINE");
      return negate ? sql`not (${cond})` : sql`(${cond})`;
    }
    case "tag": {
      const visibleTag = seesAdminOnly(ctx) ? undefined : eq(memberTags.isPublic, true);
      const has = (tagId?: string) =>
        exists(
          ctx.db
            .select({ one: sql`1` })
            .from(memberTagAssignments)
            .innerJoin(memberTags, eq(memberTags.id, memberTagAssignments.tagId))
            .where(and(eq(memberTagAssignments.actorId, actors.id), tagId ? eq(memberTags.id, tagId) : undefined, visibleTag)),
        );
      if (f.op === "empty") return not(has());
      if (f.op === "not_empty") return has();
      const tagId = needValue(f);
      const [tag] = await ctx.db
        .select({ id: memberTags.id })
        .from(memberTags)
        .where(and(eq(memberTags.id, tagId), eq(memberTags.communityId, ctx.viewer.communityId), visibleTag));
      if (!tag) throw new DomainError("BAD_REQUEST", "Member tag not found", "MEMBER_TAG_NOT_FOUND");
      return negate ? not(has(tag.id)) : has(tag.id);
    }
  }
}

/** Conditions for a set of filters, all of which must hold. Members (and agents) filter only on public fields. */
async function filterConditions(ctx: Ctx, filters: DirectoryFilter[]) {
  if (filters.length === 0) return [];
  const fields = await communityFields(ctx.db, ctx.viewer.communityId);
  const conditions: SQL[] = [];
  for (const f of filters) {
    if (isBuiltin(f.key)) {
      conditions.push(await builtinCondition(ctx, f.key, f));
      continue;
    }
    const field = fields.find((x) => x.id === f.key);
    // Fields the viewer may not filter on answer like fields that do not exist, so they reveal nothing.
    if (!field || !canFilterByField(ctx, field)) throw new DomainError("BAD_REQUEST", `Unknown filter "${f.key}"`, "UNKNOWN_FILTER", { filter: f.key });
    if (!FIELD_OPS[field.type].includes(f.op)) throw new DomainError("BAD_REQUEST", `${field.label} does not support "${f.op}"`, "FILTER_OP_UNSUPPORTED", { filter: field.label });
    conditions.push(fieldCondition(field, f));
  }
  return conditions;
}

// --- Directory ------------------------------------------------------------------------------------

/** Which of these members the viewer follows. */
async function followedByViewer(ctx: Ctx, ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const rows = await ctx.db
    .select({ id: memberFollows.followedId })
    .from(memberFollows)
    .where(and(eq(memberFollows.followerId, ctx.viewer.id), inArray(memberFollows.followedId, ids)));
  return new Set(rows.map((r) => r.id));
}

/**
 * The member directory: search by name, handle or headline, and filters that all must hold (is / is not /
 * contains / does not contain / is empty / is not empty). Members hidden from the directory never appear;
 * `claimedOnly` (@mention suggestions) leaves out unclaimed members, who cannot receive a notification, and people the
 * viewer blocked. The directory itself lists them: that is where they are found to unblock.
 */
export async function listDirectory(ctx: Ctx, input: { q?: string; filters?: DirectoryFilter[]; cursor?: string; limit: number; claimedOnly?: boolean }) {
  assertScope(ctx, "members.directory");
  const q = input.q?.trim();
  const conditions = await filterConditions(ctx, input.filters ?? []);
  const rows = await ctx.db
    .select({ id: actors.id, role: actors.role, joinedAt: actors.joinedAt, lastSeenAt: actors.lastSeenAt })
    .from(actors)
    .where(
      and(
        input.claimedOnly ? rankedInDirectory(ctx.viewer.communityId) : listedInDirectory(ctx.viewer.communityId),
        input.claimedOnly ? notBlockedByViewer(ctx, actors.id) : undefined,
        q ? or(ilike(actors.displayName, likePattern(q)), ilike(actors.handle, likePattern(q)), ilike(actors.headline, likePattern(q))) : undefined,
        input.cursor ? lt(actors.id, input.cursor) : undefined,
        ...conditions,
      ),
    )
    .orderBy(desc(actors.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const [people, following] = await Promise.all([loadActorSummaries(ctx, page.map((r) => r.id)), followedByViewer(ctx, page.map((r) => r.id))]);
  return {
    items: page.map((r) => ({
      actor: people.get(r.id)!,
      role: r.role,
      joinedAt: r.joinedAt,
      online: people.get(r.id)!.unclaimed ? { status: "offline" as const, lastSeenAt: null } : { status: onlineStatus(r.lastSeenAt), lastSeenAt: r.lastSeenAt },
      isFollowing: following.has(r.id),
    })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.id : null,
  };
}

/** Great-circle distance in kilometres. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * "Near me": listed members with coordinates in a location field the viewer may filter on, nearest first.
 * Without a point, the viewer's own location is used.
 */
export async function nearbyMembers(ctx: Ctx, input: { lat?: number; lng?: number; radiusKm?: number; limit: number }) {
  assertScope(ctx, "members.directory");
  const fields = (await communityFields(ctx.db, ctx.viewer.communityId)).filter((f) => f.type === "location" && canFilterByField(ctx, f));
  if (fields.length === 0) return { origin: null, items: [] };
  const fieldIds = fields.map((f) => f.id);
  let origin = input.lat !== undefined && input.lng !== undefined ? { lat: input.lat, lng: input.lng } : null;
  if (!origin) {
    const [own] = await ctx.db
      .select({ lat: profileFieldValues.lat, lng: profileFieldValues.lng })
      .from(profileFieldValues)
      .where(and(eq(profileFieldValues.actorId, ctx.viewer.id), inArray(profileFieldValues.fieldId, fieldIds), isNotNull(profileFieldValues.lat)));
    if (!own) throw new DomainError("BAD_REQUEST", "Share your location on your profile, or give a point", "SHARE_LOCATION_PROFILE_GIVE_POINT");
    origin = { lat: own.lat!, lng: own.lng! };
  }
  const rows = await ctx.db
    .select({ actorId: profileFieldValues.actorId, value: profileFieldValues.value, lat: profileFieldValues.lat, lng: profileFieldValues.lng })
    .from(profileFieldValues)
    .innerJoin(actors, eq(actors.id, profileFieldValues.actorId))
    .where(and(inArray(profileFieldValues.fieldId, fieldIds), isNotNull(profileFieldValues.lat), listedInDirectory(ctx.viewer.communityId), ne(actors.id, ctx.viewer.id)))
    .limit(5000);
  const nearest = new Map<string, { label: string; distanceKm: number }>();
  for (const r of rows) {
    const d = distanceKm(origin, { lat: r.lat!, lng: r.lng! });
    if (input.radiusKm !== undefined && d > input.radiusKm) continue;
    const seen = nearest.get(r.actorId);
    if (!seen || d < seen.distanceKm) nearest.set(r.actorId, { label: (r.value as schema.LocationValue).label, distanceKm: Math.round(d * 10) / 10 });
  }
  const sorted = [...nearest].sort((a, b) => a[1].distanceKm - b[1].distanceKm).slice(0, input.limit);
  const people = await loadActorSummaries(ctx, sorted.map(([id]) => id));
  return { origin, items: sorted.map(([id, near]) => ({ actor: people.get(id)!, location: near.label, distanceKm: near.distanceKm })) };
}

// --- Directory settings ---------------------------------------------------------------------------

/** The filters the viewer can use (built-in ones and the fields they may filter on) and the admin's defaults among them. */
export async function getDirectorySettings(ctx: Ctx) {
  assertScope(ctx, "members.directory");
  const [[community], fields, tags] = await Promise.all([
    ctx.db.select({ directoryFilters: communities.directoryFilters }).from(communities).where(eq(communities.id, ctx.viewer.communityId)),
    communityFields(ctx.db, ctx.viewer.communityId),
    ctx.db
      .select({ id: memberTags.id, name: memberTags.name, emoji: memberTags.emoji })
      .from(memberTags)
      .where(and(eq(memberTags.communityId, ctx.viewer.communityId), seesAdminOnly(ctx) ? undefined : eq(memberTags.isPublic, true)))
      .orderBy(memberTags.position),
  ]);
  const language = await viewerLanguage(ctx);
  const t = (descriptor: Parameters<typeof translate>[1]) => translate(language, descriptor);
  const available = [
    { key: "kind", label: t(BUILTIN.kind.label), type: "kind" as const, ops: BUILTIN.kind.ops, options: [{ value: "human", label: t(/* i18n */ { id: "Member", comment: "Member directory filter option: a person, not an Agent" }) }, { value: "agent", label: "Agent" }] },
    { key: "tag", label: t(BUILTIN.tag.label), type: "tag" as const, ops: BUILTIN.tag.ops, options: tags.map((t) => ({ value: t.id, label: `${t.emoji ? `${t.emoji} ` : ""}${t.name}` })) },
    {
      key: "online",
      label: t(BUILTIN.online.label),
      type: "online" as const,
      ops: BUILTIN.online.ops,
      options: [
        { value: "online", label: t(/* i18n */ { id: "Online", comment: "Member status" }) },
        { value: "idle", label: t(/* i18n */ { id: "Idle", comment: "Member status" }) },
        { value: "offline", label: t(/* i18n */ { id: "Offline", comment: "Member status" }) },
      ],
    },
    ...fields
      .filter((f) => canFilterByField(ctx, f))
      .map((f) => ({ key: f.id, label: f.label, type: f.type, ops: FIELD_OPS[f.type], options: f.options.map((o) => ({ value: o, label: o })) })),
  ];
  const keys = new Set(available.map((a) => a.key));
  return { defaultFilters: (community?.directoryFilters ?? []).filter((k) => keys.has(k)), available };
}

/** Which filters the directory shows before members add their own (admins). */
export async function updateDirectorySettings(ctx: Ctx, input: { defaultFilters: string[] }) {
  assertAdmin(ctx, "directory.settings");
  const fields = await communityFields(ctx.db, ctx.viewer.communityId);
  const keys = [...new Set(input.defaultFilters)];
  for (const key of keys) {
    if (isBuiltin(key)) continue;
    const field = fields.find((f) => f.id === key);
    if (!field) throw new DomainError("BAD_REQUEST", `Unknown filter "${key}"`, "UNKNOWN_FILTER", { filter: key });
  }
  await ctx.db.transaction(async (tx) => {
    await tx.update(communities).set({ directoryFilters: keys, updatedAt: new Date() }).where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "directory.settings", "community", ctx.viewer.communityId, { defaultFilters: keys });
  });
  return getDirectorySettings(ctx);
}
