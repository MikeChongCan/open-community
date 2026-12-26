import { translate } from "@terminus/i18n/server";
import { communityLanguage, languageForEmail } from "./email-language";
import { and, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { actionLine, logTransport, type EmailMessage } from "./email";
import { absoluteWebLink } from "./web-links";
import { addToAccessGroup, admitMember, type AccessChange } from "./access";
import { loadActorSummaries } from "./actors";
import { audit } from "./audit";
import { freeHandle } from "./members";
import { addTags, assertTags } from "./member-tags";
import { assertAdmin } from "./permissions";

const { accessGroupMembers, accessGroups, actors, communities, inviteLinkAccessGroups, inviteLinkTags, inviteLinks, joinRequests, memberTagAssignments, memberTags } = schema;

/** Most invitations one CSV upload may send. */
export const MAX_EMAIL_INVITES = 500;

type InviteLink = typeof inviteLinks.$inferSelect;
/** Why a link no longer works. */
export type InviteProblem = "revoked" | "expired" | "used_up";

const INVITE_PROBLEM_REASONS = { revoked: "INVITE_LINK_REVOKED", expired: "INVITE_LINK_EXPIRED", used_up: "INVITE_LINK_USED_UP" } as const;

export function inviteProblem(link: InviteLink, now = new Date()): InviteProblem | null {
  if (link.revokedAt) return "revoked";
  if (link.expiresAt && link.expiresAt <= now) return "expired";
  if (link.maxUses !== null && link.useCount >= link.maxUses) return "used_up";
  return null;
}

/** An invite link's secret token (the `/invite/<token>` part). */
export const newInviteToken = () => Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url");

/** Whether the link may be used by an account with `email`: links bound to an email (waitlist invitations) only by that one. */
export const inviteFitsEmail = (link: Pick<InviteLink, "email">, email: string | null | undefined) => !link.email || link.email === email?.trim().toLowerCase();

async function assertGroups(ctx: Ctx, ids: string[]) {
  if (ids.length === 0) return;
  const found = await ctx.db
    .select({ id: accessGroups.id })
    .from(accessGroups)
    .where(and(eq(accessGroups.communityId, ctx.viewer.communityId), inArray(accessGroups.id, ids)));
  if (found.length !== ids.length) throw new DomainError("NOT_FOUND", "Access group not found", "ACCESS_GROUP_NOT_FOUND");
}

async function present(ctx: Ctx, rows: InviteLink[]) {
  const ids = rows.map((r) => r.id);
  const groups = ids.length
    ? await ctx.db
        .select({ inviteLinkId: inviteLinkAccessGroups.inviteLinkId, id: accessGroups.id, name: accessGroups.name })
        .from(inviteLinkAccessGroups)
        .innerJoin(accessGroups, eq(accessGroups.id, inviteLinkAccessGroups.accessGroupId))
        .where(inArray(inviteLinkAccessGroups.inviteLinkId, ids))
    : [];
  const tags = ids.length
    ? await ctx.db
        .select({ inviteLinkId: inviteLinkTags.inviteLinkId, id: memberTags.id, name: memberTags.name, emoji: memberTags.emoji })
        .from(inviteLinkTags)
        .innerJoin(memberTags, eq(memberTags.id, inviteLinkTags.tagId))
        .where(inArray(inviteLinkTags.inviteLinkId, ids))
    : [];
  const people = await loadActorSummaries(ctx, rows.map((r) => r.createdById));
  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    label: r.label,
    email: r.email,
    accessGroups: groups.filter((g) => g.inviteLinkId === r.id).map(({ id, name }) => ({ id, name })),
    tags: tags.filter((t) => t.inviteLinkId === r.id).map(({ id, name, emoji }) => ({ id, name, emoji })),
    expiresAt: r.expiresAt,
    maxUses: r.maxUses,
    useCount: r.useCount,
    revokedAt: r.revokedAt,
    problem: inviteProblem(r),
    createdBy: r.createdById ? (people.get(r.createdById) ?? null) : null,
    createdAt: r.createdAt,
  }));
}

/** Invite links, newest first. Admins, or agents with `invites.read`. */
export async function listInviteLinks(ctx: Ctx) {
  assertAdmin(ctx, "invites.read");
  const rows = await ctx.db
    .select()
    .from(inviteLinks)
    .where(eq(inviteLinks.communityId, ctx.viewer.communityId))
    .orderBy(desc(inviteLinks.createdAt))
    .limit(200);
  return { items: await present(ctx, rows) };
}

export async function createInviteLink(
  ctx: Ctx,
  input: { label?: string | null; accessGroupIds?: string[]; tagIds?: string[]; expiresInDays?: number | null; maxUses?: number | null },
) {
  assertAdmin(ctx, "invites.write");
  const groupIds = [...new Set(input.accessGroupIds ?? [])];
  const tagIds = [...new Set(input.tagIds ?? [])];
  await assertGroups(ctx, groupIds);
  await assertTags(ctx, tagIds);
  const link = await ctx.db.transaction(async (tx) => {
    const [link] = await tx
      .insert(inviteLinks)
      .values({
        communityId: ctx.viewer.communityId,
        token: newInviteToken(),
        label: input.label?.trim() || null,
        expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86_400_000) : null,
        maxUses: input.maxUses ?? null,
        createdById: ctx.viewer.id,
      })
      .returning();
    if (groupIds.length) await tx.insert(inviteLinkAccessGroups).values(groupIds.map((accessGroupId) => ({ inviteLinkId: link!.id, accessGroupId })));
    if (tagIds.length) await tx.insert(inviteLinkTags).values(tagIds.map((tagId) => ({ inviteLinkId: link!.id, tagId })));
    await audit(ctx, tx, "invites.createLink", "invite_link", link!.id, { label: link!.label, accessGroupIds: groupIds, tagIds, maxUses: link!.maxUses });
    return link!;
  });
  const [presented] = await present(ctx, [link]);
  return presented!;
}

/** A revoked link stops working at once; people who already joined through it keep their access. */
export async function revokeInviteLink(ctx: Ctx, inviteLinkId: string) {
  assertAdmin(ctx, "invites.write");
  await ctx.db.transaction(async (tx) => {
    const [link] = await tx
      .update(inviteLinks)
      .set({ revokedAt: new Date() })
      .where(and(eq(inviteLinks.id, inviteLinkId), eq(inviteLinks.communityId, ctx.viewer.communityId), isNull(inviteLinks.revokedAt)))
      .returning();
    if (!link) throw new DomainError("NOT_FOUND", "Invite link not found or already revoked", "INVITE_LINK_NOT_FOUND_ALREADY_REVOKED");
    await audit(ctx, tx, "invites.revokeLink", "invite_link", link.id, { label: link.label });
  });
  return { ok: true as const };
}

/** Public (no sign-in): what an invite page shows. Reveals only the community's name, never its access groups. */
export async function previewInvite(db: Conn, token: string) {
  const [row] = await db
    .select({ link: inviteLinks, name: communities.name, logoUrl: communities.logoUrl })
    .from(inviteLinks)
    .innerJoin(communities, eq(communities.id, inviteLinks.communityId))
    .where(eq(inviteLinks.token, token));
  if (!row) return { valid: false, problem: "not_found" as const, community: null };
  const problem = inviteProblem(row.link);
  return { valid: !problem, problem, community: { name: row.name, logoUrl: row.logoUrl } };
}

/**
 * For the sign-up hook (invite-only communities, waitlist mode) and joining another community: is this a working link of
 * the community for an account with `email`?
 */
export async function isUsableInvite(db: Conn, communityId: string, token: string, email: string | null | undefined) {
  const [link] = await db
    .select()
    .from(inviteLinks)
    .where(and(eq(inviteLinks.token, token), eq(inviteLinks.communityId, communityId)));
  return !!link && !inviteProblem(link) && inviteFitsEmail(link, email);
}

/**
 * Accept an invite link as the signed-in person. Admits a pending member (skipping approval) and adds
 * the link's access groups (source `invite`) and member tags. Each person counts as one use; a member who already has
 * everything the link gives does not use it up. People rejected without a retry date stay out.
 */
export async function redeemInvite(ctx: Ctx, token: string) {
  if (ctx.viewer.kind !== "human" || ctx.viewer.scopes) throw new DomainError("FORBIDDEN", "Invites are accepted by people, in the app", "INVITES_ACCEPTED_PEOPLE_APP");
  const [link] = await ctx.db
    .select()
    .from(inviteLinks)
    .where(and(eq(inviteLinks.token, token), eq(inviteLinks.communityId, ctx.viewer.communityId)));
  if (!link) throw new DomainError("NOT_FOUND", "Invite link not found", "INVITE_LINK_NOT_FOUND");
  const problem = inviteProblem(link);
  if (problem) throw new DomainError("FORBIDDEN", `This invite link is ${problem.replace("_", " ")}`, INVITE_PROBLEM_REASONS[problem]);
  if (!inviteFitsEmail(link, ctx.session?.user.email)) throw new DomainError("FORBIDDEN", "This invitation is for another email address", "INVITE_LINK_OTHER_EMAIL");
  const pending = ctx.viewer.status === "pending";
  if (pending) {
    const [last] = await ctx.db
      .select()
      .from(joinRequests)
      .where(eq(joinRequests.actorId, ctx.viewer.id))
      .orderBy(desc(joinRequests.createdAt))
      .limit(1);
    if (last?.status === "rejected" && (!last.reapplyAfter || last.reapplyAfter > new Date())) {
      throw new DomainError("FORBIDDEN", "Your request to join was declined; an invite link does not override that", "REQUEST_JOIN_WAS_DECLINED_INVITE_LINK");
    }
  }
  const groups = await ctx.db
    .select({ id: inviteLinkAccessGroups.accessGroupId })
    .from(inviteLinkAccessGroups)
    .where(eq(inviteLinkAccessGroups.inviteLinkId, link.id));
  const held = groups.length
    ? await ctx.db
        .select({ id: accessGroupMembers.accessGroupId })
        .from(accessGroupMembers)
        .where(and(eq(accessGroupMembers.actorId, ctx.viewer.id), inArray(accessGroupMembers.accessGroupId, groups.map((g) => g.id))))
    : [];
  const missing = groups.filter((g) => !held.some((h) => h.id === g.id));
  const tags = await ctx.db.select({ id: inviteLinkTags.tagId }).from(inviteLinkTags).where(eq(inviteLinkTags.inviteLinkId, link.id));
  const tagged = tags.length
    ? await ctx.db
        .select({ id: memberTagAssignments.tagId })
        .from(memberTagAssignments)
        .where(and(eq(memberTagAssignments.actorId, ctx.viewer.id), inArray(memberTagAssignments.tagId, tags.map((t) => t.id))))
    : [];
  const missingTags = tags.filter((t) => !tagged.some((h) => h.id === t.id)).map((t) => t.id);
  if (!pending && missing.length === 0 && missingTags.length === 0) return { ok: true as const, gainedSpaceIds: [] as string[] };

  const gained = await ctx.db.transaction(async (tx) => {
    // Counting the use in the same statement that checks the limit keeps concurrent sign-ups within maxUses.
    const [used] = await tx
      .update(inviteLinks)
      .set({ useCount: sql`${inviteLinks.useCount} + 1` })
      .where(
        and(
          eq(inviteLinks.id, link.id),
          isNull(inviteLinks.revokedAt),
          or(isNull(inviteLinks.expiresAt), gt(inviteLinks.expiresAt, new Date())),
          or(isNull(inviteLinks.maxUses), lt(inviteLinks.useCount, inviteLinks.maxUses)),
        ),
      )
      .returning();
    if (!used) throw new DomainError("FORBIDDEN", "This invite link is used up", "INVITE_LINK_USED_UP");
    const gained: string[] = [];
    if (pending) {
      await tx.update(actors).set({ status: "active", updatedAt: new Date() }).where(and(eq(actors.id, ctx.viewer.id), eq(actors.status, "pending")));
      gained.push(...(await admitMember(tx, { id: ctx.viewer.id, communityId: ctx.viewer.communityId })).gainedSpaceIds);
      await tx
        .update(joinRequests)
        .set({ status: "approved", reviewNote: translate(await communityLanguage(ctx.db, ctx.viewer.communityId), /* i18n */ { id: "Joined with an invite link", comment: "Review note on a join request approved by an invite link" }), reviewedAt: new Date() })
        .where(and(eq(joinRequests.actorId, ctx.viewer.id), eq(joinRequests.status, "pending")));
    }
    for (const g of missing) {
      gained.push(...(await addToAccessGroup(tx, { accessGroupId: g.id, actorId: ctx.viewer.id, source: "invite" })).gainedSpaceIds);
    }
    await addTags(tx, [ctx.viewer.id], missingTags, link.createdById);
    const change: AccessChange = { actorId: ctx.viewer.id, gained: [...new Set(gained)], lost: [] };
    await audit(ctx, tx, "invites.redeem", "invite_link", link.id, {
      label: link.label,
      admitted: pending,
      accessGroupIds: missing.map((g) => g.id),
      tagIds: missingTags,
      access: [change],
    });
    return change.gained;
  });
  return { ok: true as const, gainedSpaceIds: gained };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Bulk invite by email (CSV upload, also the fallback path when migrating from another platform).
 * Each new email becomes an unclaimed ("invited") member who is already admitted: signing in with that
 * email, by password or code, claims the profile without approval. Existing members are skipped.
 */
export async function inviteByEmail(ctx: Ctx, input: { invitees: { email: string; name?: string | null }[]; accessGroupIds?: string[]; tagIds?: string[] }) {
  assertAdmin(ctx, "invites.write");
  if (input.invitees.length > MAX_EMAIL_INVITES) throw new DomainError("BAD_REQUEST", `At most ${MAX_EMAIL_INVITES} invitations at a time`, "TOO_MANY_INVITES", { max: MAX_EMAIL_INVITES });
  const groupIds = [...new Set(input.accessGroupIds ?? [])];
  const tagIds = [...new Set(input.tagIds ?? [])];
  await assertGroups(ctx, groupIds);
  await assertTags(ctx, tagIds);

  const skipped: { email: string; reason: "invalid" | "duplicate" | "exists" }[] = [];
  const wanted = new Map<string, string | null>();
  for (const i of input.invitees) {
    const email = i.email.trim().toLowerCase();
    if (!EMAIL.test(email)) skipped.push({ email: i.email, reason: "invalid" });
    else if (wanted.has(email)) skipped.push({ email, reason: "duplicate" });
    else wanted.set(email, i.name?.trim() || null);
  }
  const emails = [...wanted.keys()];
  const existing = emails.length
    ? await ctx.db
        .select({ email: actors.email })
        .from(actors)
        .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.email, emails)))
    : [];
  for (const e of existing) {
    skipped.push({ email: e.email!, reason: "exists" });
    wanted.delete(e.email!);
  }

  const invited = await ctx.db.transaction(async (tx) => {
    const changes: AccessChange[] = [];
    const created: string[] = [];
    for (const [email, name] of wanted) {
      const local = email.split("@")[0]!;
      const [actor] = await tx
        .insert(actors)
        .values({
          communityId: ctx.viewer.communityId,
          kind: "human",
          email,
          handle: await freeHandle(tx, ctx.viewer.communityId, local),
          displayName: name ?? local,
        })
        .returning();
      const gained = (await admitMember(tx, actor!)).gainedSpaceIds;
      for (const accessGroupId of groupIds) gained.push(...(await addToAccessGroup(tx, { accessGroupId, actorId: actor!.id, source: "invite" })).gainedSpaceIds);
      await addTags(tx, [actor!.id], tagIds, ctx.viewer.id);
      changes.push({ actorId: actor!.id, gained: [...new Set(gained)], lost: [] });
      created.push(email);
    }
    if (created.length) {
      await audit(ctx, tx, "invites.email", "community", ctx.viewer.communityId, { count: created.length, accessGroupIds: groupIds, tagIds, access: changes });
    }
    return created;
  });

  const undelivered: string[] = [];
  if (invited.length) {
    const [community] = await ctx.db.select({ name: communities.name, slug: communities.slug }).from(communities).where(eq(communities.id, ctx.viewer.communityId));
    const send = ctx.sendEmail ?? ((m: EmailMessage) => logTransport.send({ ...m, from: "", html: "", headers: {} }));
    for (const email of invited) {
      const url = absoluteWebLink(ctx.webUrl, `/login?mode=otp&email=${encodeURIComponent(email)}`);
      try {
        const language = await languageForEmail(ctx.db, email, community?.slug);
        const name = community?.name ?? translate(language, /* i18n */ { id: "the community", comment: "Stands in for a community whose name is unknown, inside a sentence" });
        await send({
          to: email,
          language,
          subject: translate(language, /* i18n */ { id: "You're invited to join {community}" }, { community: name }),
          text: [
            translate(language, /* i18n */ { id: "You are invited to join {community} without approval." }, { community: name }),
            ...(url ? ["", actionLine(language, translate(language, /* i18n */ { id: "Accept invitation", comment: "Email button" }), url)] : []),
            "",
            translate(language, /* i18n */ { id: "Get a code using this email address to sign in." }),
          ].join("\n"),
          communityId: ctx.viewer.communityId,
        });
      } catch (e) {
        console.error(`[email] invite to ${email} failed`, e);
        undelivered.push(email);
      }
    }
  }
  return { invited, skipped, undelivered };
}
