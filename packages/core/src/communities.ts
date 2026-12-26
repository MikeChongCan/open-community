import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { admitMember } from "./access";
import { communitiesWithUnread } from "./space-unread";
import { DomainError, type Ctx, type SessionUser } from "./context";
import { isUsableInvite, redeemInvite } from "./invites";

const { actors, communities, inviteLinks, users } = schema;

export type Community = typeof communities.$inferSelect;
type Actor = typeof actors.$inferSelect;

const USABLE: Actor["status"][] = ["active", "pending"];
const usable = (actor: Actor) => USABLE.includes(actor.status);

/** The deployment's community (COMMUNITY_SLUG), else the oldest: where new accounts join. */
export async function defaultCommunity(db: Conn, slug?: string) {
  const [community] = await db
    .select()
    .from(communities)
    .where(slug ? eq(communities.slug, slug) : undefined)
    .orderBy(asc(communities.createdAt))
    .limit(1);
  if (!community) throw new Error("No community exists yet; run the seed or create one first");
  return community;
}

/**
 * Whether the account may claim a pre-created member (invited, imported, or the bootstrap admin) by its email: only
 * once the email is verified (magic link, code, verification link). Typing an email (a password sign-up, a payment)
 * is not proof of owning it.
 */
export async function mayClaimByEmail(db: Conn, userId: string) {
  const [row] = await db.select({ verified: users.emailVerified }).from(users).where(eq(users.id, userId));
  return !!row?.verified;
}

/**
 * The user's member (actor) in the community: their own, else an invited or imported member with their email (claimed),
 * else a new one, active in open communities and pending otherwise. A banned member with the same email is returned as is,
 * so a ban sticks to the email. `claimByEmail` (default: `mayClaimByEmail`) decides whether a pre-created member with
 * the email may be claimed; when not, a new member is made and the pre-created one stays for the email's owner.
 */
export async function ensureMember(db: Db, user: SessionUser, community: Community, opts: { claimByEmail?: boolean } = {}): Promise<Actor> {
  const [existing] = await db
    .select()
    .from(actors)
    .where(and(eq(actors.communityId, community.id), eq(actors.userId, user.id)));
  if (existing) return existing;
  const email = user.email.toLowerCase();
  const claimByEmail = opts.claimByEmail ?? (await mayClaimByEmail(db, user.id));
  // Claiming lists a member hidden only because the import could not tell (an explicit "hidden" from the source stays);
  // from here on their own directory switch decides.
  const [claimed] = claimByEmail
    ? await db
        .update(actors)
        .set({ userId: user.id, showInDirectory: sql`${actors.showInDirectory} or ${actors.directoryVisibilityUnknown}`, directoryVisibilityUnknown: false })
        .where(and(eq(actors.communityId, community.id), eq(actors.email, email), isNull(actors.userId)))
        .returning()
    : [];
  if (claimed) return claimed;
  const [sameEmail] = await db
    .select()
    .from(actors)
    .where(and(eq(actors.communityId, community.id), eq(actors.email, email)));
  if (sameEmail?.status === "banned") return sameEmail;
  const base = (email.split("@")[0] ?? "member").replace(/[^a-z0-9_]/g, "") || "member";
  for (let i = 0; ; i++) {
    const handle = i === 0 ? base : `${base}${i + 1}`;
    const [actor] = await db
      .insert(actors)
      .values({
        communityId: community.id,
        kind: "human",
        userId: user.id,
        handle,
        // Emails are unique per community; one already held by another member is not copied.
        email: sameEmail ? null : email,
        displayName: user.name || base,
        avatarUrl: user.image,
        status: community.joinPolicy === "open" ? "active" : "pending",
      })
      .onConflictDoNothing()
      .returning();
    if (actor) {
      // Admitted members get the open spaces and default access groups, so their feed is not empty.
      if (actor.status === "active") await admitMember(db, actor);
      return actor;
    }
    const [raced] = await db
      .select()
      .from(actors)
      .where(and(eq(actors.communityId, community.id), eq(actors.userId, user.id)));
    if (raced) return raced;
  }
}

const setActiveCommunity = (db: Conn, sessionId: string, communityId: string) =>
  db.update(schema.sessions).set({ activeCommunityId: communityId }).where(eq(schema.sessions.id, sessionId));

/**
 * The member a signed-in session acts as: the session's active community, else the deployment's community, else the
 * community the user joined last. The choice is kept on the session. Reading never creates a member, except for a user
 * with no usable member anywhere, who joins (or is found banned in) the deployment's community as at sign-up.
 */
export async function sessionMember(
  db: Db,
  session: { id: string; activeCommunityId?: string | null },
  user: SessionUser,
  deploymentSlug?: string,
): Promise<Actor> {
  const active = session.activeCommunityId;
  if (active) {
    const [actor] = await db
      .select()
      .from(actors)
      .where(and(eq(actors.communityId, active), eq(actors.userId, user.id)));
    if (actor && usable(actor)) return actor;
  }
  const mine = await db
    .select()
    .from(actors)
    .where(and(eq(actors.userId, user.id), inArray(actors.status, USABLE)))
    .orderBy(desc(actors.createdAt));
  let actor: Actor;
  if (mine.length > 0) {
    const fallback = mine.length > 1 ? await defaultCommunity(db, deploymentSlug) : null;
    actor = mine.find((a) => a.communityId === fallback?.id) ?? mine[0]!;
  } else {
    actor = await ensureMember(db, user, await defaultCommunity(db, deploymentSlug));
  }
  if (usable(actor) && actor.communityId !== active) await setActiveCommunity(db, session.id, actor.communityId);
  return actor;
}

function sessionOf(ctx: Ctx) {
  if (!ctx.session) throw new DomainError("FORBIDDEN", "Only people signed in to the apps switch or join communities", "COMMUNITY_SWITCH_PEOPLE_ONLY");
  return ctx.session;
}

/** Communities I belong to (active, or waiting for approval), and the one this session works in. */
export async function listMyCommunities(ctx: Ctx) {
  const session = sessionOf(ctx);
  const rows = await ctx.db
    .select({ id: communities.id, slug: communities.slug, name: communities.name, logoUrl: communities.logoUrl, actorId: actors.id, role: actors.role, status: actors.status })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(and(eq(actors.userId, session.user.id), inArray(actors.status, USABLE)))
    .orderBy(asc(actors.createdAt));
  const unread = await communitiesWithUnread(ctx.db, rows.filter((r) => r.status === "active").map((r) => r.actorId));
  return { items: rows.map((r) => ({ ...r, status: r.status as "active" | "pending", hasUnread: unread.has(r.actorId) })), activeCommunityId: ctx.viewer.communityId };
}

/** Make a community I belong to this session's active one. Communities I do not belong to are not found, whether or not they exist. */
export async function switchCommunity(ctx: Ctx, communityId: string) {
  const session = sessionOf(ctx);
  const [actor] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.communityId, communityId), eq(actors.userId, session.user.id), inArray(actors.status, USABLE)));
  if (!actor) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  await setActiveCommunity(ctx.db, session.id, communityId);
  return { activeCommunityId: communityId, actorId: actor.id, role: actor.role, status: actor.status as "active" | "pending" };
}

/**
 * Join another community by its slug or an invite token, under that community's rules: a banned email stays out,
 * invite-only communities need a working invite (or an invitation to the email), approval communities leave the new
 * member pending, open ones admit them. A working invite is redeemed too. The session then switches to the community.
 */
export async function joinCommunity(ctx: Ctx, input: { slug?: string; inviteToken?: string }) {
  const session = sessionOf(ctx);
  const notFound = new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  const [community] = input.inviteToken
    ? await ctx.db
        .select({ community: communities })
        .from(inviteLinks)
        .innerJoin(communities, eq(communities.id, inviteLinks.communityId))
        .where(eq(inviteLinks.token, input.inviteToken))
        .then((rows) => rows.map((r) => r.community))
    : await ctx.db.select().from(communities).where(eq(communities.slug, input.slug ?? ""));
  if (!community || (input.slug && input.inviteToken && community.slug !== input.slug)) throw notFound;
  const email = session.user.email.toLowerCase();
  const sameEmail = await ctx.db
    .select({ userId: actors.userId, status: actors.status })
    .from(actors)
    .where(and(eq(actors.communityId, community.id), eq(actors.email, email)));
  const [mine] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.communityId, community.id), eq(actors.userId, session.user.id)));
  const removed = new DomainError("FORBIDDEN", "You have been removed from this community", "COMMUNITY_REMOVED_YOU");
  if (sameEmail.some((a) => a.status === "banned") || (mine && !usable(mine))) throw removed;
  // A member waiting for this email is claimed only with a verified email: verify it first (sign in with a link or code).
  if (!mine && sameEmail.some((a) => a.userId === null) && !(await mayClaimByEmail(ctx.db, session.user.id))) {
    throw new DomainError("FORBIDDEN", "Verify your email first: sign in with a link or code sent to it", "EMAIL_VERIFICATION_REQUIRED");
  }
  const invite = input.inviteToken && (await isUsableInvite(ctx.db, community.id, input.inviteToken, ctx.session?.user.email)) ? input.inviteToken : null;
  if (!mine && community.joinPolicy === "invite" && !invite && !sameEmail.some((a) => a.userId === null)) {
    throw new DomainError("FORBIDDEN", "This community is invite-only", "COMMUNITY_INVITE_ASK_ADMIN_INVITE_LINK");
  }
  const actor = await ensureMember(ctx.db, session.user, community);
  if (!usable(actor)) throw removed;
  let gainedSpaceIds: string[] = [];
  let status = actor.status as "active" | "pending";
  if (invite) {
    const viewer = { id: actor.id, communityId: community.id, kind: "human" as const, role: actor.role, status };
    gainedSpaceIds = (await redeemInvite({ ...ctx, viewer }, invite)).gainedSpaceIds;
    status = "active";
  }
  await setActiveCommunity(ctx.db, session.id, community.id);
  return { communityId: community.id, actorId: actor.id, role: actor.role, status, gainedSpaceIds };
}

/**
 * Accept an invite link. A link of another community joins it (as `joinCommunity` does) and switches this session to it;
 * API keys stay in their own community, where such a link is not found.
 */
export async function acceptInvite(ctx: Ctx, token: string) {
  const [link] = await ctx.db.select({ communityId: inviteLinks.communityId }).from(inviteLinks).where(eq(inviteLinks.token, token));
  if (link && link.communityId !== ctx.viewer.communityId && ctx.session) {
    const joined = await joinCommunity(ctx, { inviteToken: token });
    return { ok: true as const, gainedSpaceIds: joined.gainedSpaceIds, communityId: joined.communityId };
  }
  return { ...(await redeemInvite(ctx, token)), communityId: ctx.viewer.communityId };
}
