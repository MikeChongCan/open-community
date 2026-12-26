import { and, count, desc, eq, isNotNull, isNull, lt, or, type SQL } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit } from "./audit";
import { assertAdmin, assertScope } from "./permissions";
import { setBanStatus } from "./moderation";

const { actors } = schema;

/**
 * Where a member is in joining. Stored `actors.status` plus one derived state:
 * - invited: a human added by an admin (email invite, import) who has not signed in yet (`userId` null);
 * - pending: signed up, answering join questions or waiting for approval;
 * - active, banned, deactivated: as stored.
 */
export type MemberState = "invited" | "pending" | "active" | "banned" | "deactivated";

export function memberState(a: { kind: "human" | "agent"; userId: string | null; status: (typeof schema.actorStatus.enumValues)[number] }): MemberState {
  if (a.kind === "human" && !a.userId && a.status === "active") return "invited";
  return a.status;
}

function stateFilter(state: MemberState): SQL | undefined {
  switch (state) {
    case "invited":
      return and(eq(actors.kind, "human"), isNull(actors.userId), eq(actors.status, "active"));
    case "active":
      return and(eq(actors.status, "active"), or(eq(actors.kind, "agent"), isNotNull(actors.userId)));
    default:
      return eq(actors.status, state);
  }
}

/** Admin member list with each member's joining state, newest first. */
export async function listMembers(ctx: Ctx, input: { state?: MemberState; cursor?: string; limit: number }) {
  assertAdmin(ctx, "members.read");
  const rows = await ctx.db
    .select()
    .from(actors)
    .where(
      and(
        eq(actors.communityId, ctx.viewer.communityId),
        input.state ? stateFilter(input.state) : undefined,
        input.cursor ? lt(actors.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(actors.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  return {
    items: page.map((a) => ({
      actor: { id: a.id, kind: a.kind, handle: a.handle, displayName: a.displayName, avatarUrl: a.avatarUrl, headline: a.headline },
      email: a.email,
      role: a.role,
      state: memberState(a),
      dmsDisabled: a.dmsDisabledByAdmin,
      restrictions: {
        postsNeedApproval: a.postsNeedApproval,
        dmsDisabled: a.dmsDisabledByAdmin,
        chatDisabled: a.chatDisabledByAdmin,
        connectionRequestsDisabled: a.connectionRequestsDisabled,
      },
      createdAt: a.createdAt,
    })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.id : null,
  };
}

// --- Imported members hidden for lack of information ----------------------------------------------

/** Unclaimed imported members kept out of the directory only because the source did not say whether they were listed. */
const hiddenForUnknownVisibility = (communityId: string) =>
  and(
    eq(actors.communityId, communityId),
    eq(actors.kind, "human"),
    isNull(actors.userId),
    isNotNull(actors.importedFrom),
    eq(actors.directoryVisibilityUnknown, true),
    eq(actors.showInDirectory, false),
  );

function assertHumanAdmin(ctx: Ctx) {
  assertScope(ctx, "members.write");
  if (ctx.viewer.kind !== "human" || ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only a human admin can do this", "HUMAN_ADMIN_REVEAL_IMPORTED");
}

/** How many imported, unclaimed members are hidden from the directory because their visibility is unknown (human admins). */
export async function importedHiddenCount(ctx: Ctx) {
  assertHumanAdmin(ctx);
  const [row] = await ctx.db.select({ n: count() }).from(actors).where(hiddenForUnknownVisibility(ctx.viewer.communityId));
  return { count: row?.n ?? 0 };
}

/**
 * Lists every imported, unclaimed member whose directory visibility the source did not give (marked unclaimed). Members the
 * source explicitly hid stay hidden. Human admins only, never agents; audited. Claimed members decide for themselves.
 */
export async function revealImportedMembers(ctx: Ctx) {
  assertHumanAdmin(ctx);
  return ctx.db.transaction(async (tx) => {
    const revealed = await tx
      .update(actors)
      .set({ showInDirectory: true, directoryVisibilityUnknown: false, updatedAt: new Date() })
      .where(hiddenForUnknownVisibility(ctx.viewer.communityId))
      .returning({ id: actors.id });
    await audit(ctx, tx, "members.reveal_imported", "community", ctx.viewer.communityId, { count: revealed.length, actorIds: revealed.slice(0, 1000).map((r) => r.id) });
    return { revealed: revealed.length };
  });
}

/**
 * Ban or reinstate a member. Banned members cannot sign in to the community, apply again or use invites.
 * Banning can also hide what they wrote in the last 7 days (restorable from the moderation log).
 * Human admins only: agents may suggest a ban but never carry it out.
 */
export async function setMemberStatus(ctx: Ctx, input: { actorId: string; status: "active" | "banned"; deleteRecentContent?: boolean; note?: string | null }) {
  return setBanStatus(ctx, input);
}

/**
 * Makes a person an admin, a moderator or a member again (human admins). Agents never hold a community role, and an
 * admin cannot change their own role (so a community always keeps the admin who acts).
 */
export async function setMemberRole(ctx: Ctx, input: { actorId: string; role: "admin" | "moderator" | "member" }) {
  assertScope(ctx, "members.write");
  if (ctx.viewer.kind !== "human" || ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only a human admin can change roles", "HUMAN_ADMIN_CHANGE_ROLES");
  if (input.actorId === ctx.viewer.id) throw new DomainError("BAD_REQUEST", "You cannot change your own role", "CANNOT_CHANGE_OWN_ROLE");
  const [target] = await ctx.db
    .select()
    .from(actors)
    .where(and(eq(actors.id, input.actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!target) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  if (target.kind !== "human") throw new DomainError("BAD_REQUEST", "Agents do not take community roles", "AGENTS_DO_NOT_TAKE_COMMUNITY_ROLES");
  if (target.status !== "active") throw new DomainError("CONFLICT", "Only active members can be given a role", "ACTIVE_MEMBERS_GIVEN_ROLE");
  if (target.role !== input.role) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(actors).set({ role: input.role, updatedAt: new Date() }).where(eq(actors.id, target.id));
      await audit(ctx, tx, "members.role", "actor", target.id, { handle: target.handle, from: target.role, to: input.role });
    });
  }
  return { actorId: target.id, role: input.role };
}

/** A handle derived from an email or name that is free in the community. */
export async function freeHandle(db: Conn, communityId: string, seed: string) {
  const base = seed.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 30) || "member";
  for (let i = 0; ; i++) {
    const handle = i === 0 ? base : `${base}${i + 1}`;
    const [taken] = await db
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.communityId, communityId), eq(actors.handle, handle)));
    if (!taken) return handle;
  }
}
