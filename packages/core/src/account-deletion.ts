import { and, asc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { settingsFor } from "./settings";
import { socialSignInConfig } from "./social-sign-in";
import type { Tx } from "./audit";

const {
  accessGroupMembers,
  accounts,
  actorBlocks,
  actors,
  apiKeys,
  chatParticipants,
  chatReadStates,
  chatRooms,
  chatThreadFollows,
  communities,
  courseEnrollments,
  memberFollows,
  memberTagAssignments,
  notificationPreferences,
  notificationSettings,
  notifications,
  outboxEvents,
  profileFieldValues,
  pushTokens,
  recentSearches,
  savedItems,
  spaceMembers,
  users,
  verifications,
  waitlistEntries,
} = schema;

/** What a deleted person's members are shown as. Their posts, comments and messages stay, so threads keep their shape. */
export const DELETED_MEMBER_NAME = "Deleted member";
/** The handle a deleted member is left with; modules use it to tell a deleted account from an unclaimed profile. */
export const deletedMemberHandle = (actorId: string) => `deleted-${actorId}`;

function signedInUser(ctx: Ctx) {
  if (!ctx.session || ctx.viewer.kind !== "human" || ctx.via === "mcp") {
    throw new DomainError("FORBIDDEN", "Only people signed in to the apps can delete their account", "ACCOUNT_DELETION_SIGNED_IN_ONLY");
  }
  return ctx.session.user;
}

/** Communities where this person is the only active human admin: someone else must become admin first. */
async function soleAdminCommunities(db: Db | Tx, userId: string) {
  const mine = await db
    .select({ actorId: actors.id, communityId: actors.communityId, name: communities.name })
    .from(actors)
    .innerJoin(communities, eq(communities.id, actors.communityId))
    .where(and(eq(actors.userId, userId), eq(actors.role, "admin"), eq(actors.status, "active")));
  const out: { id: string; name: string }[] = [];
  for (const m of mine) {
    const others = await db.$count(
      actors,
      and(eq(actors.communityId, m.communityId), eq(actors.role, "admin"), eq(actors.status, "active"), eq(actors.kind, "human"), ne(actors.id, m.actorId)),
    );
    if (others === 0) out.push({ id: m.communityId, name: m.name });
  }
  return out;
}

export async function getAccountDeletion(ctx: Ctx) {
  const user = signedInUser(ctx);
  return { email: user.email, soleAdminOf: await soleAdminCommunities(ctx.db, user.id) };
}

/**
 * Apple asks apps that offer Sign in with Apple to revoke the person's tokens when they delete their account. Only
 * accounts that went through the web flow hold a token to revoke (the iOS app signs in with an ID token alone). The
 * tokens are read before the deletion (they go with the login) and revoked after it; a failure never blocks it.
 */
async function appleTokens(db: Db, userId: string) {
  return db
    .select({ accessToken: accounts.accessToken, refreshToken: accounts.refreshToken })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "apple"), or(isNotNull(accounts.refreshToken), isNotNull(accounts.accessToken))));
}

async function revokeAppleTokens(db: Db, rows: Awaited<ReturnType<typeof appleTokens>>, doFetch: typeof fetch) {
  if (rows.length === 0) return;
  const { apple } = await socialSignInConfig(settingsFor(db));
  if (!apple?.clientId || !apple.clientSecret) return;
  for (const row of rows) {
    const [token, hint] = row.refreshToken ? [row.refreshToken, "refresh_token"] : [row.accessToken!, "access_token"];
    try {
      const res = await doFetch("https://appleid.apple.com/auth/revoke", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: apple.clientId, client_secret: apple.clientSecret, token, token_type_hint: hint }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) console.error(`[account deletion] Apple token revocation failed: ${res.status}`);
    } catch (error) {
      console.error("[account deletion] Apple token revocation failed", error instanceof Error ? error.message : error);
    }
  }
}

/**
 * Deletes the signed-in person's account, in every community they belong to. The login (sessions, sign-in methods,
 * pending codes) is removed, so the email can sign up again as someone new. Each member is kept as an anonymous
 * "Deleted member" (deactivated) so their posts, comments and messages, and the orders tied to them, keep their
 * place; their profile, devices, preferences, follows, blocks, saved items, keys, notifications, recent searches, course
 * enrollments (the courses they bought) and group conversations are removed.
 * `actor.deleted` tells modules (newsletter, payments) to forget the email. Refused while they are a community's
 * only admin. Running it again after it finished finds no account and changes nothing.
 */
export async function deleteMyAccount(ctx: Ctx, input: { confirmEmail: string }, deps: { fetch?: typeof fetch } = {}) {
  const user = signedInUser(ctx);
  if (input.confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new DomainError("BAD_REQUEST", "Type your sign-in email exactly to confirm", "ACCOUNT_DELETION_EMAIL_MISMATCH");
  }
  const apple = await appleTokens(ctx.db, user.id);
  await ctx.db.transaction(async (tx) => {
    const [account] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, user.id)).for("update");
    if (!account) return;
    const members = await tx.select({ id: actors.id, communityId: actors.communityId, email: actors.email }).from(actors).where(eq(actors.userId, account.id));
    // Two admins leaving at once would each see the other: their communities are locked, in a mode that lets other tables keep inserting rows that reference them (in one order, so they never
    // deadlock) and the check is made again under the lock.
    const communityIds = [...new Set(members.map((m) => m.communityId))].sort();
    if (communityIds.length) await tx.select({ id: communities.id }).from(communities).where(inArray(communities.id, communityIds)).orderBy(asc(communities.id)).for("no key update");
    const blockers = await soleAdminCommunities(tx, account.id);
    if (blockers.length) {
      const names = blockers.map((c) => c.name).join(", ");
      throw new DomainError("CONFLICT", `Make someone else an admin of ${names} before deleting your account`, "ACCOUNT_DELETION_SOLE_ADMIN", { communities: names });
    }
    const ids = members.map((m) => m.id);
    if (ids.length) {
      for (const table of [profileFieldValues, memberTagAssignments, pushTokens, notificationPreferences, notificationSettings, apiKeys, savedItems, spaceMembers, accessGroupMembers, recentSearches, chatReadStates, chatThreadFollows, courseEnrollments]) {
        await tx.delete(table).where(inArray(table.actorId, ids));
      }
      // Group conversations lose them as if they left; a one-to-one conversation keeps them, shown as a deleted member.
      await tx.delete(chatParticipants).where(and(inArray(chatParticipants.actorId, ids), inArray(chatParticipants.roomId, tx.select({ id: chatRooms.id }).from(chatRooms).where(eq(chatRooms.kind, "group")))));
      await tx.delete(notifications).where(inArray(notifications.recipientId, ids));
      await tx.delete(memberFollows).where(or(inArray(memberFollows.followerId, ids), inArray(memberFollows.followedId, ids)));
      await tx.delete(actorBlocks).where(or(inArray(actorBlocks.blockerId, ids), inArray(actorBlocks.blockedId, ids)));
      for (const m of members) {
        await tx
          .update(actors)
          .set({
            userId: null,
            email: null,
            handle: deletedMemberHandle(m.id),
            displayName: DELETED_MEMBER_NAME,
            avatarUrl: null,
            headline: null,
            bio: null,
            status: "deactivated",
            role: "member",
            showInDirectory: false,
            directoryVisibilityUnknown: false,
            importedFrom: null,
            timezone: null,
            timezoneManual: false,
            language: null,
            lastSeenAt: null,
            updatedAt: new Date(),
          })
          .where(eq(actors.id, m.id));
      }
      // Delivered events lost their email already; ones that failed for good keep it until now.
      await tx
        .update(outboxEvents)
        .set({ payload: sql`${outboxEvents.payload} - 'email'` })
        .where(and(sql`${outboxEvents.payload}->>'actorId' in ${ids}`, isNull(outboxEvents.processedAt), isNotNull(outboxEvents.failedAt)));
      await tx.insert(outboxEvents).values(
        members.map((m) => ({
          type: "actor.deleted",
          payload: { subjectType: "actor", subjectId: m.id, actorId: m.id, communityId: m.communityId, email: m.email ?? account.email },
        })),
      );
    }
    // Pending sign-in codes and links are keyed by the email, sometimes behind a purpose prefix (`sign-in-otp-…`).
    await tx.delete(verifications).where(sql`${verifications.identifier} = ${account.email} or right(${verifications.identifier}, ${account.email.length + 1}) = ${`-${account.email}`}`);
    // The waitlist entry of the account (its email and where it came from) goes too.
    await tx.delete(waitlistEntries).where(or(eq(waitlistEntries.userId, account.id), eq(waitlistEntries.email, account.email.toLowerCase())));
    // Sessions and sign-in methods go with the login (foreign keys cascade).
    await tx.delete(users).where(eq(users.id, account.id));
  });
  await revokeAppleTokens(ctx.db, apple, deps.fetch ?? fetch);
  return { deleted: true as const };
}
