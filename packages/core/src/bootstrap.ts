import { and, asc, eq } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { admitMember } from "./access";

export interface BootstrapOptions {
  slug: string;
  name?: string;
  /** Becomes an admin when someone signs up with this email (claimed like any invited member). */
  adminEmail?: string;
}

/**
 * Creates the community on a fresh database: a general space, the built-in guide agent (sends the welcome DM and
 * answers "问知了"; created for older communities that lack one too) and, when given, a pending admin.
 * Idempotent, so deployments can run it on every release.
 */
export async function bootstrapCommunity(db: Db, { slug, name, adminEmail }: BootstrapOptions) {
  let [community] = await db.select().from(schema.communities).where(eq(schema.communities.slug, slug));
  let created = false;
  if (!community) {
    [community] = await db.insert(schema.communities).values({ slug, name: name ?? slug }).returning();
    const [group] = await db.insert(schema.spaceGroups).values({ communityId: community!.id, name: "社区" }).returning();
    await db
      .insert(schema.spaces)
      .values({ communityId: community!.id, groupId: group!.id, type: "posts", slug: "general", name: "综合讨论", emoji: "💬", position: 0 });
    created = true;
  }
  const communityId = community!.id;

  let adminCreated = false;
  const email = adminEmail?.trim().toLowerCase();
  if (email) {
    const [existing] = await db
      .select({ id: schema.actors.id })
      .from(schema.actors)
      .where(and(eq(schema.actors.communityId, communityId), eq(schema.actors.email, email)));
    if (!existing) {
      const [admin] = await db
        .insert(schema.actors)
        .values({ communityId, kind: "human", handle: "admin", displayName: "Admin", role: "admin", email })
        .onConflictDoNothing()
        .returning();
      if (admin) {
        await admitMember(db, admin);
        adminCreated = true;
      }
    }
  }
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
  return db.transaction(async (tx) => {
    const values = { communityId, kind: "agent" as const, displayName: "知了", headline: "社区引导员" };
    // "guide" may already be a member's handle.
    const actor =
      (await tx.insert(schema.actors).values({ ...values, handle: "guide" }).onConflictDoNothing().returning())[0] ??
      (await tx.insert(schema.actors).values({ ...values, handle: `guide-${crypto.randomUUID().slice(0, 6)}` }).returning())[0];
    await tx.insert(schema.agents).values({
      actorId: actor!.id,
      ownerActorId: owner?.id ?? null,
      description: "欢迎新成员，回答社区里的问题",
      isBuiltin: true,
      skipIfAnswered: "any_human",
    });
    await admitMember(tx, actor!);
    return true;
  });
}
