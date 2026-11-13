import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import type { Language } from "@terminus/contract";

export type EmailLanguage = Language;

/** Normalize stored and legacy language tags for email. */
export function emailLanguage(value: string | null | undefined): EmailLanguage {
  return value?.toLowerCase().startsWith("en") ? "en" : "zh-CN";
}

/** Resolve members' languages in one query. */
export async function actorLanguages(db: Db, actorIds: string[]): Promise<Map<string, EmailLanguage>> {
  if (!actorIds.length) return new Map();
  const { actors, communities } = schema;
  const rows = await db.select({ id: actors.id, language: sql<string>`coalesce(${actors.language}, ${communities.defaultLanguage})` })
    .from(actors).innerJoin(communities, eq(actors.communityId, communities.id)).where(inArray(actors.id, actorIds));
  return new Map(rows.map((row) => [row.id, emailLanguage(row.language)]));
}

/** Resolve a community's default language. */
export async function communityLanguage(db: Db, communityId?: string, slug?: string): Promise<EmailLanguage> {
  const c = schema.communities;
  const [row] = await db.select({ language: c.defaultLanguage }).from(c)
    .where(communityId ? eq(c.id, communityId) : slug ? eq(c.slug, slug) : undefined).orderBy(asc(c.createdAt)).limit(1);
  return emailLanguage(row?.language);
}

/** Resolve the language for an address, falling back to the community default. */
export async function languageForEmail(db: Db, email: string, communitySlug?: string): Promise<EmailLanguage> {
  const { users, actors, communities } = schema;
  const [row] = await db.select({ language: sql<string>`coalesce(${actors.language}, ${communities.defaultLanguage})` })
    .from(users).innerJoin(actors, eq(actors.userId, users.id)).innerJoin(communities, eq(actors.communityId, communities.id))
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, communitySlug ? eq(communities.slug, communitySlug) : undefined))
    .orderBy(sql`${actors.lastSeenAt} desc nulls last`, desc(actors.createdAt)).limit(1);
  return row ? emailLanguage(row.language) : communityLanguage(db, undefined, communitySlug);
}
