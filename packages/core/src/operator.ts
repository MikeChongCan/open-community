import { and, eq } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { admitMember } from "./access";
import { recordAudit } from "./audit";
import { freeHandle } from "./members";

/**
 * What the deployment's operator does from the server (ADMIN_EMAIL at bootstrap, the admin CLI), without a signed-in
 * admin: someone with shell access to the server vouches for an email address and a role. Their writes are audited
 * with no actor (`actorId: null`) and `via: "cli"`.
 */

const { actors, users } = schema;
type Actor = typeof actors.$inferSelect;
export type CommunityRole = Actor["role"];

/** The operator's request was refused (the message says why and what to do); nothing was changed. */
export class OperatorRefusal extends Error {}

/**
 * Makes an invited member with this email and role (unless the community already has a member with the email), runs
 * `join` (which creates or links the account that claims the member: a sign-up's user hooks, `ensureMember`), and then
 * admits the member (open spaces, default access groups, welcome DM). If `join` or the admission fails, the invited
 * member made here is removed again, so a failed attempt leaves no claimable member behind and can simply be retried.
 * It is admitted only once `join` succeeded, so until then it has nothing attached and removing it undoes everything.
 */
export async function inviteAsOperator(
  db: Db,
  input: { communityId: string; email: string; role: CommunityRole; displayName?: string | null; handle?: string },
  join: () => Promise<unknown> = async () => {},
) {
  const email = input.email.trim().toLowerCase();
  const existing = await memberByEmail(db, input.communityId, email);
  if (existing) {
    await join();
    return { actor: (await reload(db, existing.id))!, created: false };
  }
  const local = email.split("@")[0]!;
  const [invited] = await db
    .insert(actors)
    .values({
      communityId: input.communityId,
      kind: "human",
      email,
      role: input.role,
      handle: await freeHandle(db, input.communityId, input.handle ?? local),
      displayName: input.displayName?.trim() || local,
    })
    .onConflictDoNothing()
    .returning();
  // Lost a race for the email: the other insert's member is the one (and whoever made it admits it).
  if (!invited) {
    await join();
    return { actor: (await memberByEmail(db, input.communityId, email))!, created: false };
  }
  try {
    await join();
    const actor = await db.transaction(async (tx) => {
      await admitMember(tx, invited);
      return (await reload(tx, invited.id))!;
    });
    return { actor, created: true };
  } catch (error) {
    await db.delete(actors).where(eq(actors.id, invited.id));
    throw error;
  }
}

/** Bootstrap's ADMIN_EMAIL: an admitted ("invited") admin the email's owner claims on sign-up, like any invited member. */
export const preadmitMember = (db: Db, input: { communityId: string; email: string; role: CommunityRole; displayName?: string | null; handle?: string }) => inviteAsOperator(db, input);

const reload = async (db: Conn, id: string) => (await db.select().from(actors).where(eq(actors.id, id)))[0] ?? null;

/** The member with this email in the community: the email of the account they signed in with, else their profile email. */
export async function memberByEmail(db: Conn, communityId: string, email: string): Promise<Actor | null> {
  const normalized = email.trim().toLowerCase();
  const [viaAccount] = await db
    .select({ actor: actors })
    .from(actors)
    .innerJoin(users, eq(users.id, actors.userId))
    .where(and(eq(actors.communityId, communityId), eq(users.email, normalized)));
  if (viaAccount) return viaAccount.actor;
  const [byProfile] = await db
    .select()
    .from(actors)
    .where(and(eq(actors.communityId, communityId), eq(actors.email, normalized)));
  return byProfile ?? null;
}

/**
 * Refuses an account whose email nobody has proven to own: anyone can sign up with a password and someone else's email
 * (Better Auth lets such accounts sign in), so vouching for the address must not hand that account a membership or a
 * role. Its owner proves it by signing in with an emailed code or link, which verifies the email.
 */
export async function assertVerifiedAccount(db: Conn, userId: string | null, email: string) {
  if (!userId) return;
  const [user] = await db.select({ verified: users.emailVerified }).from(users).where(eq(users.id, userId));
  if (user && !user.verified) {
    throw new OperatorRefusal(
      `The account for ${email} has not verified its email, so it may not belong to the address's owner; nothing was changed. ` +
        "Have the owner sign in with an emailed code or link (that verifies the email), then run this again.",
    );
  }
}

/**
 * Gives a member a community role on the operator's word, audited as "members.role" (like `members.setRole`) with no
 * actor and `via: "cli"`. Only for people whose account email is verified (see `assertVerifiedAccount`).
 */
export async function setRoleAsOperator(db: Db, actor: Actor, role: CommunityRole) {
  if (actor.kind !== "human") throw new OperatorRefusal("Agents do not take community roles");
  if (actor.status === "banned" || actor.status === "deactivated") throw new OperatorRefusal(`This member is ${actor.status}; reinstate them first`);
  await assertVerifiedAccount(db, actor.userId, actor.email ?? actor.handle);
  if (actor.role === role) return { actor, changed: false };
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx.update(actors).set({ role, updatedAt: new Date() }).where(eq(actors.id, actor.id)).returning();
    await recordAudit(tx, { communityId: actor.communityId, actorId: null, via: "cli" }, "members.role", "actor", actor.id, { handle: actor.handle, from: actor.role, to: role });
    return row!;
  });
  return { actor: updated, changed: true };
}
