import type { Language as SupportedLanguage } from "@terminus/contract";
import { and, asc, count, desc, eq, exists, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { clipExcerpt, postExcerpt, previewText } from "@terminus/contract/richtext";
import { DomainError, type Ctx } from "./context";
import { loadActorSummaries } from "./actors";
import { audit, notify } from "./audit";
import { blockPairs, dmRestriction, loadDmCommunity, loadDmProfiles } from "./dm-safety";
import { onlineStatus } from "./directory";
import { isTimeZone } from "./event-calendar";
import { levelDefs } from "./gamification";
import { viewerLanguage } from "./email-language";
import { seesAdminOnly } from "./member-tags";
import { assertAdmin, assertScope, isStaff } from "./permissions";
import { authorVisible } from "./post-privacy";

const { actors, agents, comments, communities, memberFollows, memberPoints, posts, profileFields, profileFieldValues, spaceMembers, spaces } = schema;

export type ProfileField = typeof profileFields.$inferSelect;
type FieldType = ProfileField["type"];
type LocationValue = schema.LocationValue;
export type FieldValue = schema.ProfileFieldValue;

export const MAX_PROFILE_FIELDS = 50;
const TEXT_LIMITS: Partial<Record<FieldType, number>> = { short_text: 255, headline: 255, long_text: 5000, link: 2000 };

// --- Who sees which fields ------------------------------------------------------------------------

/**
 * Agents read profile field values only with a key that names `members.fields.read` (a `*` key is not
 * enough), and never admin-only fields.
 */
export function agentReadsFields(ctx: Ctx) {
  return !!ctx.viewer.scopes?.actions.some((a) => a === "members.fields.read" || a === "members.fields.*" || a === "members.*");
}

/** Public: shown on profiles to everyone and usable as a directory filter by members. */
export const isPublicField = (f: Pick<ProfileField, "adminOnly" | "showOnProfile">) => !f.adminOnly && f.showOnProfile;

/** Whether the viewer may see this field's value on `ownerId`'s profile. */
export function seesFieldValue(ctx: Ctx, field: ProfileField, ownerId: string) {
  if (ctx.viewer.kind === "agent") return agentReadsFields(ctx) && isPublicField(field);
  if (seesAdminOnly(ctx) || ctx.viewer.id === ownerId) return true;
  return isPublicField(field);
}

/** Whether the viewer may filter the directory (or search "near me") by this field. */
export function canFilterByField(ctx: Ctx, field: ProfileField) {
  if (ctx.viewer.kind === "agent") return agentReadsFields(ctx) && isPublicField(field);
  return seesAdminOnly(ctx) || isPublicField(field);
}

export async function communityFields(db: Conn, communityId: string) {
  return db.select().from(profileFields).where(eq(profileFields.communityId, communityId)).orderBy(asc(profileFields.position), asc(profileFields.createdAt));
}

const presentField = (f: ProfileField) => ({
  id: f.id,
  type: f.type,
  label: f.label,
  description: f.description,
  options: f.options,
  required: f.required,
  onSignup: f.onSignup,
  memberEditable: f.memberEditable,
  adminOnly: f.adminOnly,
  showOnProfile: f.showOnProfile,
  position: f.position,
});

/** Field values of members, keyed by actor then field. Headline fields read `actors.headline`. */
export async function fieldValuesOf(db: Conn, fields: ProfileField[], actorIds: string[]) {
  const result = new Map<string, Map<string, FieldValue>>();
  const ids = [...new Set(actorIds)];
  if (ids.length === 0 || fields.length === 0) return result;
  const put = (actorId: string, fieldId: string, value: FieldValue) => {
    if (!result.has(actorId)) result.set(actorId, new Map());
    result.get(actorId)!.set(fieldId, value);
  };
  const stored = fields.filter((f) => f.type !== "headline").map((f) => f.id);
  const rows = stored.length
    ? await db.select().from(profileFieldValues).where(and(inArray(profileFieldValues.actorId, ids), inArray(profileFieldValues.fieldId, stored)))
    : [];
  for (const r of rows) put(r.actorId, r.fieldId, r.value);
  const headline = fields.find((f) => f.type === "headline");
  if (headline) {
    const people = await db.select({ id: actors.id, headline: actors.headline }).from(actors).where(inArray(actors.id, ids));
    for (const p of people) if (p.headline) put(p.id, headline.id, p.headline);
  }
  return result;
}

// --- Validating values ----------------------------------------------------------------------------

type FieldProblem =
  | "FIELD_EXPECTS_TEXT"
  | "FIELD_TOO_LONG"
  | "FIELD_EXPECTS_LINK"
  | "FIELD_EXPECTS_NUMBER"
  | "FIELD_PICK_OPTION"
  | "FIELD_EXPECTS_PLACE"
  | "FIELD_COORDINATES_PAIR"
  | "FIELD_LATITUDE_RANGE"
  | "FIELD_LONGITUDE_RANGE";

type Normalized = { value: FieldValue; lat: number | null; lng: number | null } | null;

/** A value checked against its field's type; null (or empty) clears it. */
export function normalizeFieldValue(field: ProfileField, raw: unknown): Normalized {
  const bad = (why: string, reason: FieldProblem, params: { max?: number } = {}) =>
    new DomainError("BAD_REQUEST", `${field.label}: ${why}`, reason, { field: field.label, ...params });
  if (raw === null || raw === undefined || raw === "" || (Array.isArray(raw) && raw.length === 0)) return null;
  switch (field.type) {
    case "short_text":
    case "long_text":
    case "headline":
    case "link": {
      if (typeof raw !== "string") throw bad("expected text", "FIELD_EXPECTS_TEXT");
      const text = raw.trim();
      if (!text) return null;
      if (text.length > TEXT_LIMITS[field.type]!) throw bad(`at most ${TEXT_LIMITS[field.type]} characters`, "FIELD_TOO_LONG", { max: TEXT_LIMITS[field.type]! });
      if (field.type === "link" && !/^https?:\/\/[^\s]+$/i.test(text)) throw bad("expected a link starting with http:// or https://", "FIELD_EXPECTS_LINK");
      return { value: text, lat: null, lng: null };
    }
    case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n)) throw bad("expected a number", "FIELD_EXPECTS_NUMBER");
      return { value: n, lat: null, lng: null };
    }
    case "dropdown": {
      if (typeof raw !== "string" || !field.options.includes(raw)) throw bad("pick one of the options", "FIELD_PICK_OPTION");
      return { value: raw, lat: null, lng: null };
    }
    case "multi_select": {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((o) => typeof o === "string" && field.options.includes(o))) throw bad("pick from the options", "FIELD_PICK_OPTION");
      const chosen = field.options.filter((o) => list.includes(o));
      return chosen.length ? { value: chosen, lat: null, lng: null } : null;
    }
    case "location": {
      const loc = (typeof raw === "string" ? { label: raw } : raw) as Partial<LocationValue>;
      if (typeof loc !== "object" || typeof loc.label !== "string") throw bad("expected a place", "FIELD_EXPECTS_PLACE");
      const label = loc.label.trim();
      if (!label) return null;
      if (label.length > 255) throw bad("at most 255 characters", "FIELD_TOO_LONG", { max: 255 });
      const lat = loc.lat ?? null;
      const lng = loc.lng ?? null;
      if ((lat === null) !== (lng === null)) throw bad("give both latitude and longitude, or neither", "FIELD_COORDINATES_PAIR");
      if (lat !== null && (typeof lat !== "number" || lat < -90 || lat > 90)) throw bad("latitude is out of range", "FIELD_LATITUDE_RANGE");
      if (lng !== null && (typeof lng !== "number" || lng < -180 || lng > 180)) throw bad("longitude is out of range", "FIELD_LONGITUDE_RANGE");
      return { value: lat === null ? { label } : { label, lat, lng }, lat, lng };
    }
  }
}

export type FieldInput = { fieldId: string; value: unknown };

/**
 * Writes field values for one member. `may` says which fields this writer may fill in (members: the
 * editable ones, plus sign-up fields while applying; admins: all). Members cannot clear a required field.
 */
export async function saveFieldValues(
  tx: Conn,
  input: { actorId: string; fields: ProfileField[]; values: FieldInput[]; may: (f: ProfileField) => boolean; enforceRequired: boolean },
) {
  const changed: string[] = [];
  for (const { fieldId, value } of input.values) {
    const field = input.fields.find((f) => f.id === fieldId);
    if (!field) throw new DomainError("NOT_FOUND", "Profile field not found", "PROFILE_FIELD_NOT_FOUND");
    if (!input.may(field)) throw new DomainError("FORBIDDEN", `Only admins fill in "${field.label}"`, "ADMINS_FILL_FIELD", { field: field.label });
    const normalized = normalizeFieldValue(field, value);
    if (!normalized && field.required && input.enforceRequired) throw new DomainError("BAD_REQUEST", `${field.label} is required`, "FIELD_REQUIRED", { field: field.label });
    if (field.type === "headline") {
      await tx.update(actors).set({ headline: normalized ? (normalized.value as string) : null }).where(eq(actors.id, input.actorId));
    } else if (!normalized) {
      await tx.delete(profileFieldValues).where(and(eq(profileFieldValues.fieldId, field.id), eq(profileFieldValues.actorId, input.actorId)));
    } else {
      await tx
        .insert(profileFieldValues)
        .values({ fieldId: field.id, actorId: input.actorId, ...normalized })
        .onConflictDoUpdate({ target: [profileFieldValues.fieldId, profileFieldValues.actorId], set: { ...normalized, updatedAt: new Date() } });
    }
    changed.push(field.id);
  }
  return changed;
}

/** Required fields a member can fill in but has not (onboarding asks for them). */
export function missingRequired(fields: ProfileField[], values: Map<string, FieldValue> | undefined) {
  return fields.filter((f) => f.required && (f.memberEditable || f.onSignup) && !values?.has(f.id)).map((f) => f.id);
}

// --- Admin: field definitions ---------------------------------------------------------------------

type FieldSettings = {
  label?: string;
  description?: string | null;
  options?: string[];
  required?: boolean;
  onSignup?: boolean;
  memberEditable?: boolean;
  adminOnly?: boolean;
  showOnProfile?: boolean;
};

function checkOptions(type: FieldType, options: string[]) {
  if ((type === "dropdown" || type === "multi_select") && options.length < 1) throw new DomainError("BAD_REQUEST", "Add at least one option", "ADD_LEAST_OPTION");
  if (new Set(options).size !== options.length) throw new DomainError("BAD_REQUEST", "Options must be different", "OPTIONS_MUST_DIFFER");
}

async function loadField(ctx: Ctx, fieldId: string) {
  const [field] = await ctx.db
    .select()
    .from(profileFields)
    .where(and(eq(profileFields.id, fieldId), eq(profileFields.communityId, ctx.viewer.communityId)));
  if (!field) throw new DomainError("NOT_FOUND", "Profile field not found", "PROFILE_FIELD_NOT_FOUND");
  return field;
}

/** Field definitions: admins see all; members and agents the ones that are not admin-only. */
export async function listProfileFields(ctx: Ctx) {
  assertScope(ctx, "members.directory");
  const fields = await communityFields(ctx.db, ctx.viewer.communityId);
  return { items: fields.filter((f) => seesAdminOnly(ctx) || !f.adminOnly).map(presentField) };
}

export async function createProfileField(ctx: Ctx, input: FieldSettings & { type: FieldType; label: string }) {
  assertAdmin(ctx, "profileFields.write");
  const options = input.type === "dropdown" || input.type === "multi_select" ? (input.options ?? []).map((o) => o.trim()).filter(Boolean) : [];
  checkOptions(input.type, options);
  const existing = await communityFields(ctx.db, ctx.viewer.communityId);
  if (existing.length >= MAX_PROFILE_FIELDS) throw new DomainError("BAD_REQUEST", `At most ${MAX_PROFILE_FIELDS} profile fields`, "TOO_MANY_PROFILE_FIELDS", { max: MAX_PROFILE_FIELDS });
  if (input.type === "headline" && existing.some((f) => f.type === "headline")) throw new DomainError("CONFLICT", "There is already a headline field", "THERE_ALREADY_HEADLINE_FIELD");
  const field = await ctx.db.transaction(async (tx) => {
    const [field] = await tx
      .insert(profileFields)
      .values({
        communityId: ctx.viewer.communityId,
        type: input.type,
        label: input.label.trim(),
        description: input.description?.trim() || null,
        options,
        required: input.required ?? false,
        onSignup: input.onSignup ?? false,
        memberEditable: input.memberEditable ?? true,
        adminOnly: input.adminOnly ?? false,
        showOnProfile: input.showOnProfile ?? true,
        position: Math.max(-1, ...existing.map((f) => f.position)) + 1,
      })
      .returning();
    await audit(ctx, tx, "profileFields.create", "profile_field", field!.id, { label: field!.label, type: field!.type, adminOnly: field!.adminOnly });
    return field!;
  });
  return presentField(field);
}

/** Everything but the type can change (values would no longer fit another type). */
export async function updateProfileField(ctx: Ctx, input: FieldSettings & { fieldId: string }) {
  assertAdmin(ctx, "profileFields.write");
  const field = await loadField(ctx, input.fieldId);
  const options = input.options?.map((o) => o.trim()).filter(Boolean);
  if (options) checkOptions(field.type, options);
  const [updated] = await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .update(profileFields)
      .set({
        label: input.label?.trim(),
        description: input.description === undefined ? undefined : input.description?.trim() || null,
        options: field.type === "dropdown" || field.type === "multi_select" ? options : undefined,
        required: input.required,
        onSignup: input.onSignup,
        memberEditable: input.memberEditable,
        adminOnly: input.adminOnly,
        showOnProfile: input.showOnProfile,
      })
      .where(eq(profileFields.id, field.id))
      .returning();
    const { fieldId: _, ...changes } = input;
    await audit(ctx, tx, "profileFields.update", "profile_field", field.id, { label: rows[0]!.label, changes });
    return rows;
  });
  return presentField(updated!);
}

export async function deleteProfileField(ctx: Ctx, fieldId: string) {
  assertAdmin(ctx, "profileFields.write");
  const field = await loadField(ctx, fieldId);
  await ctx.db.transaction(async (tx) => {
    await tx.delete(profileFields).where(eq(profileFields.id, field.id));
    // A deleted field is no longer a default directory filter.
    await tx
      .update(schema.communities)
      .set({ directoryFilters: sql`coalesce((select jsonb_agg(k) from jsonb_array_elements_text(${schema.communities.directoryFilters}) k where k <> ${field.id}), '[]'::jsonb)` })
      .where(eq(schema.communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "profileFields.delete", "profile_field", field.id, { label: field.label });
  });
  return { ok: true as const };
}

export async function reorderProfileFields(ctx: Ctx, fieldIds: string[]) {
  assertAdmin(ctx, "profileFields.write");
  const fields = await communityFields(ctx.db, ctx.viewer.communityId);
  if (fieldIds.length !== fields.length || !fields.every((f) => fieldIds.includes(f.id))) {
    throw new DomainError("BAD_REQUEST", "List every profile field once", "LIST_EVERY_PROFILE_FIELD_ONCE");
  }
  await ctx.db.transaction(async (tx) => {
    for (const [position, id] of fieldIds.entries()) await tx.update(profileFields).set({ position }).where(eq(profileFields.id, id));
    await audit(ctx, tx, "profileFields.reorder", "community", ctx.viewer.communityId, { fieldIds });
  });
  return listProfileFields(ctx);
}

/** Asks members who have not filled in a (new) field to do so: a notification linking to their profile settings. */
export async function askMembersToFillField(ctx: Ctx, fieldId: string) {
  assertAdmin(ctx, "profileFields.write");
  const field = await loadField(ctx, fieldId);
  if (!field.memberEditable && !field.onSignup) throw new DomainError("BAD_REQUEST", "Members cannot fill in this field themselves", "MEMBERS_CANNOT_FILL_FIELD_THEMSELVES");
  const filled =
    field.type === "headline"
      ? and(isNotNull(actors.headline), ne(actors.headline, ""))
      : exists(
          ctx.db
            .select({ one: sql`1` })
            .from(profileFieldValues)
            .where(and(eq(profileFieldValues.fieldId, field.id), eq(profileFieldValues.actorId, actors.id))),
        );
  const people = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.kind, "human"), eq(actors.status, "active"), isNotNull(actors.userId), sql`not ${filled}`));
  await ctx.db.transaction(async (tx) => {
    await notify(tx, {
      recipientIds: people.map((p) => p.id),
      actorId: ctx.viewer.id,
      type: "profile.field_requested",
      subjectType: "profile_field",
      subjectId: field.id,
      data: { label: field.label },
    });
    await audit(ctx, tx, "profileFields.askMembers", "profile_field", field.id, { label: field.label, count: people.length });
  });
  return { notified: people.filter((p) => p.id !== ctx.viewer.id).length };
}

// --- A member's own profile -----------------------------------------------------------------------

type MemberLanguage = SupportedLanguage;

async function loadOwnActor(ctx: Ctx) {
  const [me] = await ctx.db.select().from(actors).where(eq(actors.id, ctx.viewer.id));
  if (!me) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return me;
}

/** Everything the profile editor needs: the basics, the fields the member sees with their values, and what is still missing. */
export async function getMyProfile(ctx: Ctx) {
  const [me, fields, [community]] = await Promise.all([
    loadOwnActor(ctx),
    communityFields(ctx.db, ctx.viewer.communityId),
    ctx.db.select({ defaultLanguage: communities.defaultLanguage }).from(communities).where(eq(communities.id, ctx.viewer.communityId)),
  ]);
  const values = (await fieldValuesOf(ctx.db, fields, [me.id])).get(me.id);
  const pending = ctx.viewer.status === "pending";
  return {
    displayName: me.displayName,
    handle: me.handle,
    avatarUrl: me.avatarUrl,
    headline: me.headline,
    bio: me.bio,
    showInDirectory: me.showInDirectory,
    timezone: me.timezone,
    timezoneAuto: !me.timezoneManual,
    language: me.language as MemberLanguage | null,
    defaultLanguage: (community?.defaultLanguage ?? "zh-CN") as MemberLanguage,
    fields: fields
      .filter((f) => f.memberEditable || values?.has(f.id) || (pending && f.onSignup))
      .map((f) => ({ field: presentField(f), value: values?.get(f.id) ?? null, editable: f.memberEditable || (pending && f.onSignup) })),
    missingRequired: missingRequired(fields, values),
  };
}

export async function updateMyProfile(
  ctx: Ctx,
  input: {
    displayName?: string;
    avatarUrl?: string | null;
    headline?: string | null;
    bio?: string | null;
    showInDirectory?: boolean;
    fields?: FieldInput[];
    /** A time zone the member picked (device reports stop changing it), or null to follow the device again. */
    timezone?: string | null;
    language?: MemberLanguage | null;
  },
) {
  assertScope(ctx, "profile.write");
  if (input.timezone && !isTimeZone(input.timezone)) throw new DomainError("BAD_REQUEST", "Unknown time zone", "UNKNOWN_TIME_ZONE");
  const fields = input.fields?.length ? await communityFields(ctx.db, ctx.viewer.communityId) : [];
  const pending = ctx.viewer.status === "pending";
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(actors)
      .set({
        displayName: input.displayName?.trim() || undefined,
        avatarUrl: input.avatarUrl === undefined ? undefined : input.avatarUrl || null,
        headline: input.headline === undefined ? undefined : input.headline?.trim() || null,
        bio: input.bio === undefined ? undefined : input.bio?.trim() || null,
        showInDirectory: input.showInDirectory,
        // Clearing keeps the last zone until the device reports again, so event times never go blank.
        ...(input.timezone === undefined ? {} : input.timezone ? { timezone: input.timezone, timezoneManual: true } : { timezoneManual: false }),
        language: input.language,
        updatedAt: new Date(),
      })
      .where(eq(actors.id, ctx.viewer.id));
    const changed = input.fields?.length
      ? await saveFieldValues(tx, {
          actorId: ctx.viewer.id,
          fields,
          values: input.fields,
          may: (f) => f.memberEditable || (pending && f.onSignup),
          enforceRequired: true,
        })
      : [];
    const { fields: _, ...basics } = input;
    await audit(ctx, tx, "profile.update", "actor", ctx.viewer.id, { ...basics, fieldIds: changed });
  });
  return getMyProfile(ctx);
}

/** Admins fill in (or correct) any field of a member, admin-only and non-editable ones included. People only. */
export async function setMemberFields(ctx: Ctx, input: { actorId: string; fields: FieldInput[] }) {
  assertAdmin(ctx, "profileFields.write");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "A person fills in members' profile fields", "PERSON_FILLS_MEMBERS_PROFILE_FIELDS");
  const [target] = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.id, input.actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const fields = await communityFields(ctx.db, ctx.viewer.communityId);
  await ctx.db.transaction(async (tx) => {
    const changed = await saveFieldValues(tx, { actorId: target.id, fields, values: input.fields, may: () => true, enforceRequired: false });
    await audit(ctx, tx, "profileFields.setMemberValues", "actor", target.id, { fieldIds: changed });
  });
  return getMemberProfile(ctx, target.id);
}

// --- Someone's profile ----------------------------------------------------------------------------

/** A member of the viewer's community whose profile can be shown: active ones, or anyone for admins. */
async function loadProfileActor(ctx: Ctx, actorId: string) {
  const [actor] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!actor || (actor.status !== "active" && !seesAdminOnly(ctx) && actor.id !== ctx.viewer.id)) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return actor;
}

/**
 * A profile page (or hover card): who they are, tags, online status, the profile fields the viewer may
 * see, follows, and whether the viewer can message them. Members hidden from the directory still have a
 * profile reachable from their posts.
 */
export async function getMemberProfile(ctx: Ctx, actorId: string) {
  assertScope(ctx, "members.directory");
  const actor = await loadProfileActor(ctx, actorId);
  const isMe = actor.id === ctx.viewer.id;
  const [summaries, fields, counts, mine, agent, dm] = await Promise.all([
    loadActorSummaries(ctx, [actor.id]),
    communityFields(ctx.db, ctx.viewer.communityId),
    Promise.all([
      ctx.db.select({ n: count() }).from(memberFollows).where(eq(memberFollows.followedId, actor.id)),
      ctx.db.select({ n: count() }).from(memberFollows).where(eq(memberFollows.followerId, actor.id)),
    ]),
    ctx.db
      .select({ id: memberFollows.followedId })
      .from(memberFollows)
      .where(and(eq(memberFollows.followerId, ctx.viewer.id), eq(memberFollows.followedId, actor.id))),
    actor.kind === "agent" ? ctx.db.select().from(agents).where(eq(agents.actorId, actor.id)) : [],
    isMe ? null : messageHint(ctx, actor.id),
  ]);
  const visible = fields.filter((f) => seesFieldValue(ctx, f, actor.id) && (f.showOnProfile || isMe || seesAdminOnly(ctx)));
  const values = (await fieldValuesOf(ctx.db, visible, [actor.id])).get(actor.id);
  const owner = agent[0]?.ownerActorId ? (await loadActorSummaries(ctx, [agent[0].ownerActorId])).get(agent[0].ownerActorId) ?? null : null;
  return {
    actor: summaries.get(actor.id)!,
    role: actor.role,
    bio: actor.bio,
    joinedAt: actor.joinedAt,
    online: { status: onlineStatus(actor.lastSeenAt), lastSeenAt: actor.lastSeenAt },
    fields: visible.flatMap((f) => (values?.has(f.id) ? [{ field: { id: f.id, type: f.type, label: f.label, adminOnly: f.adminOnly }, value: values.get(f.id)! }] : [])),
    followerCount: counts[0][0]?.n ?? 0,
    followingCount: counts[1][0]?.n ?? 0,
    isFollowing: mine.length > 0,
    isMe,
    /** The member's own privacy switch, shown to themselves and admins. */
    showInDirectory: isMe || seesAdminOnly(ctx) ? actor.showInDirectory : null,
    /** Why the viewer cannot message them right now (a hint; opening the DM re-checks), or null. */
    messageRestriction: dm,
    agent: actor.kind === "agent" ? { description: agent[0]?.description ?? null, owner } : null,
    /** Gamification level and points (people only; agents never earn points). */
    level: actor.kind === "agent" ? null : await memberLevel(ctx, actor.id),
  };
}

async function memberLevel(ctx: Ctx, actorId: string) {
  const [[row], [community]] = await Promise.all([
    ctx.db.select({ points: memberPoints.points, level: memberPoints.level }).from(memberPoints).where(eq(memberPoints.actorId, actorId)),
    ctx.db.select({ levels: communities.levels }).from(communities).where(eq(communities.id, ctx.viewer.communityId)),
  ]);
  const level = row?.level ?? 1;
  const { name, renamed } = levelDefs(community?.levels ?? [], await viewerLanguage(ctx))[level - 1]!;
  return { level, name, renamed, points: row?.points ?? 0 };
}

async function messageHint(ctx: Ctx, otherId: string) {
  const [profiles, community, blocks] = await Promise.all([loadDmProfiles(ctx, [ctx.viewer.id, otherId]), loadDmCommunity(ctx), blockPairs(ctx, [otherId])]);
  const me = profiles.get(ctx.viewer.id);
  const them = profiles.get(otherId);
  if (!me || !them) return null;
  return dmRestriction(me, them, community, { blocks, toHasWritten: false });
}

// --- Following members ----------------------------------------------------------------------------

/** Follow a member: hear when they post (in spaces the follower can read). */
export async function followMember(ctx: Ctx, actorId: string) {
  assertScope(ctx, "members.follow");
  if (actorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot follow yourself", "CANNOT_FOLLOW_YOURSELF");
  const [target] = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")));
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const me = await loadOwnActor(ctx);
  if (me.connectionRequestsDisabled) throw new DomainError("FORBIDDEN", "An admin or moderator turned off following for you", "ADMIN_MODERATOR_TURNED_OFF_FOLLOWING");
  if ((await blockPairs(ctx, [target.id])).size) throw new DomainError("FORBIDDEN", "You cannot follow this member", "CANNOT_FOLLOW_MEMBER");
  await ctx.db.transaction(async (tx) => {
    const added = await tx.insert(memberFollows).values({ followerId: ctx.viewer.id, followedId: target.id }).onConflictDoNothing().returning();
    if (added.length) await audit(ctx, tx, "members.follow", "actor", target.id);
  });
  return { following: true };
}

export async function unfollowMember(ctx: Ctx, actorId: string) {
  assertScope(ctx, "members.follow");
  await ctx.db.transaction(async (tx) => {
    const removed = await tx
      .delete(memberFollows)
      .where(and(eq(memberFollows.followerId, ctx.viewer.id), eq(memberFollows.followedId, actorId)))
      .returning();
    if (removed.length) await audit(ctx, tx, "members.unfollow", "actor", actorId);
  });
  return { following: false };
}

/** Followers of an author, for "new post" notifications (the caller narrows them to the space's audience). */
export async function followersOf(db: Conn, actorId: string) {
  const rows = await db.select({ id: memberFollows.followerId }).from(memberFollows).where(eq(memberFollows.followedId, actorId));
  return rows.map((r) => r.id);
}

// --- Activity: stream and heatmap -----------------------------------------------------------------

/** Spaces whose content the viewer can read (open, joined, or any for staff), narrowed by an API key's spaces. */
function readableSpaces(ctx: Ctx) {
  const scoped = ctx.viewer.scopes?.spaceIds;
  return ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        eq(spaces.communityId, ctx.viewer.communityId),
        isNull(spaces.deletedAt),
        isStaff(ctx)
          ? undefined
          : or(
              eq(spaces.visibility, "open"),
              exists(
                ctx.db
                  .select({ one: sql`1` })
                  .from(spaceMembers)
                  .where(and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.actorId, ctx.viewer.id))),
              ),
            ),
        scoped ? inArray(spaces.id, scoped) : undefined,
      ),
    );
}

/** Published posts by the member that the viewer may see on their profile (listing one there tells who wrote it). */
const visiblePosts = (ctx: Ctx, actorId: string) =>
  and(
    eq(posts.authorId, actorId),
    eq(posts.status, "published"),
    isNull(posts.deletedAt),
    inArray(posts.spaceId, readableSpaces(ctx)),
    authorVisible(ctx),
  );

/** Published comments by the member on posts the viewer may see (not in hidden comment sections). */
const visibleComments = (ctx: Ctx, actorId: string) =>
  and(
    eq(comments.authorId, actorId),
    eq(comments.status, "published"),
    isNull(comments.deletedAt),
    exists(
      ctx.db
        .select({ one: sql`1` })
        .from(posts)
        .where(
          and(
            eq(posts.id, comments.postId),
            eq(posts.status, "published"),
            isNull(posts.deletedAt),
            inArray(posts.spaceId, readableSpaces(ctx)),
            isStaff(ctx) ? undefined : eq(posts.commentsHidden, false),
          ),
        ),
    ),
  );

/** The opening of what they wrote, as a feed card cuts it; a text with no prose (a picture, code) falls back to its plain text. */
const activityExcerpt = (body: unknown, bodyText: string) => postExcerpt(body as { content?: unknown[] }).text || clipExcerpt(previewText(bodyText)).text;

/** The member's posts and comments the viewer can see, newest first. Content in spaces the viewer cannot read never shows. */
export async function memberActivity(ctx: Ctx, input: { actorId: string; cursor?: string; limit: number }) {
  assertScope(ctx, "members.directory");
  const actor = await loadProfileActor(ctx, input.actorId);
  const [postRows, commentRows] = await Promise.all([
    ctx.db
      .select({ id: posts.id, spaceId: posts.spaceId, title: posts.title, body: posts.body, bodyText: posts.bodyText, at: sql<Date>`coalesce(${posts.publishedAt}, ${posts.createdAt})` })
      .from(posts)
      .where(and(visiblePosts(ctx, actor.id), input.cursor ? lt(posts.id, input.cursor) : undefined))
      .orderBy(desc(posts.id))
      .limit(input.limit + 1),
    ctx.db
      .select({ id: comments.id, postId: comments.postId, body: comments.body, bodyText: comments.bodyText, at: comments.createdAt, spaceId: posts.spaceId, postTitle: posts.title, postText: posts.bodyText })
      .from(comments)
      .innerJoin(posts, eq(posts.id, comments.postId))
      .where(and(visibleComments(ctx, actor.id), input.cursor ? lt(comments.id, input.cursor) : undefined))
      .orderBy(desc(comments.id))
      .limit(input.limit + 1),
  ]);
  const merged = [
    ...postRows.map((p) => ({ kind: "post" as const, id: p.id, spaceId: p.spaceId, at: new Date(p.at), excerpt: activityExcerpt(p.body, p.bodyText), post: { id: p.id, title: p.title ?? activityExcerpt(p.body, p.bodyText).slice(0, 60) } })),
    ...commentRows.map((c) => ({ kind: "comment" as const, id: c.id, spaceId: c.spaceId, at: c.at, excerpt: activityExcerpt(c.body, c.bodyText), post: { id: c.postId, title: c.postTitle ?? previewText(c.postText).slice(0, 60) } })),
  ].sort((a, b) => (a.id < b.id ? 1 : -1));
  const page = merged.slice(0, input.limit);
  const spaceRows = page.length
    ? await ctx.db.select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji }).from(spaces).where(inArray(spaces.id, [...new Set(page.map((i) => i.spaceId))]))
    : [];
  const spaceOf = new Map(spaceRows.map((s) => [s.id, s]));
  return {
    items: page.map(({ spaceId, ...item }) => ({ ...item, space: spaceOf.get(spaceId)! })),
    nextCursor: merged.length > input.limit ? page.at(-1)!.id : null,
  };
}

const HEATMAP_DAYS = 365;

/** Posts and comments per day (UTC) over the last 12 months, counting only what the viewer can see. */
export async function memberHeatmap(ctx: Ctx, actorId: string) {
  assertScope(ctx, "members.directory");
  const actor = await loadProfileActor(ctx, actorId);
  const to = new Date();
  const from = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()) - (HEATMAP_DAYS - 1) * 86_400_000);
  const postDay = sql<string>`to_char(coalesce(${posts.publishedAt}, ${posts.createdAt}) at time zone 'UTC', 'YYYY-MM-DD')`;
  const commentDay = sql<string>`to_char(${comments.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const [postDays, commentDays] = await Promise.all([
    ctx.db
      .select({ day: postDay, n: count() })
      .from(posts)
      .where(and(visiblePosts(ctx, actor.id), sql`coalesce(${posts.publishedAt}, ${posts.createdAt}) >= ${from.toISOString()}::timestamptz`))
      .groupBy(postDay),
    ctx.db
      .select({ day: commentDay, n: count() })
      .from(comments)
      .where(and(visibleComments(ctx, actor.id), gte(comments.createdAt, from)))
      .groupBy(commentDay),
  ]);
  const days = new Map<string, number>();
  for (const r of [...postDays, ...commentDays]) days.set(r.day, (days.get(r.day) ?? 0) + r.n);
  const list = [...days].map(([date, n]) => ({ date, count: n })).sort((a, b) => a.date.localeCompare(b.date));
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10), days: list, total: list.reduce((s, d) => s + d.count, 0) };
}

