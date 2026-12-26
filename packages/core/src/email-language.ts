import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { matchLocale, type Locale } from "@terminus/i18n";

/** The language a member reads server-generated text in (emails, notifications, digests, calendar invites). */
export type EmailLanguage = Locale;

/** Normalize stored and legacy language tags ("zh", "en-US", "zh-Hant") to a supported locale; unknown: English. */
export function emailLanguage(value: string | null | undefined): EmailLanguage {
  return matchLocale(value) ?? "en";
}

/** Resolve members' languages in one query. */
export async function actorLanguages(db: Conn, actorIds: string[]): Promise<Map<string, EmailLanguage>> {
  if (!actorIds.length) return new Map();
  const { actors, communities } = schema;
  const rows = await db.select({ id: actors.id, language: sql<string>`coalesce(${actors.language}, ${communities.defaultLanguage})` })
    .from(actors).innerJoin(communities, eq(actors.communityId, communities.id)).where(inArray(actors.id, actorIds));
  return new Map(rows.map((row) => [row.id, emailLanguage(row.language)]));
}

/** Resolve a community's default language. */
export async function communityLanguage(db: Conn, communityId?: string, slug?: string): Promise<EmailLanguage> {
  const c = schema.communities;
  const [row] = await db.select({ language: c.defaultLanguage }).from(c)
    .where(communityId ? eq(c.id, communityId) : slug ? eq(c.slug, slug) : undefined).orderBy(asc(c.createdAt)).limit(1);
  return emailLanguage(row?.language);
}

/** Resolve the language for an address, falling back to the community default. */
export async function languageForEmail(db: Conn, email: string, communitySlug?: string): Promise<EmailLanguage> {
  const { users, actors, communities } = schema;
  const [row] = await db.select({ language: sql<string>`coalesce(${actors.language}, ${communities.defaultLanguage})` })
    .from(users).innerJoin(actors, eq(actors.userId, users.id)).innerJoin(communities, eq(actors.communityId, communities.id))
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, communitySlug ? eq(communities.slug, communitySlug) : undefined))
    .orderBy(sql`${actors.lastSeenAt} desc nulls last`, desc(actors.createdAt)).limit(1);
  return row ? emailLanguage(row.language) : communityLanguage(db, undefined, communitySlug);
}

/** The language of the requesting app, else the viewer's own, else their community's default: for labels in API responses. */
export async function viewerLanguage(ctx: { db: Conn; viewer: { id: string; communityId: string }; locale?: EmailLanguage }): Promise<EmailLanguage> {
  if (ctx.locale) return ctx.locale;
  return (await actorLanguages(ctx.db, [ctx.viewer.id])).get(ctx.viewer.id) ?? communityLanguage(ctx.db, ctx.viewer.communityId);
}
