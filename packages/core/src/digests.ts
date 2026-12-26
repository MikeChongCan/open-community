import { translate, translateAll } from "@terminus/i18n/server";
import { previewText } from "@terminus/contract/richtext";
import { actorLanguages, viewerLanguage, type EmailLanguage } from "./email-language";
import { and, desc, eq, gte, inArray, isNull, lte, ne, notExists, sql } from "drizzle-orm";
import { schema, type Db } from "@terminus/db";
import { DIGEST_RULES, NOTIFICATION_TABS } from "@terminus/contract/notification-types";
import { DomainError, type Ctx } from "./context";
import { audit } from "./audit";
import { assertAdmin, assertScope } from "./permissions";
import { loadActorSummaries } from "./actors";
import { settingsOf } from "./notification-channels";
import { emailAddresses, emailFooter, notificationHeadline, oneClickUnsubscribeUrl, someone, type DeliveryDeps } from "./notification-delivery";
import { visibleNotifications } from "./notifications";
import { moderatedSpaceIds, seesAuthor, seesLikes } from "./post-privacy";
import { upcomingEventsForDigest } from "./community-events";
import { absoluteWebLink } from "./web-links";

const { actors, comments, communities, digestDeliveries, notifications, posts, reactions, spaceMembers, spaces } = schema;

/**
 * Two emails besides single notifications: a daily summary of unread likes, comments and mentions, and a
 * personalized weekly digest of the member's spaces. Both go out once per member per period (a
 * `digest_deliveries` row records that it was sent, or why it was skipped). Posts and spaces kept out of the
 * feed are kept out of digests; members still onboarding (pending) get neither.
 *
 * Hot posts are ranked by an explainable score, the same whoever (or whatever agent) writes the intro:
 * score = 2 × comments + likes, plus a boost for pinned posts (`DIGEST_RULES`). It counts only what the member may see:
 * hidden likes and hidden comment sections add nothing, so neither the score nor the order gives them away.
 */

const DAY = 86_400_000;
/** Daily summaries go out from this hour (UTC); weekly digests from this hour on Mondays. */
export const DIGEST_HOUR_UTC = 8;

export type DigestSections = { hotPosts: boolean; hotComments: boolean; events: boolean; newMembers: boolean; stats: boolean };
export type DigestSettings = { enabled: boolean; title: string; intro: string; introById: string | null; sections: DigestSections };

const DEFAULT_TITLE = /* i18n */ { id: "This week in the community", comment: "Default title of the weekly digest email" };
/** The default title saved before the product spoke other languages. */
const LEGACY_DEFAULT_TITLE = "本周社区精选";

/** A title admins never changed: the default in any language (it is shown translated, so it may be saved back that way). */
const isDefaultTitle = (title: string) => title === LEGACY_DEFAULT_TITLE || Object.values(translateAll(DEFAULT_TITLE)).includes(title);

/** The digest's title in a language: the default one translated, an admin's own as written. */
export const digestTitle = (title: string, language: EmailLanguage) => (isDefaultTitle(title) ? translate(language, DEFAULT_TITLE) : title);

export const DEFAULT_DIGEST_SETTINGS: DigestSettings = {
  enabled: true,
  title: DEFAULT_TITLE.id,
  intro: "",
  introById: null,
  sections: { hotPosts: true, hotComments: true, events: true, newMembers: true, stats: true },
};

const MAX_HOT_POSTS = 5;
const MAX_HOT_COMMENTS = 3;

export const dailyPeriod = (now: Date) => now.toISOString().slice(0, 10);

/** ISO 8601 week, e.g. `2026-W42`. */
export function weeklyPeriod(now: Date) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / DAY + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

async function readDigestSettings(db: Db, communityId: string): Promise<DigestSettings> {
  const [community] = await db.select({ settings: communities.settings }).from(communities).where(eq(communities.id, communityId));
  const saved = (community?.settings.digest ?? {}) as Partial<DigestSettings>;
  return { ...DEFAULT_DIGEST_SETTINGS, ...saved, sections: { ...DEFAULT_DIGEST_SETTINGS.sections, ...saved.sections } };
}

async function presentSettings(ctx: Ctx, settings: DigestSettings) {
  const by = settings.introById ? (await loadActorSummaries(ctx, [settings.introById])).get(settings.introById) : undefined;
  const { introById: _, ...rest } = settings;
  return { ...rest, title: digestTitle(rest.title, await viewerLanguage(ctx)), introBy: by ?? null, rules: DIGEST_RULES };
}

/** The weekly digest's switches, title and intro. Admins, or agents with `digest.read`. */
export async function getDigestSettings(ctx: Ctx) {
  assertAdmin(ctx, "digest.read");
  return presentSettings(ctx, await readDigestSettings(ctx.db, ctx.viewer.communityId));
}

/**
 * Admins turn sections on and off and edit the title and intro. A summarizer agent (key naming `digest.write`)
 * may write the intro only: what goes in the digest and how it is ranked stays with people and the score.
 */
export async function updateDigestSettings(
  ctx: Ctx,
  input: { enabled?: boolean; title?: string; intro?: string; sections?: Partial<DigestSections> },
) {
  assertAdmin(ctx, "digest.write");
  if (ctx.viewer.kind === "agent" && (input.enabled !== undefined || input.title !== undefined || input.sections !== undefined)) {
    throw new DomainError("FORBIDDEN", "Agents may write the digest intro; people decide what the digest contains", "AGENTS_MAY_WRITE_DIGEST_INTRO_PEOPLE");
  }
  const current = await readDigestSettings(ctx.db, ctx.viewer.communityId);
  const next: DigestSettings = {
    enabled: input.enabled ?? current.enabled,
    title: input.title?.trim() || current.title,
    intro: input.intro ?? current.intro,
    introById: input.intro !== undefined ? ctx.viewer.id : current.introById,
    sections: { ...current.sections, ...input.sections },
  };
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(communities)
      .set({ settings: sql`jsonb_set(${communities.settings}, '{digest}', ${JSON.stringify(next)}::jsonb)` })
      .where(eq(communities.id, ctx.viewer.communityId));
    await audit(ctx, tx, "digest.updateSettings", "community", ctx.viewer.communityId, { changed: Object.keys(input) });
  });
  return presentSettings(ctx, next);
}

// --- Building the weekly digest --------------------------------------------------------------------

type Member = { id: string; communityId: string; kind: "human" | "agent"; role: "admin" | "moderator" | "member"; status: string };

const excerpt = (text: string, n = 120) => (text.length > n ? `${text.slice(0, n)}…` : text);

/** The weekly digest of one member, with each hot post's score and why a digest would not be sent (if so). */
export async function buildWeeklyDigest(db: Db, member: Member, now = new Date()) {
  const since = new Date(now.getTime() - 7 * DAY);
  const settings = await readDigestSettings(db, member.communityId);
  const language = (await actorLanguages(db, [member.id])).get(member.id) ?? "en";
  const joined = await db
    .select({ id: spaces.id, name: spaces.name, type: spaces.type })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
    .where(and(eq(spaceMembers.actorId, member.id), isNull(spaces.deletedAt), eq(spaces.excludeFromFeed, false), inArray(spaces.type, ["posts", "events"])));
  const spaceById = new Map(joined.map((s) => [s.id, s]));
  const spaceIds = joined.map((s) => s.id);
  const included = and(isNull(posts.deletedAt), eq(posts.status, "published"), eq(posts.excludeFromFeed, false), inArray(posts.spaceId, spaceIds));
  const recent = spaceIds.length
    ? await db
        .select()
        .from(posts)
        .where(and(included, gte(posts.publishedAt, since), lte(posts.publishedAt, now)))
        .orderBy(desc(posts.publishedAt))
    : [];
  const ids = recent.map((p) => p.id);
  const ctx: Ctx = { db, viewer: { id: member.id, communityId: member.communityId, kind: member.kind, role: member.role } };
  const moderated = await moderatedSpaceIds(ctx, spaceIds);
  const seesComments = (p: { spaceId: string; commentsHidden: boolean }) => !p.commentsHidden || moderated.has(p.spaceId);
  const [commentCounts, likeCounts] = await Promise.all([
    ids.length
      ? db
          .select({ postId: comments.postId, n: sql<number>`count(*)::int` })
          .from(comments)
          .where(and(inArray(comments.postId, ids), isNull(comments.deletedAt), eq(comments.status, "published")))
          .groupBy(comments.postId)
      : [],
    ids.length
      ? db
          .select({ postId: reactions.subjectId, n: sql<number>`count(*)::int` })
          .from(reactions)
          .where(and(eq(reactions.subjectType, "post"), inArray(reactions.subjectId, ids)))
          .groupBy(reactions.subjectId)
      : [],
  ]);
  const commentsOf = new Map(commentCounts.map((c) => [c.postId, c.n]));
  const likesOf = new Map(likeCounts.map((c) => [c.postId, c.n]));
  const scored = recent
    .map((p) => {
      const c = seesComments(p) ? (commentsOf.get(p.id) ?? 0) : 0;
      const l = seesLikes(ctx, p, moderated) ? (likesOf.get(p.id) ?? 0) : null;
      const pinned = p.pinnedAt !== null;
      return {
        post: p,
        comments: c,
        likes: l,
        pinned,
        score: DIGEST_RULES.commentWeight * c + DIGEST_RULES.likeWeight * (l ?? 0) + (pinned ? DIGEST_RULES.pinnedBoost : 0),
      };
    })
    .sort((a, b) => b.score - a.score || b.post.publishedAt!.getTime() - a.post.publishedAt!.getTime());

  // Comments of the week on included posts, ranked by likes.
  const weekRows = spaceIds.length
    ? await db
        .select({ comment: comments, postTitle: posts.title, spaceId: posts.spaceId, commentsHidden: posts.commentsHidden })
        .from(comments)
        .innerJoin(posts, eq(posts.id, comments.postId))
        .where(and(included, isNull(comments.deletedAt), eq(comments.status, "published"), gte(comments.createdAt, since), lte(comments.createdAt, now)))
    : [];
  const weekComments = weekRows.filter(seesComments);
  const commentLikes = weekComments.length
    ? await db
        .select({ id: reactions.subjectId, n: sql<number>`count(*)::int` })
        .from(reactions)
        .where(and(eq(reactions.subjectType, "comment"), inArray(reactions.subjectId, weekComments.map((c) => c.comment.id))))
        .groupBy(reactions.subjectId)
    : [];
  const likesOfComment = new Map(commentLikes.map((c) => [c.id, c.n]));
  const hotComments = weekComments
    .map((c) => ({ ...c, likes: likesOfComment.get(c.comment.id) ?? 0 }))
    .filter((c) => c.likes > 0)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, MAX_HOT_COMMENTS);

  const newMembers = await db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, member.communityId), eq(actors.status, "active"), eq(actors.kind, "human"), eq(actors.showInDirectory, true), ne(actors.id, member.id), gte(actors.joinedAt, since)))
    .orderBy(desc(actors.joinedAt));

  const people = await loadActorSummaries(ctx, [
    ...scored.slice(0, MAX_HOT_POSTS).map((s) => s.post.authorId),
    ...hotComments.map((c) => c.comment.authorId),
    ...newMembers.slice(0, 5).map((m) => m.id),
  ]);
  const postItem = (s: (typeof scored)[number]) => ({
    id: s.post.id,
    title: s.post.title,
    excerpt: excerpt(previewText(s.post.bodyText)),
    spaceId: s.post.spaceId,
    spaceName: spaceById.get(s.post.spaceId)?.name ?? "",
    author: seesAuthor(ctx, s.post, moderated) ? (people.get(s.post.authorId) ?? null) : null,
    publishedAt: s.post.publishedAt!,
    comments: s.comments,
    likes: s.likes,
    pinned: s.pinned,
    score: s.score,
  });

  const { sections } = settings;
  const skipped =
    member.kind === "agent"
      ? "agent"
      : member.status === "pending"
        ? "onboarding"
        : member.status !== "active"
          ? "inactive"
          : !settings.enabled
            ? "disabled"
            : recent.length < DIGEST_RULES.minNewPosts
              ? "not_enough_posts"
              : null;
  return {
    period: weeklyPeriod(now),
    since,
    until: now,
    title: digestTitle(settings.title, language),
    intro: settings.intro,
    introBy: settings.introById ? ((await loadActorSummaries(ctx, [settings.introById])).get(settings.introById) ?? null) : null,
    rules: DIGEST_RULES,
    skipped,
    newPostCount: recent.length,
    hotPosts: sections.hotPosts ? scored.slice(0, MAX_HOT_POSTS).map(postItem) : null,
    hotComments: sections.hotComments
      ? hotComments.map((c) => ({
          id: c.comment.id,
          postId: c.comment.postId,
          postTitle: c.postTitle,
          excerpt: excerpt(previewText(c.comment.bodyText)),
          author: people.get(c.comment.authorId) ?? null,
          likes: c.likes,
          score: c.likes,
        }))
      : null,
    // Upcoming events (next 14 days) in the member's event spaces, in their time zone.
    events: sections.events ? await upcomingEventsForDigest(db, member.id, joined.filter((s) => s.type === "events").map((s) => s.id), now) : null,
    newMembers: sections.newMembers ? { count: newMembers.length, people: newMembers.slice(0, 5).flatMap((m) => people.get(m.id) ?? []) } : null,
    stats: sections.stats ? { newPosts: recent.length, newComments: weekComments.length, newMembers: newMembers.length } : null,
  };
}

export type WeeklyDigest = Awaited<ReturnType<typeof buildWeeklyDigest>>;

/**
 * The digest as it would go out this week, scores included: for the member themself, or (admins, and agents
 * with `digest.read`, e.g. a summarizer drafting the intro) for any member.
 */
export async function previewDigest(ctx: Ctx, input: { actorId?: string }) {
  const actorId = input.actorId ?? ctx.viewer.id;
  if (actorId === ctx.viewer.id) assertScope(ctx, "notifications.read");
  else assertAdmin(ctx, "digest.read");
  const [member] = await ctx.db.select().from(actors).where(and(eq(actors.id, actorId), eq(actors.communityId, ctx.viewer.communityId)));
  if (!member) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return buildWeeklyDigest(ctx.db, member);
}

function digestEmail(d: WeeklyDigest, webUrl?: string, language: EmailLanguage = "en") {
  const t = (descriptor: Parameters<typeof translate>[1], values?: Record<string, unknown>) => translate(language, descriptor, values);
  const lines = [d.title];
  if (d.intro) lines.push("", d.intro);
  if (d.hotPosts?.length) {
    lines.push("", t(/* i18n */ { id: "Popular this week (score = {commentWeight}×comments + likes, pinned +{pinnedBoost})", comment: "Weekly digest section heading explaining how posts are ranked" }, { commentWeight: d.rules.commentWeight, pinnedBoost: d.rules.pinnedBoost }));
    d.hotPosts.forEach((p, i) => {
      const link = absoluteWebLink(webUrl, `/posts/${p.id}`);
      const values = { rank: i + 1, title: p.title ?? p.excerpt, space: p.spaceName, comments: p.comments, score: p.score };
      lines.push(
        p.likes === null
          ? t(/* i18n */ { id: "{rank}. {title} — {space} · {comments, plural, one {# comment} other {# comments}} · score {score}", comment: "A popular post in the weekly digest, when its likes are hidden" }, values)
          : t(/* i18n */ { id: "{rank}. {title} — {space} · {comments, plural, one {# comment} other {# comments}} · {likes, plural, one {# like} other {# likes}} · score {score}", comment: "A popular post in the weekly digest" }, { ...values, likes: p.likes }),
      );
      if (link) lines.push(`   ${link}`);
    });
  }
  if (d.hotComments?.length) {
    lines.push("", t(/* i18n */ { id: "Popular comments", comment: "Weekly digest section heading" }));
    for (const c of d.hotComments) {
      const link = absoluteWebLink(webUrl, `/posts/${c.postId}`);
      const name = c.author?.displayName ?? t(/* i18n */ { id: "Member", comment: "Stands in for a member whose name is unknown" });
      lines.push(`${t(/* i18n */ { id: "- {name}: {excerpt} ({likes, plural, one {# like} other {# likes}})", comment: "A popular comment in the weekly digest" }, { name, excerpt: c.excerpt, likes: c.likes })}${link ? ` ${link}` : ""}`);
    }
  }
  if (d.events?.length) {
    lines.push("", t(/* i18n */ { id: "Upcoming events", comment: "Weekly digest section heading" }));
    for (const e of d.events) {
      const link = absoluteWebLink(webUrl, `/events/${e.id}`);
      const line = e.rsvp === "going" ? t(/* i18n */ { id: "- {when} {event} (registered)", comment: "An upcoming event the member registered for, in the weekly digest" }, { when: e.when, event: e.title }) : `- ${e.when} ${e.title}`;
      lines.push(`${line}${link ? ` ${link}` : ""}`);
    }
  }
  if (d.newMembers?.count) {
    const names = d.newMembers.people.map((p) => p.displayName).join(t(/* i18n */ { id: ", ", comment: "Separator between names in a list" }));
    lines.push(
      "",
      d.newMembers.count > d.newMembers.people.length
        ? t(/* i18n */ { id: "New members: {names} and others ({count} total)" }, { names, count: d.newMembers.count })
        : t(/* i18n */ { id: "New members: {names}" }, { names }),
    );
  }
  if (d.stats) {
    lines.push(
      "",
      t(
        /* i18n */ {
          id: "This week: {posts, plural, one {# new post} other {# new posts}}, {comments, plural, one {# comment} other {# comments}}, {members, plural, one {# new member} other {# new members}}",
          comment: "Weekly digest statistics",
        },
        { posts: d.stats.newPosts, comments: d.stats.newComments, members: d.stats.newMembers },
      ),
    );
  }
  return lines.join("\n");
}

// --- Sending -------------------------------------------------------------------------------------

type RunOptions = { now?: Date; communityId?: string };

/** Members not yet handled for a period: humans who are active or still onboarding (recorded as skipped). */
function membersToHandle(db: Db, kind: "daily" | "weekly", period: string, communityId?: string) {
  return db
    .select()
    .from(actors)
    .where(
      and(
        eq(actors.kind, "human"),
        inArray(actors.status, ["active", "pending"]),
        communityId ? eq(actors.communityId, communityId) : undefined,
        notExists(
          db
            .select({ one: sql`1` })
            .from(digestDeliveries)
            .where(and(eq(digestDeliveries.actorId, actors.id), eq(digestDeliveries.kind, kind), eq(digestDeliveries.period, period))),
        ),
      ),
    );
}

/** Records the outcome once; false when another worker already handled this member and period. */
async function record(db: Db, actorId: string, kind: "daily" | "weekly", period: string, outcome: { reason: string | null; data?: Record<string, unknown> }) {
  const rows = await db
    .insert(digestDeliveries)
    .values({ actorId, kind, period, status: outcome.reason ? "skipped" : "sent", reason: outcome.reason, data: outcome.data ?? {} })
    .onConflictDoNothing()
    .returning();
  return rows.length > 0;
}

/** Sends (or skips, with a reason) one email of a period to each member, then forgets the claim if sending fails. */
async function sendOnce(db: Db, kind: "daily" | "weekly", period: string, actorId: string, outcome: { reason: string | null; data?: Record<string, unknown> }, send: () => Promise<void>) {
  if (!(await record(db, actorId, kind, period, outcome))) return "taken" as const;
  if (outcome.reason) return "skipped" as const;
  try {
    await send();
    return "sent" as const;
  } catch (error) {
    await db.delete(digestDeliveries).where(and(eq(digestDeliveries.actorId, actorId), eq(digestDeliveries.kind, kind), eq(digestDeliveries.period, period)));
    console.error(`${kind} digest for ${actorId}`, error);
    return "failed" as const;
  }
}

/** Why a member gets no digest email, before looking at content. */
function optedOut(settings: { allOff: boolean; emailUnsubscribed: boolean }, wants: boolean, address: string | undefined) {
  if (!wants) return "opted_out";
  if (settings.allOff) return "all_off";
  if (settings.emailUnsubscribed) return "unsubscribed";
  if (!address) return "no_email";
  return null;
}

/** The weekly digest for each member, once per ISO week. */
export async function sendWeeklyDigests(db: Db, deps: DeliveryDeps, opts: RunOptions = {}) {
  const now = opts.now ?? new Date();
  const period = weeklyPeriod(now);
  const members = await membersToHandle(db, "weekly", period, opts.communityId);
  const [settings, addresses] = await Promise.all([settingsOf(db, members.map((m) => m.id)), emailAddresses(db, members.map((m) => m.id))]);
  const languages = await actorLanguages(db, members.map((m) => m.id));
  const counts = { sent: 0, skipped: 0 };
  for (const m of members) {
    const language = languages.get(m.id) ?? "en";
    const s = settings(m.id);
    let reason: string | null = m.status === "pending" ? "onboarding" : optedOut(s, s.weeklyDigest, addresses.get(m.id));
    const digest = reason ? null : await buildWeeklyDigest(db, m, now);
    reason ??= digest!.skipped;
    const data = digest && !reason ? { newPostCount: digest.newPostCount, hotPosts: digest.hotPosts?.map((p) => ({ id: p.id, score: p.score })) ?? [] } : {};
    const result = await sendOnce(db, "weekly", period, m.id, { reason, data }, async () => {
      await deps.sendEmail?.({
        to: addresses.get(m.id)!,
        language,
        subject: digest!.title,
        text: `${digestEmail(digest!, deps.webUrl, language)}\n\n${emailFooter(deps, m.id, "weekly", language)}`,
        communityId: m.communityId,
        unsubscribeUrl: oneClickUnsubscribeUrl(deps, m.id, "weekly"),
      });
    });
    if (result === "sent") counts.sent++;
    if (result === "skipped") counts.skipped++;
  }
  return counts;
}

const DAILY_TYPES = { likes: (t: string) => t.endsWith(".reacted"), comments: (t: string) => t === "post.commented" || t === "comment.replied" };

/** A summary of the last day's unread likes, comments and mentions, once per day; nothing when all is read. */
export async function sendDailySummaries(db: Db, deps: DeliveryDeps, opts: RunOptions = {}) {
  const now = opts.now ?? new Date();
  const period = dailyPeriod(now);
  const members = await membersToHandle(db, "daily", period, opts.communityId);
  const [settings, addresses] = await Promise.all([settingsOf(db, members.map((m) => m.id)), emailAddresses(db, members.map((m) => m.id))]);
  const languages = await actorLanguages(db, members.map((m) => m.id));
  const counts = { sent: 0, skipped: 0 };
  for (const m of members) {
    const language = languages.get(m.id) ?? "en";
    const s = settings(m.id);
    let reason: string | null = m.status === "pending" ? "onboarding" : optedOut(s, s.dailySummary, addresses.get(m.id));
    let text = "";
    let subject = "";
    let data: Record<string, unknown> = {};
    if (!reason) {
      const rows = await db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.recipientId, m.id),
            eq(notifications.inApp, true),
            isNull(notifications.readAt),
            inArray(notifications.category, ["activity", ...NOTIFICATION_TABS.mentions]),
            gte(notifications.createdAt, new Date(now.getTime() - DAY)),
            lte(notifications.createdAt, now),
          ),
        )
        .orderBy(desc(notifications.id));
      const ctx: Ctx = { db, viewer: { id: m.id, communityId: m.communityId, kind: m.kind, role: m.role } };
      const unread = await visibleNotifications(ctx, rows);
      const likes = unread.filter((n) => DAILY_TYPES.likes(n.type)).length;
      const commentCount = unread.filter((n) => DAILY_TYPES.comments(n.type)).length;
      const mentions = unread.filter((n) => n.category === "mentions").length;
      data = { likes, comments: commentCount, mentions };
      if (likes + commentCount + mentions === 0) reason = "nothing_unread";
      else {
        const people = await loadActorSummaries(ctx, unread.slice(0, 5).map((n) => n.actorId));
        subject = translate(
          language,
          /* i18n */ {
            id: "You have {total} unread: {likes, plural, one {# like} other {# likes}}, {comments, plural, one {# comment} other {# comments}}, {mentions, plural, one {# mention} other {# mentions}}",
            comment: "Daily summary email subject",
          },
          { total: likes + commentCount + mentions, likes, comments: commentCount, mentions },
        );
        const notificationsUrl = absoluteWebLink(deps.webUrl, "/notifications");
        text = [
          subject,
          "",
          ...unread.slice(0, 5).map((n) => `- ${notificationHeadline(language, (n.actorId && people.get(n.actorId)?.displayName) || someone(language), n.type, n.data)}`),
          ...(notificationsUrl ? ["", translate(language, /* i18n */ { id: "View all: {link}" }, { link: notificationsUrl })] : []),
          "",
          emailFooter(deps, m.id, "daily", language),
        ].join("\n");
      }
    }
    const result = await sendOnce(db, "daily", period, m.id, { reason, data }, async () => {
      await deps.sendEmail?.({ to: addresses.get(m.id)!, language, subject, text, communityId: m.communityId, unsubscribeUrl: oneClickUnsubscribeUrl(deps, m.id, "daily") });
    });
    if (result === "sent") counts.sent++;
    if (result === "skipped") counts.skipped++;
  }
  return counts;
}

/** Run by the worker: daily summaries from DIGEST_HOUR_UTC, weekly digests from Monday DIGEST_HOUR_UTC. */
export async function runScheduledDigests(db: Db, deps: DeliveryDeps, now = new Date()) {
  const beforeHour = now.getUTCHours() < DIGEST_HOUR_UTC;
  const daily = beforeHour ? null : await sendDailySummaries(db, deps, { now });
  const weekly = beforeHour && now.getUTCDay() === 1 ? null : await sendWeeklyDigests(db, deps, { now });
  return { daily, weekly };
}
