import type { Language as SupportedLanguage } from "@terminus/contract";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type Ctx, type Viewer } from "./context";
import { loadActorSummaries } from "./actors";
import { audit } from "./audit";
import { notBlockedByViewer } from "./blocks";
import { dmKey } from "./chat";
import { blockPairs, dmRestriction, loadDmCommunity, loadDmProfiles } from "./dm-safety";
import type { EventHandlers } from "./events";
import { assertAdmin, assertScope, viewableSpaceIds } from "./permissions";
import { isTimeZone } from "./event-calendar";
import { communityFields, fieldValuesOf, isPublicField, missingRequired, type FieldValue } from "./profiles";
import { toPlainText, validateRichText } from "./richtext";
import { translate } from "@terminus/i18n/server";
import { actorLanguages, emailLanguage, viewerLanguage, type EmailLanguage } from "./email-language";
import { fillMemberTemplate } from "./templates";

/**
 * New-member activation (#11): the automatic welcome DM, the Get Started checklist, the three key moments of
 * design v0.4 (the first minute after joining, the first post, the first reply), the rules page, the public
 * About page and custom sidebar links.
 */

const { actors, agents, auditLog, chatMessages, chatParticipants, chatReadStates, chatRooms, comments, communities, memberOnboarding, outboxEvents, posts, sidebarLinks, spaceJoinRequests, spaceMembers, spaces } =
  schema;

type Community = typeof communities.$inferSelect;
export type WelcomeDmSettings = schema.WelcomeDmSettings;
export type ChecklistItem = schema.ChecklistItem;
type RichText = { type: "doc"; content?: unknown[] };

// --- Welcome DM ----------------------------------------------------------------------------------

/** The welcome DM until an admin writes their own, in a language; `{name}` and `{community}` are filled in when it is sent. */
export const defaultWelcomeTemplate = (language: EmailLanguage) =>
  translate(
    language,
    /* i18n */ {
      id: "Hi {name}, welcome to {community}! I'm the community guide. Start by completing your profile and saying hello in the introductions space. If you have any questions, just reply to me.",
      comment: "Default welcome DM; {name} and {community} are template variables filled in when it is sent",
    },
    { name: "{name}", community: "{community}" },
  );

/** The welcome DM settings; the default template in `language` (the new member's when it is sent, the admin's in settings). */
export const welcomeDmSettings = (community: Pick<Community, "welcomeDm">, language: EmailLanguage = "en"): WelcomeDmSettings => ({
  enabled: true,
  senderId: null,
  delayMinutes: 2,
  template: defaultWelcomeTemplate(language),
  ...(community.welcomeDm ?? {}),
});

/** `{name}` / `{community}` (or the legacy `{名字}` / `{社区名}`) filled in. */
export function renderWelcomeTemplate(template: string, vars: { name: string; community: string }) {
  return fillMemberTemplate(template, vars);
}

const textDoc = (text: string): RichText => ({
  type: "doc",
  content: text.split("\n").map((line) => ({ type: "paragraph", content: line ? [{ type: "text", text: line }] : [] })),
});

/** The sender: the configured one if still usable, else the community's built-in guide agent. */
async function welcomeSender(db: Conn, communityId: string, senderId: string | null) {
  if (senderId) {
    const [sender] = await db
      .select()
      .from(actors)
      .where(and(eq(actors.id, senderId), eq(actors.communityId, communityId), eq(actors.status, "active")));
    if (sender && (sender.kind === "agent" || sender.role !== "member")) return sender;
  }
  const [guide] = await db
    .select({ actor: actors })
    .from(agents)
    .innerJoin(actors, eq(actors.id, agents.actorId))
    .where(and(eq(actors.communityId, communityId), eq(agents.isBuiltin, true), eq(actors.status, "active")))
    .orderBy(asc(actors.createdAt))
    .limit(1);
  return guide?.actor ?? null;
}

/**
 * Called on admission (inside its transaction): schedules the welcome DM on the outbox, `delayMinutes` from now.
 * The worker sends it then (`welcome_dm.due`), with the settings and the inbox as they are at that moment.
 */
export async function scheduleWelcomeDm(db: Conn, actor: { id: string; communityId: string }) {
  const [community] = await db.select({ welcomeDm: communities.welcomeDm }).from(communities).where(eq(communities.id, actor.communityId));
  if (!community) return null;
  const settings = welcomeDmSettings(community);
  if (!settings.enabled) return null;
  const [member] = await db.select({ kind: actors.kind }).from(actors).where(eq(actors.id, actor.id));
  if (member?.kind !== "human") return null;
  const minutes = Math.min(5, Math.max(1, settings.delayMinutes));
  const [event] = await db
    .insert(outboxEvents)
    .values({
      type: "welcome_dm.due",
      payload: { subjectType: "actor", subjectId: actor.id, actorId: actor.id, communityId: actor.communityId },
      availableAt: sql`now() + make_interval(mins => ${minutes})`,
    })
    .returning({ id: outboxEvents.id, availableAt: outboxEvents.availableAt });
  return event!;
}

export type WelcomeDmResult =
  | { sent: true; roomId: string; messageId: string }
  | { sent: false; reason: "not_member" | "disabled" | "no_sender" | "conversation_exists" | "dm_restricted" };

/**
 * Sends the welcome DM to a newly admitted member, as the configured sender. Skipped when the feature is
 * off, when the two already have a conversation (whoever started it), and when DMs between them are refused
 * outright: a block, the member's or the community's DMs off.
 *
 * The member's "agents may not message me first" switch does not stop it: the welcome DM is a one-time greeting
 * an admin configured for everyone who joins, not an agent reaching out on its own. It sends no notification
 * (no push, no email): it waits in the inbox, pinned to the top until read. Idempotent (a second delivery
 * finds the conversation).
 */
export async function deliverWelcomeDm(db: Db, actorId: string): Promise<WelcomeDmResult> {
  const [member] = await db.select().from(actors).where(eq(actors.id, actorId));
  if (!member || member.kind !== "human" || member.status !== "active") return { sent: false, reason: "not_member" };
  const [community] = await db.select().from(communities).where(eq(communities.id, member.communityId));
  const settings = welcomeDmSettings(community!, (await actorLanguages(db, [member.id])).get(member.id) ?? emailLanguage(community?.defaultLanguage));
  if (!settings.enabled) return { sent: false, reason: "disabled" };
  const sender = await welcomeSender(db, member.communityId, settings.senderId);
  if (!sender || sender.id === member.id) return { sent: false, reason: "no_sender" };
  const key = dmKey(sender.id, member.id);
  const [existing] = await db
    .select({ id: chatRooms.id })
    .from(chatRooms)
    .where(and(eq(chatRooms.communityId, member.communityId), eq(chatRooms.dmKey, key)));
  if (existing) return { sent: false, reason: "conversation_exists" };

  const viewer: Viewer = { id: sender.id, communityId: sender.communityId, kind: sender.kind, role: sender.role };
  const ctx: Ctx = { db, viewer };
  const profiles = await loadDmProfiles(ctx, [sender.id, member.id]);
  const restriction = dmRestriction(profiles.get(sender.id)!, profiles.get(member.id)!, await loadDmCommunity(ctx), {
    blocks: await blockPairs(ctx, [member.id]),
    // An admin-configured greeting, not an agent writing first (see above).
    toHasWritten: true,
  });
  if (restriction) return { sent: false, reason: "dm_restricted" };

  const text = renderWelcomeTemplate(settings.template, { name: member.displayName, community: community!.name });
  return db.transaction(async (tx) => {
    const [room] = await tx
      .insert(chatRooms)
      .values({ communityId: member.communityId, kind: "dm", dmKey: key, createdById: sender.id })
      .onConflictDoNothing()
      .returning();
    if (!room) return { sent: false as const, reason: "conversation_exists" as const };
    await tx.insert(chatParticipants).values([
      { roomId: room.id, actorId: sender.id },
      { roomId: room.id, actorId: member.id, pinnedUntilRead: true },
    ]);
    const [message] = await tx.insert(chatMessages).values({ roomId: room.id, authorId: sender.id, body: textDoc(text), bodyText: text }).returning();
    await tx.update(chatRooms).set({ lastMessageAt: message!.createdAt }).where(eq(chatRooms.id, room.id));
    await tx.insert(chatReadStates).values({ roomId: room.id, actorId: sender.id, lastReadMessageId: message!.id });
    await audit(ctx, tx, "welcome_dm.sent", "chat_room", room.id, { memberId: member.id, messageId: message!.id });
    return { sent: true as const, roomId: room.id, messageId: message!.id };
  });
}

/** Worker handlers: the welcome DM when it falls due. */
export function onboardingEventHandlers(): EventHandlers {
  return {
    "welcome_dm.due": [
      async (event, { db }) => {
        await deliverWelcomeDm(db, event.subjectId);
      },
    ],
  };
}

// --- Get Started checklist -----------------------------------------------------------------------

/** The Get Started steps until an admin sets their own, in the reader's language. */
export const defaultChecklist = (language: EmailLanguage): ChecklistItem[] => {
  const t = (descriptor: Parameters<typeof translate>[1]) => translate(language, descriptor);
  return [
    { id: "profile", kind: "profile", title: t(/* i18n */ { id: "Complete your profile", comment: "Get Started checklist step" }), description: t(/* i18n */ { id: "Add a short bio so people know who you are." }) },
    { id: "introduce", kind: "introduce", title: t(/* i18n */ { id: "Introduce yourself", comment: "Get Started checklist step" }), description: t(/* i18n */ { id: "Say hello in the introductions space and meet everyone." }) },
    { id: "join_space", kind: "join_space", title: t(/* i18n */ { id: "Join a space you're interested in", comment: "Get Started checklist step" }), description: t(/* i18n */ { id: "Find people you click with." }) },
  ];
};

export const MAX_CHECKLIST_ITEMS = 8;

const checklistOf = (community: Pick<Community, "checklist">, language: EmailLanguage = "en") => (community.checklist?.length ? community.checklist : defaultChecklist(language));

async function loadCommunity(ctx: Ctx) {
  const [community] = await ctx.db.select().from(communities).where(eq(communities.id, ctx.viewer.communityId));
  if (!community) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  return community;
}

async function progressOf(db: Conn, actorId: string) {
  const [row] = await db.select().from(memberOnboarding).where(eq(memberOnboarding.actorId, actorId));
  return row ?? null;
}

/** Which steps a member has done, from their data (built-in kinds) or their own tick (custom steps). */
export async function checklistDone(db: Conn, member: typeof actors.$inferSelect, items: ChecklistItem[], ticked: string[]) {
  const done = new Set<string>();
  const kinds = new Set(items.map((i) => i.kind));
  let profileDone = false;
  if (kinds.has("profile")) {
    const fields = await communityFields(db, member.communityId);
    const values = (await fieldValuesOf(db, fields, [member.id])).get(member.id);
    profileDone = !!(member.headline?.trim() || member.bio?.trim()) && missingRequired(fields, values).length === 0;
  }
  const published = and(eq(posts.authorId, member.id), eq(posts.status, "published"), isNull(posts.deletedAt));
  for (const item of items) {
    let ok = false;
    switch (item.kind) {
      case "profile":
        ok = profileDone;
        break;
      case "introduce": {
        const [row] = await db
          .select({ id: posts.id })
          .from(posts)
          .where(and(published, item.spaceId ? eq(posts.spaceId, item.spaceId) : undefined))
          .limit(1);
        ok = !!row;
        break;
      }
      case "join_space": {
        if (item.spaceId) {
          const [row] = await db
            .select({ id: spaceMembers.spaceId })
            .from(spaceMembers)
            .where(and(eq(spaceMembers.spaceId, item.spaceId), eq(spaceMembers.actorId, member.id)));
          ok = !!row;
        } else {
          // Spaces given on admission do not count: a space the member joined, or asked to join and got in.
          const [joined] = await db
            .select({ id: auditLog.id })
            .from(auditLog)
            .where(and(eq(auditLog.actorId, member.id), eq(auditLog.action, "spaces.join")))
            .limit(1);
          const [approved] = joined
            ? [joined]
            : await db
                .select({ id: spaceJoinRequests.id })
                .from(spaceJoinRequests)
                .where(and(eq(spaceJoinRequests.actorId, member.id), eq(spaceJoinRequests.status, "approved")))
                .limit(1);
          ok = !!approved;
        }
        break;
      }
      case "comment": {
        const [row] = await db
          .select({ id: comments.id })
          .from(comments)
          .innerJoin(posts, eq(posts.id, comments.postId))
          .where(and(eq(comments.authorId, member.id), eq(comments.status, "published"), isNull(comments.deletedAt), ne(posts.authorId, member.id)))
          .limit(1);
        ok = !!row;
        break;
      }
      case "custom":
        ok = ticked.includes(item.id);
        break;
    }
    if (ok) done.add(item.id);
  }
  return done;
}

/** The space for introductions: the checklist's `introduce` step, else a space called introductions / welcome (in any of our languages). */
async function introSpace(ctx: Ctx, items: ChecklistItem[]) {
  const configured = items.find((i) => i.kind === "introduce" && i.spaceId)?.spaceId;
  const candidates = await ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji, slug: spaces.slug, visibility: spaces.visibility })
    .from(spaces)
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), eq(spaces.type, "posts"), isNull(spaces.deletedAt), eq(spaces.membersCanPost, true)));
  const pick =
    candidates.find((s) => s.id === configured) ??
    candidates.find((s) => /intro|welcome|bienvenue|présent|bienvenid|presenta|新人|报到|報到|自我介绍|自我介紹/i.test(`${s.slug} ${s.name}`) && s.visibility === "open");
  if (!pick) return null;
  const [members] = await ctx.db.select({ n: count() }).from(spaceMembers).where(eq(spaceMembers.spaceId, pick.id));
  return { id: pick.id, name: pick.name, emoji: pick.emoji, memberCount: members?.n ?? 0 };
}

/** The member's first published post, when its moment has not been shown yet. */
async function firstPostMoment(ctx: Ctx, member: typeof actors.$inferSelect, seenAt: Date | null) {
  if (seenAt) return null;
  const [first] = await ctx.db
    .select({ id: posts.id, title: posts.title, spaceId: posts.spaceId, status: posts.status, createdAt: posts.createdAt })
    .from(posts)
    .where(and(eq(posts.authorId, member.id), inArray(posts.status, ["published", "pending"]), isNull(posts.deletedAt)))
    .orderBy(asc(posts.createdAt))
    .limit(1);
  // Only posts written since joining (not imported history), within the last day.
  if (!first || first.createdAt < member.joinedAt || Date.now() - first.createdAt.getTime() > 86_400_000) return null;
  const [space] = await ctx.db.select({ name: spaces.name, visibility: spaces.visibility }).from(spaces).where(eq(spaces.id, first.spaceId));
  const [members] = await ctx.db
    .select({ n: count() })
    .from(spaceMembers)
    .innerJoin(actors, eq(actors.id, spaceMembers.actorId))
    .where(and(eq(spaceMembers.spaceId, first.spaceId), eq(actors.status, "active"), ne(actors.id, member.id)));
  return {
    postId: first.id,
    title: first.title,
    spaceId: first.spaceId,
    spaceName: space?.name ?? "",
    /** Members of the space who can see it now (0 while it waits for review). */
    audience: first.status === "published" ? (members?.n ?? 0) : 0,
    pendingReview: first.status === "pending",
  };
}

/**
 * The viewer's onboarding state: the Get Started checklist (hidden once every step is done or the member
 * closed it), whether to show the welcome page, and the first-post moment. Agents have none.
 */
export async function getOnboarding(ctx: Ctx) {
  assertScope(ctx, "onboarding.read");
  const [community, [member], progress] = await Promise.all([
    loadCommunity(ctx),
    ctx.db.select().from(actors).where(eq(actors.id, ctx.viewer.id)),
    progressOf(ctx.db, ctx.viewer.id),
  ]);
  const human = member!.kind === "human";
  const items = checklistOf(community, await viewerLanguage(ctx));
  const done = human && community.checklistEnabled ? await checklistDone(ctx.db, member!, items, progress?.doneItemIds ?? []) : new Set<string>();
  const complete = items.every((i) => done.has(i.id));
  const dismissed = !!progress?.checklistDismissedAt;
  // The welcome page is for new members: shown once, in their first week.
  const recent = Date.now() - member!.joinedAt.getTime() < 7 * 86_400_000;
  return {
    checklist: {
      enabled: community.checklistEnabled && human,
      visible: community.checklistEnabled && human && !complete && !dismissed,
      dismissed,
      complete,
      doneCount: items.filter((i) => done.has(i.id)).length,
      items: items.map((i) => ({ ...i, description: i.description ?? null, url: i.url ?? null, spaceId: i.spaceId ?? null, done: done.has(i.id) })),
    },
    showWelcome: human && recent && !progress?.welcomeSeenAt,
    firstPost: human ? await firstPostMoment(ctx, member!, progress?.firstPostSeenAt ?? null) : null,
  };
}

/** The member's own marks: saw the welcome page or the first-post moment, closed the checklist, ticked a custom step. */
export async function updateOnboarding(
  ctx: Ctx,
  input: { welcomeSeen?: boolean; firstPostSeen?: boolean; checklistDismissed?: boolean; item?: { id: string; done: boolean } },
) {
  assertScope(ctx, "onboarding.write");
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Onboarding is for members", "ONBOARDING_MEMBERS");
  const progress = await progressOf(ctx.db, ctx.viewer.id);
  let ticked = progress?.doneItemIds ?? [];
  if (input.item) {
    const item = checklistOf(await loadCommunity(ctx)).find((i) => i.id === input.item!.id);
    if (!item) throw new DomainError("NOT_FOUND", "Checklist step not found", "CHECKLIST_STEP_NOT_FOUND");
    if (item.kind !== "custom") throw new DomainError("BAD_REQUEST", "This step is checked automatically", "STEP_CHECKED_AUTOMATICALLY");
    ticked = input.item.done ? [...new Set([...ticked, item.id])] : ticked.filter((id) => id !== item.id);
  }
  const now = new Date();
  const values = {
    welcomeSeenAt: input.welcomeSeen ? (progress?.welcomeSeenAt ?? now) : (progress?.welcomeSeenAt ?? null),
    firstPostSeenAt: input.firstPostSeen ? (progress?.firstPostSeenAt ?? now) : (progress?.firstPostSeenAt ?? null),
    checklistDismissedAt:
      input.checklistDismissed === undefined ? (progress?.checklistDismissedAt ?? null) : input.checklistDismissed ? (progress?.checklistDismissedAt ?? now) : null,
    doneItemIds: ticked,
  };
  await ctx.db
    .insert(memberOnboarding)
    .values({ actorId: ctx.viewer.id, ...values })
    .onConflictDoUpdate({ target: memberOnboarding.actorId, set: values });
  return getOnboarding(ctx);
}

/**
 * The "first minute" page: the community, how many people are here, three members most like the viewer
 * (shared spaces and matching public profile fields) to say hello to, and where to introduce yourself.
 */
export async function getWelcome(ctx: Ctx) {
  assertScope(ctx, "onboarding.read");
  const community = await loadCommunity(ctx);
  const [[members], [me]] = await Promise.all([
    ctx.db
      .select({ n: count() })
      .from(actors)
      // People who joined: invited ones who never signed in do not count yet.
      .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active"), eq(actors.kind, "human"), isNotNull(actors.userId))),
    ctx.db.select().from(actors).where(eq(actors.id, ctx.viewer.id)),
  ]);
  const mySpaces = (await ctx.db.select({ id: spaceMembers.spaceId }).from(spaceMembers).where(eq(spaceMembers.actorId, ctx.viewer.id))).map((s) => s.id);
  const shared = sql<number>`count(distinct ${spaceMembers.spaceId})::int`;
  const candidates = await ctx.db
    .select({ id: actors.id, shared })
    .from(actors)
    .leftJoin(spaceMembers, and(eq(spaceMembers.actorId, actors.id), mySpaces.length ? inArray(spaceMembers.spaceId, mySpaces) : sql`false`))
    .where(
      and(
        eq(actors.communityId, ctx.viewer.communityId),
        eq(actors.status, "active"),
        eq(actors.kind, "human"),
        eq(actors.showInDirectory, true),
        ne(actors.id, ctx.viewer.id),
        notBlockedByViewer(ctx, actors.id),
      ),
    )
    .groupBy(actors.id)
    .orderBy(desc(shared), sql`${actors.lastSeenAt} desc nulls last`)
    .limit(30);
  // Public profile fields that match the viewer's (same option, place or text).
  const fields = (await communityFields(ctx.db, ctx.viewer.communityId)).filter(isPublicField);
  const values = await fieldValuesOf(ctx.db, fields, [ctx.viewer.id, ...candidates.map((c) => c.id)]);
  const mine = values.get(ctx.viewer.id);
  const label = (v: FieldValue) => (typeof v === "object" && !Array.isArray(v) ? v.label : String(v));
  const common = (id: string) => {
    const theirs = values.get(id);
    const out: string[] = [];
    for (const f of fields) {
      const a = mine?.get(f.id);
      const b = theirs?.get(f.id);
      if (a === undefined || b === undefined || f.type === "long_text") continue;
      if (Array.isArray(a) && Array.isArray(b)) out.push(...a.filter((x) => b.includes(x)));
      else if (label(a).trim() && label(a).trim().toLowerCase() === label(b).trim().toLowerCase()) out.push(label(a));
    }
    return out;
  };
  const ranked = candidates
    .map((c) => ({ ...c, common: common(c.id) }))
    .sort((a, b) => b.common.length * 2 + b.shared - (a.common.length * 2 + a.shared))
    .slice(0, 3);
  const people = await loadActorSummaries(ctx, ranked.map((r) => r.id));
  const language = await viewerLanguage(ctx);
  const items = checklistOf(community, language);
  return {
    community: { name: community.name, logoUrl: community.logoUrl, description: community.description, introVideoUrl: community.introVideoUrl },
    memberCount: members?.n ?? 0,
    similar: ranked.map((r) => ({
      actor: people.get(r.id)!,
      /** Why they are suggested: values in common, else the spaces they share with the viewer. */
      reason: r.common.length
        ? translate(language, /* i18n */ { id: "Like you: {values}", comment: "Why a member is suggested: profile values you share" }, { values: r.common.slice(0, 2).join(translate(language, /* i18n */ { id: ", ", comment: "Separator between names in a list" })) })
        : r.shared
          ? translate(language, /* i18n */ { id: "{count, plural, one {In # space with you} other {In # spaces with you}}", comment: "Why a member is suggested: spaces you share" }, { count: r.shared })
          : null,
    })),
    introSpace: await introSpace(ctx, items),
    introDraft: me!.headline
      ? translate(language, /* i18n */ { id: "Hi everyone, I'm {name}, {headline}. Lately I've been thinking about…", comment: "Draft of a new member's introduction post" }, { name: me!.displayName, headline: me!.headline })
      : translate(language, /* i18n */ { id: "Hi everyone, I'm {name}. Lately I've been thinking about…", comment: "Draft of a new member's introduction post" }, { name: me!.displayName }),
  };
}

// --- Admin settings ------------------------------------------------------------------------------

export async function getOnboardingSettings(ctx: Ctx) {
  assertAdmin(ctx, "onboarding.settings");
  const community = await loadCommunity(ctx);
  const language = await viewerLanguage(ctx);
  const welcomeDm = welcomeDmSettings(community, language);
  const sender = await welcomeSender(ctx.db, ctx.viewer.communityId, welcomeDm.senderId);
  const senders = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(
      and(
        eq(actors.communityId, ctx.viewer.communityId),
        eq(actors.status, "active"),
        sql`(${actors.kind} = 'agent' or ${actors.role} in ('admin', 'moderator'))`,
      ),
    );
  const people = await loadActorSummaries(ctx, [...senders.map((s) => s.id), sender?.id ?? null]);
  return {
    welcomeDm,
    /** Who sends it right now (the default guide agent when `senderId` is null); null: nobody, so nothing is sent. */
    effectiveSender: sender ? (people.get(sender.id) ?? null) : null,
    senders: senders.map((s) => people.get(s.id)!),
    checklistEnabled: community.checklistEnabled,
    checklist: checklistOf(community, language).map((i) => ({ ...i, description: i.description ?? null, url: i.url ?? null, spaceId: i.spaceId ?? null })),
    description: community.description,
    about: community.about,
    introVideoUrl: community.introVideoUrl,
  };
}

/** Welcome DM, checklist steps, About text and intro video (admins). */
export async function updateOnboardingSettings(
  ctx: Ctx,
  input: {
    welcomeDm?: Partial<WelcomeDmSettings>;
    checklistEnabled?: boolean;
    checklist?: (Omit<ChecklistItem, "id"> & { id?: string })[] | null;
    description?: string | null;
    about?: RichText | null;
    introVideoUrl?: string | null;
  },
) {
  assertAdmin(ctx, "onboarding.settings");
  const community = await loadCommunity(ctx);
  const changes: Partial<Community> = {};
  if (input.welcomeDm) {
    const next = { ...welcomeDmSettings(community, await viewerLanguage(ctx)), ...input.welcomeDm };
    if (next.delayMinutes < 1 || next.delayMinutes > 5) throw new DomainError("BAD_REQUEST", "The welcome DM goes out 1 to 5 minutes after joining", "WELCOME_DM_GOES_OUT_1_5");
    if (!next.template.trim()) throw new DomainError("BAD_REQUEST", "Write the welcome message", "WRITE_WELCOME_MESSAGE");
    if (next.senderId) {
      const [sender] = await ctx.db
        .select()
        .from(actors)
        .where(and(eq(actors.id, next.senderId), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")));
      if (!sender) throw new DomainError("NOT_FOUND", "Sender not found", "SENDER_NOT_FOUND");
      if (sender.kind === "human" && sender.role === "member") throw new DomainError("BAD_REQUEST", "The sender must be an agent, an admin or a moderator", "SENDER_MUST_AGENT_ADMIN_MODERATOR");
    }
    changes.welcomeDm = next;
  }
  if (input.checklistEnabled !== undefined) changes.checklistEnabled = input.checklistEnabled;
  if (input.checklist !== undefined) {
    if (input.checklist && input.checklist.length > MAX_CHECKLIST_ITEMS) throw new DomainError("BAD_REQUEST", `At most ${MAX_CHECKLIST_ITEMS} steps`, "TOO_MANY_CHECKLIST_STEPS", { max: MAX_CHECKLIST_ITEMS });
    const spaceIds = (input.checklist ?? []).flatMap((i) => (i.spaceId ? [i.spaceId] : []));
    if (spaceIds.length) {
      const found = await ctx.db
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(inArray(spaces.id, spaceIds), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)));
      if (found.length !== new Set(spaceIds).size) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
    }
    const seen = new Set<string>();
    changes.checklist = input.checklist?.length
      ? input.checklist.map((i) => {
          let id = i.id ?? (i.kind === "custom" ? Bun.randomUUIDv7() : i.kind);
          if (seen.has(id)) id = Bun.randomUUIDv7();
          seen.add(id);
          return { id, kind: i.kind, title: i.title.trim(), description: i.description?.trim() || null, url: i.url?.trim() || null, spaceId: i.spaceId ?? null };
        })
      : null;
  }
  if (input.description !== undefined) {
    changes.description = input.description?.trim() || null;
    changes.about = null;
  }
  if (input.about !== undefined) {
    const about = input.about ? validateRichText(input.about) : null;
    const text = about ? toPlainText(about) : "";
    changes.about = text ? about : null;
    changes.description = text ? text.slice(0, 5000) : null;
  }
  if (input.introVideoUrl !== undefined) changes.introVideoUrl = input.introVideoUrl?.trim() || null;
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(communities)
      .set({ ...changes, updatedAt: new Date() })
      .where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "onboarding.settings", "community", ctx.viewer.communityId, { changed: Object.keys(changes) });
  });
  return getOnboardingSettings(ctx);
}

// --- Rules ---------------------------------------------------------------------------------------

/** The community rules, for members, moderators and agents (e.g. a moderator agent citing them). */
export async function getCommunityRules(ctx: Ctx) {
  assertScope(ctx, "community.read");
  const community = await loadCommunity(ctx);
  const rules = community.rules ?? null;
  return { rules, rulesText: rules ? toPlainText(rules) : "", updatedAt: community.rulesUpdatedAt };
}

export async function updateCommunityRules(ctx: Ctx, input: { rules: RichText | null }) {
  assertAdmin(ctx, "community.rules");
  const rules = input.rules ? validateRichText(input.rules) : null;
  const empty = !rules || !toPlainText(rules);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(communities)
      .set({ rules: empty ? null : rules, rulesUpdatedAt: new Date(), updatedAt: new Date() })
      .where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "community.rules", "community", ctx.viewer.communityId);
  });
  return getCommunityRules(ctx);
}

// --- About (public) ------------------------------------------------------------------------------

/**
 * The About page, readable without signing in: name, logo, description, intro video, how to join, how many
 * members and who the admins are (those listed in the directory). Nothing else: no spaces, posts, emails or
 * member lists.
 */
export async function aboutCommunity(db: Conn, where: { communityId?: string; slug?: string }) {
  const [community] = await db
    .select()
    .from(communities)
    .where(where.communityId ? eq(communities.id, where.communityId) : where.slug ? eq(communities.slug, where.slug) : undefined)
    .orderBy(asc(communities.createdAt))
    .limit(1);
  if (!community) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  const active = and(eq(actors.communityId, community.id), eq(actors.status, "active"), eq(actors.kind, "human"));
  const [[members], admins] = await Promise.all([
    // People who joined: invited ones who never signed in do not count yet.
    db.select({ n: count() }).from(actors).where(and(active, isNotNull(actors.userId))),
    db
      .select({ displayName: actors.displayName, handle: actors.handle, avatarUrl: actors.avatarUrl, headline: actors.headline })
      .from(actors)
      .where(and(active, eq(actors.role, "admin"), eq(actors.showInDirectory, true)))
      .orderBy(asc(actors.joinedAt))
      .limit(10),
  ]);
  return {
    name: community.name,
    slug: community.slug,
    logoUrl: community.logoUrl,
    description: community.description,
    about: community.about ?? null,
    introVideoUrl: community.introVideoUrl,
    joinPolicy: community.joinPolicy,
    brandColor: community.brandColor,
    topBarSpace: null as { id: string; name: string; emoji: string | null } | null,
    topBarSpaceId: community.topBarSpaceId,
    memberCount: members?.n ?? 0,
    admins,
  };
}

/** The About page for members, with the top bar's pinned space when they can see it (secret ones stay hidden). */
export async function getAbout(ctx: Ctx) {
  assertScope(ctx, "community.read");
  const { topBarSpaceId, ...about } = await aboutCommunity(ctx.db, { communityId: ctx.viewer.communityId });
  if (!topBarSpaceId || !(await viewableSpaceIds(ctx, [topBarSpaceId])).has(topBarSpaceId)) return about;
  const [space] = await ctx.db
    .select({ id: spaces.id, name: spaces.name, emoji: spaces.emoji })
    .from(spaces)
    .where(and(eq(spaces.id, topBarSpaceId), isNull(spaces.deletedAt)));
  return { ...about, topBarSpace: space ?? null };
}

// --- Community settings (#18) --------------------------------------------------------------------

type Language = SupportedLanguage;

export async function getCommunitySettings(ctx: Ctx) {
  assertAdmin(ctx, "community.settings");
  const [c] = await ctx.db.select().from(communities).where(eq(communities.id, ctx.viewer.communityId));
  if (!c) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  return { name: c.name, slug: c.slug, logoUrl: c.logoUrl, brandColor: c.brandColor, defaultLanguage: c.defaultLanguage as Language, timezone: c.timezone, topBarSpaceId: c.topBarSpaceId };
}

/** Name, logo, brand colour (the contract checks its contrast), default language, time zone and the top bar's pinned space. */
export async function updateCommunitySettings(
  ctx: Ctx,
  input: { name?: string; logoUrl?: string | null; brandColor?: string | null; defaultLanguage?: Language; timezone?: string | null; topBarSpaceId?: string | null },
) {
  assertAdmin(ctx, "community.settings");
  if (input.timezone && !isTimeZone(input.timezone)) throw new DomainError("BAD_REQUEST", "Unknown time zone", "UNKNOWN_TIME_ZONE");
  if (input.topBarSpaceId) {
    const [space] = await ctx.db
      .select({ id: spaces.id, visibility: spaces.visibility })
      .from(spaces)
      .where(and(eq(spaces.id, input.topBarSpaceId), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)));
    if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
    if (space.visibility === "secret") throw new DomainError("BAD_REQUEST", "Secret spaces cannot be pinned to the top bar", "SECRET_SPACES_CANNOT_PINNED_TOP_BAR");
  }
  const changes = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  if (Object.keys(changes).length) {
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(communities)
        .set({ ...changes, brandColor: input.brandColor === undefined ? undefined : (input.brandColor?.toUpperCase() ?? null), updatedAt: new Date() })
        .where(eq(communities.id, ctx.viewer.communityId));
      await audit(ctx, tx, "community.settings", "community", ctx.viewer.communityId, changes);
    });
  }
  return getCommunitySettings(ctx);
}

// --- Sidebar links -------------------------------------------------------------------------------

export const MAX_SIDEBAR_LINKS = 20;

const safeUrl = (url: string) => {
  const u = url.trim();
  if (!/^https?:\/\//i.test(u) && !u.startsWith("/")) throw new DomainError("BAD_REQUEST", "Links start with https:// or /", "LINKS_START_HTTPS");
  return u;
};

export async function listSidebarLinks(ctx: Ctx) {
  assertScope(ctx, "community.read");
  const items = await ctx.db
    .select({ id: sidebarLinks.id, label: sidebarLinks.label, url: sidebarLinks.url, emoji: sidebarLinks.emoji, position: sidebarLinks.position })
    .from(sidebarLinks)
    .where(eq(sidebarLinks.communityId, ctx.viewer.communityId))
    .orderBy(asc(sidebarLinks.position), asc(sidebarLinks.createdAt));
  return { items };
}

export async function createSidebarLink(ctx: Ctx, input: { label: string; url: string; emoji?: string | null }) {
  assertAdmin(ctx, "community.links");
  const { items } = await listSidebarLinks(ctx);
  if (items.length >= MAX_SIDEBAR_LINKS) throw new DomainError("BAD_REQUEST", `At most ${MAX_SIDEBAR_LINKS} links`, "TOO_MANY_SIDEBAR_LINKS", { max: MAX_SIDEBAR_LINKS });
  await ctx.db.transaction(async (tx) => {
    const [link] = await tx
      .insert(sidebarLinks)
      .values({ communityId: ctx.viewer.communityId, label: input.label.trim(), url: safeUrl(input.url), emoji: input.emoji?.trim() || null, position: items.length })
      .returning();
    await audit(ctx, tx, "community.links.create", "sidebar_link", link!.id, { label: link!.label });
  });
  return listSidebarLinks(ctx);
}

export async function updateSidebarLink(ctx: Ctx, input: { linkId: string; label?: string; url?: string; emoji?: string | null; position?: number }) {
  assertAdmin(ctx, "community.links");
  await ctx.db.transaction(async (tx) => {
    const [link] = await tx
      .update(sidebarLinks)
      .set({
        ...(input.label !== undefined ? { label: input.label.trim() } : {}),
        ...(input.url !== undefined ? { url: safeUrl(input.url) } : {}),
        ...(input.emoji !== undefined ? { emoji: input.emoji?.trim() || null } : {}),
        ...(input.position !== undefined ? { position: input.position } : {}),
      })
      .where(and(eq(sidebarLinks.id, input.linkId), eq(sidebarLinks.communityId, ctx.viewer.communityId)))
      .returning();
    if (!link) throw new DomainError("NOT_FOUND", "Link not found", "LINK_NOT_FOUND");
    await audit(ctx, tx, "community.links.update", "sidebar_link", link.id);
  });
  return listSidebarLinks(ctx);
}

export async function deleteSidebarLink(ctx: Ctx, linkId: string) {
  assertAdmin(ctx, "community.links");
  await ctx.db.transaction(async (tx) => {
    const [link] = await tx
      .delete(sidebarLinks)
      .where(and(eq(sidebarLinks.id, linkId), eq(sidebarLinks.communityId, ctx.viewer.communityId)))
      .returning();
    if (!link) throw new DomainError("NOT_FOUND", "Link not found", "LINK_NOT_FOUND");
    await audit(ctx, tx, "community.links.delete", "sidebar_link", link.id);
  });
  return listSidebarLinks(ctx);
}
