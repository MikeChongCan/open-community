import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "@terminus/auth";
import { bootstrapCommunity, defaultCommunity, ensureMember } from "@terminus/core";
import { createDb, schema } from "@terminus/db";

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");

test("bootstrap creates the community once and the admin claims it on sign-up", async () => {
  const slug = `boot-${Date.now()}`;
  const adminEmail = `Owner@${slug}.test`;
  const first = await bootstrapCommunity(db, { slug, name: "Boot", adminEmail });
  expect(first).toMatchObject({ created: true, adminCreated: true, guideCreated: true });
  const again = await bootstrapCommunity(db, { slug, adminEmail });
  expect(again).toMatchObject({ communityId: first.communityId, created: false, adminCreated: false, guideCreated: false });

  // The built-in guide agent sends the welcome DM and answers 问知了: owned by the admin, in the open spaces.
  const guides = await db
    .select({ actor: schema.actors, agent: schema.agents })
    .from(schema.agents)
    .innerJoin(schema.actors, eq(schema.actors.id, schema.agents.actorId))
    .where(eq(schema.actors.communityId, first.communityId));
  expect(guides).toHaveLength(1);
  expect(guides[0]!.agent.isBuiltin).toBe(true);
  expect(guides[0]!.actor).toMatchObject({ kind: "agent", handle: "guide", status: "active" });
  const [owner] = await db.select().from(schema.actors).where(eq(schema.actors.id, guides[0]!.agent.ownerActorId!));
  expect(owner).toMatchObject({ role: "admin", email: adminEmail.toLowerCase() });
  expect(await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, guides[0]!.actor.id))).toHaveLength(1);

  const mails: { text: string }[] = [];
  const auth = createAuth({ db, baseURL: "http://test", secret: "test-secret-test-secret-test-secret", trustedOrigins: ["http://web.test"], communitySlug: slug, sendEmail: (m) => void mails.push(m) });
  // Typing the admin's email with a password proves nothing: refused, and the admin profile stays unclaimed.
  const signUp = await auth.handler(new Request("http://test/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: "http://web.test" }, body: JSON.stringify({ email: adminEmail.toLowerCase(), password: "password123", name: "Mallory" }) }));
  expect(signUp.status).toBe(403);
  expect(((await signUp.json()) as any).code).toBe("EMAIL_VERIFICATION_REQUIRED");
  expect(await db.select().from(schema.users).where(eq(schema.users.email, adminEmail.toLowerCase()))).toHaveLength(0);
  const [untouched] = await db.select().from(schema.actors).where(eq(schema.actors.id, owner!.id));
  expect(untouched).toMatchObject({ role: "admin", userId: null });
  // A fresh email still signs up with a password, as a plain member.
  const fresh = await auth.api.signUpEmail({ body: { email: `someone@${slug}.test`, password: "password123", name: "Someone" } });
  const [freshMember] = await db.select().from(schema.actors).where(eq(schema.actors.userId, fresh.user.id));
  expect(freshMember).toMatchObject({ role: "member", communityId: first.communityId });

  // The real admin verifies the email with a sign-in link: the profile is theirs.
  await auth.api.signInMagicLink({ body: { email: adminEmail.toLowerCase(), callbackURL: "http://web.test/" }, headers: new Headers({ origin: "http://web.test" }) });
  const link = mails.at(-1)!.text.match(/https?:\/\/\S+/)![0];
  await auth.handler(new Request(link, { headers: { origin: "http://web.test" } }));
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, adminEmail.toLowerCase()));
  expect(user!.emailVerified).toBe(true);
  const member = await ensureMember(db, { ...user!, image: user!.image ?? null }, await defaultCommunity(db, slug));
  expect(member).toMatchObject({ id: owner!.id, role: "admin", communityId: first.communityId, userId: user!.id });
  const joined = await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, member!.id));
  expect(joined).toHaveLength(1);
});

// Test files share one Postgres; give the connections back for the files after this one.
afterAll(() => db.$client.end());
