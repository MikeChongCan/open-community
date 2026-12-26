import { and, asc, count, desc, eq, gt, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { LOCALES } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { actorLanguages, viewerLanguage, type EmailLanguage } from "./email-language";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { rankedInDirectory } from "./directory";
import { assertAdmin, assertScope, viewableSpaceIds } from "./permissions";

const { actors, communities, courses, memberPoints, outboxEvents, pointEvents, reactions, spaces } = schema;

/**
 * Gamification (issue #10, after other community platforms):
 * - Points come only from likes received: a person's like on someone else's post or comment is 1 point.
 *   Several emoji from one person on the same post or comment count once; chat messages earn nothing.
 * - Agents take no part: they never earn points or levels and are never ranked, and their likes (also when
 *   acting for a member) give nobody points, so likes cannot be farmed with agents. Self-likes give nothing.
 * - The ledger (`point_events`) is the source of truth; `member_points` holds each member's total and level.
 * - Nine levels per community; admins rename them, change the thresholds and reset points.
 * - Levels can gate posting in a space, writing in a chat space and starting DMs (`level >= N`).
 */

export const LEVEL_COUNT = 9;
/** Skool's thresholds: quick at first, then steep. */
export const DEFAULT_LEVEL_POINTS = [0, 5, 20, 65, 155, 515, 2_015, 8_015, 33_015] as const;

export type StoredLevel = { name: string | null; minPoints: number };
export type LevelDef = { level: number; name: string; renamed: boolean; minPoints: number };

export const defaultLevelName = (level: number, language: EmailLanguage = "en") => translate(language, /* i18n */ { id: "Level {level}", comment: "Default name of a gamification level" }, { level });

/** The community's nine levels, unnamed ones named in `language`; anything not set (an empty list) is the default. */
export function levelDefs(stored: StoredLevel[], language: EmailLanguage = "en"): LevelDef[] {
  const custom = stored.length === LEVEL_COUNT;
  return DEFAULT_LEVEL_POINTS.map((points, i) => {
    const own = custom ? stored[i]!.name?.trim() : undefined;
    // A stored default, in whichever language it was saved from, is not a name of its own.
    const renamed = !!own && !LOCALES.some((l) => own === defaultLevelName(i + 1, l));
    return { level: i + 1, name: renamed ? own : defaultLevelName(i + 1, language), renamed, minPoints: custom ? stored[i]!.minPoints : points };
  });
}

export function levelFor(points: number, defs: LevelDef[]) {
  let level = 1;
  for (const d of defs) if (points >= d.minPoints) level = d.level;
  return level;
}

/** "Level 3", or "Level 3 · Regular" when renamed (`d` built with the same `language`). */
export const levelLabel = (d: LevelDef, language: EmailLanguage = "en") => (d.renamed ? `${defaultLevelName(d.level, language)} · ${d.name}` : d.name);

async function communityLevels(db: Conn | Tx, communityId: string, language: EmailLanguage = "en") {
  const [c] = await db.select({ levels: communities.levels, dmMinLevel: communities.dmMinLevel }).from(communities).where(eq(communities.id, communityId));
  return { defs: levelDefs(c?.levels ?? [], language), dmMinLevel: c?.dmMinLevel ?? 1 };
}

// --- Earning points -------------------------------------------------------------------------------

/**
 * Called in the transaction that adds or removes a reaction: writes like_received / like_removed to the
 * ledger and moves the owner's total and level. A like is counted when the person's first reaction lands
 * on the subject and taken back when their last one goes; a like from before a reset is not taken back again.
 */
export async function recordLike(ctx: Ctx, tx: Tx, like: { subjectType: string; subjectId: string; ownerId: string | null; added: boolean }) {
  if (like.subjectType !== "post" && like.subjectType !== "comment") return;
  if (!like.ownerId || like.ownerId === ctx.viewer.id) return;
  if (ctx.viewer.kind === "agent" || ctx.viewer.viaAgentId) return;
  const [owner] = await tx.select({ kind: actors.kind, communityId: actors.communityId }).from(actors).where(eq(actors.id, like.ownerId));
  if (!owner || owner.kind !== "human" || owner.communityId !== ctx.viewer.communityId) return;
  const [mine] = await tx
    .select({ n: count() })
    .from(reactions)
    .where(
      and(
        eq(reactions.subjectType, like.subjectType),
        eq(reactions.subjectId, like.subjectId),
        eq(reactions.actorId, ctx.viewer.id),
      ),
    );
  if (like.added ? mine!.n !== 1 : mine!.n !== 0) return;
  const [standing] = await tx.select({ resetAt: memberPoints.resetAt }).from(memberPoints).where(eq(memberPoints.actorId, like.ownerId));
  const [last] = await tx
    .select({ kind: pointEvents.kind, createdAt: pointEvents.createdAt })
    .from(pointEvents)
    .where(
      and(
        eq(pointEvents.actorId, like.ownerId),
        eq(pointEvents.subjectId, like.subjectId),
        eq(pointEvents.giverId, ctx.viewer.id),
        inArray(pointEvents.kind, ["like_received", "like_removed"]),
      ),
    )
    .orderBy(desc(pointEvents.createdAt), desc(pointEvents.id))
    .limit(1);
  const counted = last?.kind === "like_received" && (!standing?.resetAt || last.createdAt >= standing.resetAt);
  if (like.added === counted) return;
  const points = like.added ? 1 : -1;
  await tx.insert(pointEvents).values({
    communityId: owner.communityId,
    actorId: like.ownerId,
    kind: like.added ? "like_received" : "like_removed",
    points,
    giverId: ctx.viewer.id,
    subjectType: like.subjectType,
    subjectId: like.subjectId,
  });
  // The upsert locks the row, so concurrent likes add up; `level` is still the level before this like.
  const [row] = await tx
    .insert(memberPoints)
    .values({ actorId: like.ownerId, communityId: owner.communityId, points })
    .onConflictDoUpdate({ target: memberPoints.actorId, set: { points: sql`${memberPoints.points} + ${points}`, updatedAt: new Date() } })
    .returning({ points: memberPoints.points, level: memberPoints.level });
  const { defs } = await communityLevels(tx, owner.communityId);
  const level = levelFor(row!.points, defs);
  if (level === row!.level) return;
  await tx.update(memberPoints).set({ level }).where(eq(memberPoints.actorId, like.ownerId));
  if (level < row!.level) return;
  // The notification keeps the level's name in the owner's language.
  const language = (await actorLanguages(tx, [like.ownerId])).get(like.ownerId) ?? "en";
  const def = levelDefs((await tx.select({ levels: communities.levels }).from(communities).where(eq(communities.id, owner.communityId)))[0]?.levels ?? [], language)[level - 1]!;
  await notify(tx, {
    recipientIds: [like.ownerId],
    actorId: ctx.viewer.id,
    type: "level.up",
    subjectType: "member",
    subjectId: like.ownerId,
    data: { level, name: levelLabel(def, language) },
  });
  await tx.insert(outboxEvents).values({
    type: "gamification.level_up",
    payload: { actorId: like.ownerId, communityId: owner.communityId, level, points: row!.points },
  });
}

/** Re-derives every member's level from their points (after the thresholds change). */
async function recomputeLevels(tx: Tx, communityId: string, defs: LevelDef[]) {
  const cases = [...defs].reverse().map((d) => sql`when ${memberPoints.points} >= ${d.minPoints} then ${d.level}`);
  await tx
    .update(memberPoints)
    .set({ level: sql`case ${sql.join(cases, sql` `)} else 1 end` })
    .where(eq(memberPoints.communityId, communityId));
}

// --- Levels and what they unlock ------------------------------------------------------------------

/** The nine levels with how many members are at each and what each unlocks, and the viewer's own points. */
export async function getGamification(ctx: Ctx) {
  assertScope(ctx, "gamification.read");
  const cid = ctx.viewer.communityId;
  const level = sql<number>`coalesce(${memberPoints.level}, 1)`;
  const language = await viewerLanguage(ctx);
  const [{ defs, dmMinLevel }, perLevel, gated, mine] = await Promise.all([
    communityLevels(ctx.db, cid, language),
    ctx.db
      .select({ level, n: count() })
      .from(actors)
      .leftJoin(memberPoints, eq(memberPoints.actorId, actors.id))
      .where(and(rankedInDirectory(cid), eq(actors.kind, "human")))
      .groupBy(level),
    ctx.db
      .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, type: spaces.type, writeMinLevel: spaces.writeMinLevel })
      .from(spaces)
      .where(and(eq(spaces.communityId, cid), isNull(spaces.deletedAt), gt(spaces.writeMinLevel, 1)))
      .orderBy(asc(spaces.position)),
    ctx.viewer.kind === "human"
      ? ctx.db.select({ points: memberPoints.points, level: memberPoints.level }).from(memberPoints).where(eq(memberPoints.actorId, ctx.viewer.id))
      : null,
  ]);
  // Courses that open at a level (access "level").
  const gatedCourses = await ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, minLevel: courses.minLevel })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(and(eq(spaces.communityId, cid), isNull(spaces.deletedAt), eq(courses.access, "level"), gt(courses.minLevel, 1)))
    .orderBy(asc(spaces.position));
  // Only spaces the viewer can see are listed, so a secret space never shows up here.
  const visible = await viewableSpaceIds(ctx, [...gated.map((s) => s.id), ...gatedCourses.map((c) => c.id)]);
  const counts = new Map(perLevel.map((r) => [Number(r.level), r.n]));
  const me = mine ? { points: mine[0]?.points ?? 0, level: mine[0]?.level ?? 1 } : null;
  return {
    levels: defs.map((d) => ({
      ...d,
      memberCount: counts.get(d.level) ?? 0,
      unlocks: [
        ...gated
          .filter((s) => s.writeMinLevel === d.level && visible.has(s.id))
          .map((s) => ({ kind: "space" as const, space: { id: s.id, name: s.name, emoji: s.emoji, type: s.type } })),
        ...gatedCourses
          .filter((c) => c.minLevel === d.level && visible.has(c.id))
          .map((c) => ({ kind: "course" as const, course: { id: c.id, name: c.name, emoji: c.emoji } })),
        ...(dmMinLevel === d.level ? [{ kind: "dms" as const }] : []),
      ],
    })),
    me: me ? { ...me, nextLevelAt: defs[me.level]?.minPoints ?? null } : null,
    dmMinLevel,
  };
}

/** Rename levels and change their thresholds (admins). Every member's level is re-derived from their points. */
export async function updateGamificationSettings(ctx: Ctx, input: { levels?: StoredLevel[] }) {
  assertAdmin(ctx, "gamification.manage");
  if (input.levels) {
    const levels = input.levels.map((l) => ({ name: l.name?.trim() || null, minPoints: l.minPoints }));
    if (levels.length !== LEVEL_COUNT) throw new DomainError("BAD_REQUEST", `There are ${LEVEL_COUNT} levels`, "LEVEL_COUNT", { count: LEVEL_COUNT });
    if (levels[0]!.minPoints !== 0) throw new DomainError("BAD_REQUEST", "Level 1 starts at 0 points", "LEVEL_1_STARTS_0_POINTS");
    for (let i = 1; i < levels.length; i++) {
      if (levels[i]!.minPoints <= levels[i - 1]!.minPoints) throw new DomainError("BAD_REQUEST", `Level ${i + 1} needs more points than level ${i}`, "LEVEL_POINTS_ORDER", { level: i + 1, previous: i });
    }
    await ctx.db.transaction(async (tx) => {
      await tx.update(communities).set({ levels, updatedAt: new Date() }).where(eq(communities.id, ctx.viewer.communityId));
      await recomputeLevels(tx, ctx.viewer.communityId, levelDefs(levels));
      await audit(ctx, tx, "gamification.settings", "community", ctx.viewer.communityId, { levels });
    });
  }
  return getGamification(ctx);
}

/**
 * Reset points to 0 for one member or for everyone (human admins only; an agent may suggest it). The ledger
 * keeps the history: a `reset` event cancels the total, and leaderboard windows count only later likes.
 */
export async function resetPoints(ctx: Ctx, input: { actorId?: string }) {
  assertAdmin(ctx, "gamification.manage");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Agents can suggest resetting points; an admin does it", "AGENTS_SUGGEST_RESETTING_POINTS_ADMIN_DOES");
  const cid = ctx.viewer.communityId;
  if (input.actorId) {
    const [target] = await ctx.db.select({ id: actors.id }).from(actors).where(and(eq(actors.id, input.actorId), eq(actors.communityId, cid)));
    if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  }
  const scope = and(eq(memberPoints.communityId, cid), input.actorId ? eq(memberPoints.actorId, input.actorId) : undefined);
  const members = await ctx.db.transaction(async (tx) => {
    const rows = await tx.select({ actorId: memberPoints.actorId, points: memberPoints.points }).from(memberPoints).where(scope).for("update");
    const nonZero = rows.filter((r) => r.points !== 0);
    if (nonZero.length) {
      await tx.insert(pointEvents).values(nonZero.map((r) => ({ communityId: cid, actorId: r.actorId, kind: "reset" as const, points: -r.points, giverId: ctx.viewer.id })));
    }
    await tx.update(memberPoints).set({ points: 0, level: 1, resetAt: new Date(), updatedAt: new Date() }).where(scope);
    await audit(ctx, tx, "gamification.reset", input.actorId ? "actor" : "community", input.actorId ?? cid, { members: nonZero.length });
    return nonZero.length;
  });
  return { ok: true as const, members };
}

// --- Leaderboard ----------------------------------------------------------------------------------

export type LeaderboardWindow = "7d" | "30d" | "all";
const WINDOW_DAYS = { "7d": 7, "30d": 30 } as const;

/**
 * Points from likes received in the last 7 or 30 days, or all time. Admins, agents and members hidden from
 * the directory are not ranked. Ties share a rank (1, 2, 2, 4).
 */
export async function getLeaderboard(ctx: Ctx, input: { window: LeaderboardWindow; limit: number }) {
  assertScope(ctx, "gamification.read");
  const ranked = rankedMembers(ctx, input.window);
  const [top, mine] = await Promise.all([
    ctx.db.select().from(ranked).orderBy(asc(ranked.rank), asc(ranked.actorId)).limit(input.limit),
    ctx.db.select().from(ranked).where(eq(ranked.actorId, ctx.viewer.id)),
  ]);
  const people = await loadActorSummaries(ctx, [...top.map((r) => r.actorId), ...mine.map((r) => r.actorId)]);
  const entry = (r: { actorId: string; points: number; rank: number }) => ({ rank: Number(r.rank), actor: people.get(r.actorId)!, points: Number(r.points) });
  return { window: input.window, items: top.map(entry), me: mine[0] ? entry(mine[0]) : null };
}

function rankedMembers(ctx: Ctx, window: LeaderboardWindow) {
  const eligible = and(rankedInDirectory(ctx.viewer.communityId), eq(actors.kind, "human"), ne(actors.role, "admin"))!;
  if (window === "all") {
    const totals = ctx.db
      .select({ actorId: memberPoints.actorId, points: memberPoints.points })
      .from(memberPoints)
      .innerJoin(actors, eq(actors.id, memberPoints.actorId))
      .where(and(eligible, gt(memberPoints.points, 0)))
      .as("totals");
    return ctx.db
      .select({ actorId: totals.actorId, points: totals.points, rank: sql<number>`rank() over (order by ${totals.points} desc)`.as("rank") })
      .from(totals)
      .as("ranked");
  }
  const since = new Date(Date.now() - WINDOW_DAYS[window] * 86_400_000);
  const sum = sql<number>`sum(${pointEvents.points})::int`;
  const totals = ctx.db
    .select({ actorId: pointEvents.actorId, points: sum.as("points") })
    .from(pointEvents)
    .innerJoin(actors, eq(actors.id, pointEvents.actorId))
    .leftJoin(memberPoints, eq(memberPoints.actorId, pointEvents.actorId))
    .where(
      and(
        eligible,
        eq(pointEvents.communityId, ctx.viewer.communityId),
        inArray(pointEvents.kind, ["like_received", "like_removed"]),
        gte(pointEvents.createdAt, since),
        // After a reset only later likes count.
        or(isNull(memberPoints.resetAt), gte(pointEvents.createdAt, memberPoints.resetAt)),
      ),
    )
    .groupBy(pointEvents.actorId)
    .having(gt(sum, 0))
    .as("totals");
  return ctx.db
    .select({ actorId: totals.actorId, points: totals.points, rank: sql<number>`rank() over (order by ${totals.points} desc)`.as("rank") })
    .from(totals)
    .as("ranked");
}
