import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { addToAccessGroup, admitMember, applyAccessGroupsToSpace, removeFromAccessGroup, spaceAccessSources } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { seed } from "../src/seed";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");

test("access groups grant spaces, keep manual memberships and follow dynamic space groups", async () => {
  const s = await seed(db, `access-${Date.now()}`);
  const communityId = s.communityId;
  const [paid] = await db.insert(schema.spaceGroups).values({ communityId, name: "Members only" }).returning();
  const mk = (slug: string, groupId: string | null) =>
    db.insert(schema.spaces).values({ communityId, groupId, type: "posts", slug, name: slug, visibility: "private" }).returning().then((r) => r[0]!);
  const lounge = await mk("lounge", paid!.id);
  const vault = await mk("vault", null);
  const workshop = await mk("workshop", null);

  const [pro] = await db.insert(schema.accessGroups).values({ communityId, name: "Pro" }).returning();
  const [vip] = await db.insert(schema.accessGroups).values({ communityId, name: "VIP" }).returning();
  await db.insert(schema.accessGroupSpaces).values([
    { accessGroupId: pro!.id, spaceGroupId: paid!.id }, // dynamic
    { accessGroupId: pro!.id, spaceId: vault.id },
    { accessGroupId: pro!.id, spaceId: workshop.id },
    { accessGroupId: vip!.id, spaceId: workshop.id },
  ]);

  const mia = s.actors.member.id;
  await db.insert(schema.spaceMembers).values({ spaceId: vault.id, actorId: mia }); // joined by hand earlier
  await addToAccessGroup(db, { accessGroupId: pro!.id, actorId: mia });
  await addToAccessGroup(db, { accessGroupId: vip!.id, actorId: mia });

  // A space added to the group later is included for existing group members.
  const studio = await mk("studio", paid!.id);
  await applyAccessGroupsToSpace(db, studio.id);

  const before = new Map((await spaceAccessSources(db, mia)).map((r) => [r.spaceId, r]));
  expect(before.get(lounge.id)?.source).toBe("access_group");
  expect(before.get(studio.id)?.source).toBe("access_group");
  expect(before.get(vault.id)?.source).toBe("manual");
  expect(before.get(workshop.id)?.accessGroups.map((g) => g.name).sort()).toEqual(["Pro", "VIP"]);

  const { removedSpaceIds } = await removeFromAccessGroup(db, { accessGroupId: pro!.id, actorId: mia });
  expect(removedSpaceIds.sort()).toEqual([lounge.id, studio.id].sort());
  const after = (await spaceAccessSources(db, mia)).map((r) => r.spaceId);
  expect(after).toContain(vault.id); // manual is kept
  expect(after).toContain(workshop.id); // still granted by VIP
  expect(after).not.toContain(lounge.id);
});

test("admitted members join open spaces and default access groups", async () => {
  const s = await seed(db, `admit-${Date.now()}`);
  const [secret] = await db
    .insert(schema.spaces)
    .values({ communityId: s.communityId, type: "posts", slug: "onboarding", name: "Onboarding", visibility: "secret" })
    .returning();
  const [everyone] = await db.insert(schema.accessGroups).values({ communityId: s.communityId, name: "Everyone", isDefault: true }).returning();
  await db.insert(schema.accessGroupSpaces).values({ accessGroupId: everyone!.id, spaceId: secret!.id });
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle: "newbie", displayName: "Newbie" }).returning();
  await admitMember(db, actor!);
  const rows = await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, actor!.id));
  expect(rows.map((r) => r.spaceId).sort()).toEqual([s.spaces.general.id, s.spaces.intros.id, secret!.id].sort());
  const [grant] = await db
    .select()
    .from(schema.accessGroupMembers)
    .where(and(eq(schema.accessGroupMembers.actorId, actor!.id), eq(schema.accessGroupMembers.accessGroupId, everyone!.id)));
  expect(grant?.source).toBe("default");
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
