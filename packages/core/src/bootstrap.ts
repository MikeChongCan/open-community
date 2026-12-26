import { and, asc, eq } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import type { Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { admitMember } from "./access";
import { preadmitMember } from "./operator";
import { communityLanguage } from "./email-language";

export interface BootstrapOptions {
  slug: string;
  name?: string;
  /** Becomes an admin when someone signs up with this email (claimed like any invited member). */
  adminEmail?: string;
  /** Logo and brand colour of a new community (the deployment's BRAND_LOGO_URL and BRAND_COLOR); admins change them later. */
  logoUrl?: string | null;
  brandColor?: string | null;
  /** A new community's default language (the deployment's BRAND_DEFAULT_LOCALE); its first space and guide agent are named in it. */
  language?: Locale;
}

/**
 * Creates the community on a fresh database: a general space, the built-in guide agent (sends the welcome DM and
 * answers Ask questions; created for older communities that lack one too) and, when given, a pending admin.
 * Idempotent, so deployments can run it on every release.
 */
export async function bootstrapCommunity(db: Db, { slug, name, adminEmail, logoUrl, brandColor, language }: BootstrapOptions) {
  let [community] = await db.select().from(schema.communities).where(eq(schema.communities.slug, slug));
  let created = false;
  if (!community) {
    [community] = await db
      .insert(schema.communities)
      .values({ slug, name: name ?? slug, logoUrl: logoUrl ?? null, brandColor: brandColor ?? null, ...(language ? { defaultLanguage: language } : {}) })
      .returning();
    const locale = await communityLanguage(db, community!.id);
    const [group] = await db.insert(schema.spaceGroups).values({ communityId: community!.id, name: translate(locale, /* i18n */ { id: "Community", comment: "Name of the first space group of a new community" }) }).returning();
    await db.insert(schema.spaces).values({
      communityId: community!.id,
      groupId: group!.id,
      type: "posts",
      slug: "general",
      name: translate(locale, /* i18n */ { id: "General", comment: "Name of the first space of a new community" }),
      emoji: "💬",
      position: 0,
    });
    created = true;
  }
  const communityId = community!.id;

  // The bootstrap admin waits, unclaimed, for whoever signs in with the email (see `preadmitMember`).
  const adminCreated = adminEmail?.trim() ? (await preadmitMember(db, { communityId, email: adminEmail, role: "admin", handle: "admin", displayName: "Admin" })).created : false;
  const guideCreated = await ensureGuideAgent(db, communityId);
  return { communityId, created, adminCreated, guideCreated };
}

/** The built-in guide agent, owned by the first admin. Agents are only ever deactivated, so one that exists is kept as is. */
async function ensureGuideAgent(db: Db, communityId: string) {
  const [existing] = await db
    .select({ id: schema.agents.actorId })
    .from(schema.agents)
    .innerJoin(schema.actors, eq(schema.actors.id, schema.agents.actorId))
    .where(and(eq(schema.actors.communityId, communityId), eq(schema.agents.isBuiltin, true)));
  if (existing) return false;
  const [owner] = await db
    .select({ id: schema.actors.id })
    .from(schema.actors)
    .where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.kind, "human"), eq(schema.actors.role, "admin")))
    .orderBy(asc(schema.actors.createdAt))
    .limit(1);
  const locale = await communityLanguage(db, communityId);
  return db.transaction(async (tx) => {
    const values = {
      communityId,
      kind: "agent" as const,
      displayName: translate(locale, /* i18n */ { id: "Guide", comment: "Default name of the built-in guide agent" }),
      headline: translate(locale, /* i18n */ { id: "Community guide", comment: "Default headline of the built-in guide agent" }),
    };
    // "guide" may already be a member's handle.
    const actor =
      (await tx.insert(schema.actors).values({ ...values, handle: "guide" }).onConflictDoNothing().returning())[0] ??
      (await tx.insert(schema.actors).values({ ...values, handle: `guide-${crypto.randomUUID().slice(0, 6)}` }).returning())[0];
    await tx.insert(schema.agents).values({
      actorId: actor!.id,
      ownerActorId: owner?.id ?? null,
      description: translate(locale, /* i18n */ { id: "Welcomes new members and answers questions in the community" }),
      isBuiltin: true,
      skipIfAnswered: "any_human",
    });
    await admitMember(tx, actor!);
    return true;
  });
}
