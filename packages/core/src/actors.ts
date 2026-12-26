import type { Language as SupportedLanguage } from "@terminus/contract";
import { matchLocale } from "@terminus/i18n";
import { eq, inArray } from "drizzle-orm";
import { schema } from "@terminus/db";
import type { Ctx } from "./context";
import { tagsOfActors, type MemberTagRef } from "./member-tags";

const { actors, communities, memberPoints } = schema;

export type ActorSummary = Pick<
  typeof actors.$inferSelect,
  "id" | "kind" | "handle" | "displayName" | "avatarUrl" | "headline"
> & {
  /** Community role; human admins and moderators cannot be blocked. */
  role?: (typeof actors.$inferSelect)["role"];
  /** Member tags shown next to the name (public ones; admins also see admin-only ones). */
  tags?: MemberTagRef[];
  /** Gamification level (1–9) for the badge at the bottom-right of the avatar; null for agents. */
  level?: number | null;
  /** A person imported from another platform who has not signed in yet: no presence, no DMs, no @mention suggestions. */
  unclaimed?: boolean;
};

export async function loadActorSummaries(ctx: Ctx, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map<string, ActorSummary>();
  const rows = await ctx.db
    .select({
      id: actors.id,
      kind: actors.kind,
      handle: actors.handle,
      displayName: actors.displayName,
      avatarUrl: actors.avatarUrl,
      headline: actors.headline,
      role: actors.role,
      userId: actors.userId,
      importedFrom: actors.importedFrom,
      level: memberPoints.level,
    })
    .from(actors)
    .leftJoin(memberPoints, eq(memberPoints.actorId, actors.id))
    .where(inArray(actors.id, unique));
  const tags = await tagsOfActors(ctx, unique);
  return new Map<string, ActorSummary>(
    rows.map(({ userId, importedFrom, ...r }) => [r.id, { ...r, level: r.kind === "agent" ? null : (r.level ?? 1), tags: tags.get(r.id) ?? [], ...(r.kind === "human" && !userId && importedFrom ? { unclaimed: true } : {}) }]),
  );
}

export async function getMe(ctx: Ctx) {
  const map = await loadActorSummaries(ctx, [ctx.viewer.id]);
  const me = map.get(ctx.viewer.id)!;
  const [row] = await ctx.db
    .select({ timezone: actors.timezone, language: actors.language, defaultLanguage: communities.defaultLanguage, community: { id: communities.id, slug: communities.slug, name: communities.name, timezone: communities.timezone } })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(eq(actors.id, ctx.viewer.id));
  return { ...me, role: ctx.viewer.role, status: ctx.viewer.status ?? ("active" as const), communityId: ctx.viewer.communityId, community: row!.community, timezone: row!.timezone, language: (matchLocale(row!.language) ?? matchLocale(row!.defaultLanguage) ?? "en") as SupportedLanguage, memberLanguage: matchLocale(row!.language) };
}
