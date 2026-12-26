import { createDb, schema, type Db } from "@terminus/db";
import { createAuth } from "@terminus/auth";
import { issueApiKey } from "@terminus/core";

/** Creates a demo community with an admin, a member, an agent and a few spaces. Returns API keys. */
export async function seed(db: Db, slug = "demo") {
  const [community] = await db.insert(schema.communities).values({ slug, name: "Demo Community" }).returning();
  const communityId = community!.id;

  const [admin, member, agent] = await db
    .insert(schema.actors)
    .values([
      { communityId, kind: "human", handle: "admin", displayName: "Admin", role: "admin", email: `admin@${slug}.test` },
      { communityId, kind: "human", handle: "mia", displayName: "Mia", email: `mia@${slug}.test` },
      { communityId, kind: "agent", handle: "guide", displayName: "Guide", headline: "Community guide agent" },
    ])
    .returning();
  await db.insert(schema.agents).values({ actorId: agent!.id, ownerActorId: admin!.id, description: "Welcomes and helps members", isBuiltin: true });

  const [group] = await db.insert(schema.spaceGroups).values({ communityId, name: "Community" }).returning();
  const spaces = await db
    .insert(schema.spaces)
    .values([
      { communityId, groupId: group!.id, type: "posts", slug: "general", name: "General", emoji: "💬", position: 0 },
      { communityId, groupId: group!.id, type: "posts", slug: "introductions", name: "Introductions", emoji: "👋", position: 1 },
      { communityId, groupId: group!.id, type: "posts", slug: "staff", name: "Staff", visibility: "secret", position: 2 },
    ])
    .returning();
  const [general, intros] = spaces;
  await db.insert(schema.spaceMembers).values(
    [admin!, member!, agent!].flatMap((a) => [
      { spaceId: general!.id, actorId: a.id },
      { spaceId: intros!.id, actorId: a.id },
    ]),
  );

  // Sign-in accounts for the two humans (emails taken as verified, so they claim the actors by email).
  const auth = createAuth({ db, baseURL: "http://localhost:3000", secret: crypto.randomUUID() + crypto.randomUUID(), trustedOrigins: [], communitySlug: slug });
  const password = "password123";
  for (const a of [admin!, member!]) {
    await auth.createVerifiedLogin({ email: a.email!, password, name: a.displayName });
  }
  const logins = { admin: { email: admin!.email!, password }, member: { email: member!.email!, password } };

  const keys = {
    admin: await issueApiKey(db, { actorId: admin!.id, name: "dev", scopes: { actions: ["*"] } }),
    member: await issueApiKey(db, { actorId: member!.id, name: "dev", scopes: { actions: ["*"] } }),
    agent: await issueApiKey(db, {
      actorId: agent!.id,
      name: "guide",
      scopes: { actions: ["spaces.read", "posts.read", "comments.create", "reactions.create", "notifications.read"], spaceIds: [intros!.id] },
    }),
  };
  return { communityId, actors: { admin: admin!, member: member!, agent: agent! }, spaces: { general: general!, intros: intros!, staff: spaces[2]! }, keys, logins };
}

if (import.meta.main) {
  const result = await seed(createDb(), process.argv[2] ?? "demo");
  console.log("Seeded. Sign in with:");
  console.table(result.logins);
  console.log("API keys (shown once; the agent key is for MCP/REST):");
  console.table(result.keys);
  process.exit(0);
}
