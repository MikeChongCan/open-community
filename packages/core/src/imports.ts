import { and, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit, type Tx } from "./audit";
import { checkLocation, checkTimes, defaultReminder, type LocationInput } from "./community-events";
import { communityLanguage } from "./email-language";
import { freeHandle } from "./members";
import { assertTags } from "./member-tags";
import { findSpace } from "./permissions";
import { insertPoll, type PollInput } from "./polls";
import { ensureSpaceMember, hydratePosts, loadCommunityActor } from "./posts";
import { hydrateComments } from "./comments";
import { slugify, toPlainText, validateRichText } from "./richtext";
import { checkPostTopics, setPostTopics } from "./topics";

const { actors, comments, eventHosts, eventReminders, eventRsvps, events, memberTagAssignments, polls, posts, spaceMembers, spaces } = schema;
type RichText = (typeof posts.$inferSelect)["body"];

/**
 * The import write interface, for migrating a community from another platform (any importer module
 * calls it, or an admin's script through the API). It writes content as it was: the original author,
 * timestamps and slug. Nobody is notified and no agent is woken: the only domain events are
 * `post.imported` and `comment.imported`, which the usual `posts.create` / `comments.create`
 * subscribers do not receive. Space rules for members (announcement spaces, admin-only and required
 * topics) do not apply; the import keeps what the content had.
 *
 * Only API keys that name `import.write` (or `import.*`) explicitly may import; a catch-all `*` key
 * is not enough, and a person's key must belong to an admin.
 */
export function assertImporter(ctx: Ctx) {
  const actions = ctx.viewer.scopes?.actions;
  if (!actions?.some((a) => a === "import.write" || a === "import.*")) {
    throw new DomainError("FORBIDDEN", 'Importing needs an API key with the "import.write" scope', "IMPORT_NEEDS_SCOPE");
  }
  if (ctx.viewer.kind === "human" && ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can import", "ADMINS_IMPORT");
}

/** UUIDv7 ids from the original time keep imported rows in time order with everything else. */
const idAt = (at: Date) => Bun.randomUUIDv7("hex", at);

type ImportPostInput = {
    spaceId: string;
    authorId: string;
    title?: string | null;
    body: RichText;
    slug?: string;
    coverUrl?: string | null;
    topicIds?: string[];
    createdAt?: Date;
    publishedAt?: Date;
    pinned?: boolean;
    commentsClosed?: boolean;
    /** The post's poll as it was; a deadline may have passed (no votes: other platforms do not export who voted). */
    poll?: PollInput;
};

export async function importPost(ctx: Ctx, input: ImportPostInput) {
  assertImporter(ctx);
  const space = await findSpace(ctx, input.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (space.type !== "posts" && space.type !== "events") throw new DomainError("BAD_REQUEST", "This space does not accept posts", "SPACE_DOES_NOT_ACCEPT_POSTS");
  const row = await insertImportedPost(ctx, space, input);
  const [post] = await hydratePosts(ctx, [row]);
  return post!;
}

async function insertImportedPost(
  ctx: Ctx,
  space: { id: string; topicRequired: boolean },
  input: ImportPostInput,
  within?: (tx: Tx, post: typeof posts.$inferSelect) => Promise<void>,
) {
  const author = await loadCommunityActor(ctx, input.authorId);
  input = { ...input, body: validateRichText(input.body) };
  const bodyText = toPlainText(input.body);
  const publishedAt = input.publishedAt ?? input.createdAt ?? new Date();
  const createdAt = input.createdAt ?? publishedAt;
  const id = idAt(createdAt);
  const slug = input.slug !== undefined ? slugify(input.slug) : `${slugify(input.title ?? bodyText.slice(0, 60))}-${id.slice(-6)}`;
  const [taken] = await ctx.db.select({ id: posts.id }).from(posts).where(and(eq(posts.spaceId, space.id), eq(posts.slug, slug)));
  if (taken) throw new DomainError("CONFLICT", `Slug "${slug}" is already used in this space`, "SLUG_TAKEN", { slug });
  const topicIds = await checkPostTopics(ctx, space, input.topicIds ?? [], { moderator: true, publishing: true, importing: true });
  return ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(posts)
      .values({
        id,
        spaceId: space.id,
        authorId: author.id,
        slug,
        title: input.title ?? null,
        body: input.body,
        bodyText,
        coverUrl: input.coverUrl ?? null,
        status: "published",
        publishedAt,
        lastActivityAt: publishedAt,
        pinnedAt: input.pinned ? publishedAt : null,
        commentsClosed: input.commentsClosed ?? false,
        createdAt,
        updatedAt: createdAt,
      })
      .returning();
    await setPostTopics(tx, id, topicIds);
    if (input.poll) await insertPoll(tx, id, input.poll, { imported: true });
    await ensureSpaceMember(tx, space.id, author.id, "import");
    await audit(ctx, tx, "post.imported", "post", id, { spaceId: space.id, authorId: author.id, publishedAt, slug });
    await within?.(tx, created!);
    return created!;
  });
}

export async function importComment(ctx: Ctx, input: { postId: string; parentId?: string; authorId: string; body: RichText; createdAt?: Date }) {
  assertImporter(ctx);
  const [found] = await ctx.db
    .select({ post: posts })
    .from(posts)
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(posts.id, input.postId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!found) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  const post = found.post;
  const author = await loadCommunityActor(ctx, input.authorId);
  let parentId: string | null = null;
  if (input.parentId) {
    const [parent] = await ctx.db.select().from(comments).where(and(eq(comments.id, input.parentId), eq(comments.postId, post.id)));
    if (!parent) throw new DomainError("NOT_FOUND", "Parent comment not found", "PARENT_COMMENT_NOT_FOUND");
    // Two levels only, like comments written here.
    parentId = parent.parentId ?? parent.id;
  }
  input = { ...input, body: validateRichText(input.body) };
  const bodyText = toPlainText(input.body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Comment is empty", "COMMENT_EMPTY");
  const createdAt = input.createdAt ?? new Date();
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(comments)
      .values({ id: idAt(createdAt), postId: post.id, parentId, authorId: author.id, body: input.body, bodyText, createdAt, updatedAt: createdAt })
      .returning();
    await tx
      .update(posts)
      // Keeps the post's edit time: a comment is not an edit.
      .set({ lastActivityAt: sql`greatest(${posts.lastActivityAt}, ${createdAt.toISOString()}::timestamptz)`, updatedAt: sql`${posts.updatedAt}` })
      .where(eq(posts.id, post.id));
    await ensureSpaceMember(tx, post.spaceId, author.id, "import");
    await audit(ctx, tx, "comment.imported", "comment", created!.id, { postId: post.id, spaceId: post.spaceId, authorId: author.id, createdAt });
    return created!;
  });
  const [comment] = await hydrateComments(ctx, [row]);
  return comment!;
}

/**
 * Replaces the body of a post in this community, for an importer re-running its converter over content it already
 * imported (and adds a poll the post did not get then). Nothing else changes: not the edit time, not the author's
 * activity; nobody is notified.
 */
export async function importPostBody(ctx: Ctx, input: { postId: string; body: RichText; poll?: PollInput; coverUrl?: string | null }) {
  assertImporter(ctx);
  const body = validateRichText(input.body);
  const [post] = await ctx.db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(posts.id, input.postId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!post) throw new DomainError("NOT_FOUND", "Post not found", "POST_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(posts)
      .set({ body, bodyText: toPlainText(body), ...(input.coverUrl !== undefined ? { coverUrl: input.coverUrl } : {}), updatedAt: sql`${posts.updatedAt}` })
      .where(eq(posts.id, post.id));
    if (input.poll && !(await tx.select({ id: polls.postId }).from(polls).where(eq(polls.postId, post.id))).length) {
      await insertPoll(tx, post.id, input.poll, { imported: true });
    }
    await audit(ctx, tx, "post.importedBody", "post", post.id, {});
  });
  return { id: post.id };
}

/**
 * Replaces the avatar of an imported member nobody has claimed yet (a copy of their old one); a member who signed
 * in keeps their own, unless it is the same copy at an absolute address (`https://<old host>/files/<key>` becoming
 * `/files/<key>`). Returns whether it changed.
 */
export async function importMemberAvatar(ctx: Ctx, input: { actorId: string; avatarUrl: string | null }) {
  assertImporter(ctx);
  const sameCopy = input.avatarUrl?.startsWith("/files/")
    ? sql`(${actors.avatarUrl} <> ${input.avatarUrl} and right(${actors.avatarUrl}, ${input.avatarUrl.length}) = ${input.avatarUrl} and ${actors.avatarUrl} ~ '^https?://[^/]+/files/')`
    : sql`false`;
  const updated = await ctx.db
    .update(actors)
    .set({ avatarUrl: input.avatarUrl, updatedAt: sql`${actors.updatedAt}` })
    .where(and(eq(actors.id, input.actorId), eq(actors.communityId, ctx.viewer.communityId), sql`(${actors.userId} is null or ${sameCopy})`))
    .returning({ id: actors.id });
  return { changed: updated.length > 0 };
}

/** Replaces the body of a comment in this community, as `importPostBody` does for posts. */
export async function importCommentBody(ctx: Ctx, input: { commentId: string; body: RichText }) {
  assertImporter(ctx);
  const body = validateRichText(input.body);
  const bodyText = toPlainText(body);
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Comment is empty", "COMMENT_EMPTY");
  const [comment] = await ctx.db
    .select({ id: comments.id })
    .from(comments)
    .innerJoin(posts, eq(posts.id, comments.postId))
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(comments.id, input.commentId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!comment) throw new DomainError("NOT_FOUND", "Comment not found", "COMMENT_NOT_FOUND");
  await ctx.db.transaction(async (tx) => {
    await tx.update(comments).set({ body, bodyText, updatedAt: sql`${comments.updatedAt}` }).where(eq(comments.id, comment.id));
    await audit(ctx, tx, "comment.importedBody", "comment", comment.id, {});
  });
  return { id: comment.id };
}

/**
 * Imports a person as an unclaimed member: profile, role and join date as they were, no login yet. Signing in
 * with the same email claims the profile and everything they wrote. Nobody is welcomed or notified and no agent
 * is woken (unlike invites, `member.joined` is not emitted); spaces come from the import, not from the open ones.
 * They appear in the directory (marked unclaimed) only when the source platform's directory setting said so. An email that already belongs to a member returns that member unchanged (`created: false`).
 */
export async function importMember(
  ctx: Ctx,
  input: {
    name: string;
    /** Where the person comes from (stored as `imported_from`), e.g. the importer's name. */
    source: string;
    email?: string | null;
    handle?: string;
    avatarUrl?: string | null;
    headline?: string | null;
    bio?: string | null;
    role?: "admin" | "moderator" | "member";
    status?: "active" | "deactivated" | "banned";
    joinedAt?: Date;
    tagIds?: string[];
    /** The source platform's directory visibility; null or absent = unknown, treated as hidden. */
    showInDirectory?: boolean | null;
    allowDms?: boolean | null;
  },
) {
  assertImporter(ctx);
  const email = input.email?.trim().toLowerCase() || null;
  const tagIds = [...new Set(input.tagIds ?? [])];
  await assertTags(ctx, tagIds);
  if (email) {
    const [existing] = await ctx.db
      .select({ id: actors.id, handle: actors.handle })
      .from(actors)
      .where(and(eq(actors.communityId, ctx.viewer.communityId), eq(actors.email, email)));
    if (existing) return { id: existing.id, handle: existing.handle, created: false };
  }
  const name = input.name.trim() || email?.split("@")[0] || "member";
  const joinedAt = input.joinedAt ?? new Date();
  return ctx.db.transaction(async (tx) => {
    const [actor] = await tx
      .insert(actors)
      .values({
        id: idAt(joinedAt),
        communityId: ctx.viewer.communityId,
        kind: "human",
        email,
        handle: await freeHandle(tx, ctx.viewer.communityId, input.handle ?? email?.split("@")[0] ?? name),
        displayName: name.slice(0, 100),
        avatarUrl: input.avatarUrl ?? null,
        headline: input.headline?.trim() || null,
        bio: input.bio?.trim() || null,
        role: input.role ?? "member",
        status: input.status ?? "active",
        importedFrom: input.source,
        showInDirectory: input.showInDirectory === true,
        directoryVisibilityUnknown: input.showInDirectory === null || input.showInDirectory === undefined,
        ...(input.allowDms === null || input.allowDms === undefined ? {} : { allowDms: input.allowDms }),
        joinedAt,
        createdAt: joinedAt,
        updatedAt: joinedAt,
      })
      .returning({ id: actors.id, handle: actors.handle });
    if (tagIds.length) {
      await tx
        .insert(memberTagAssignments)
        .values(tagIds.map((tagId) => ({ tagId, actorId: actor!.id, assignedById: ctx.viewer.id })))
        .onConflictDoNothing();
    }
    await audit(ctx, tx, "member.imported", "actor", actor!.id, { role: input.role ?? "member", joinedAt, tagIds, showInDirectory: input.showInDirectory ?? null });
    return { id: actor!.id, handle: actor!.handle, created: true };
  });
}

/** Adds imported members to a space with their role and join date, without telling them. Existing memberships keep their role. */
export async function importSpaceMembers(ctx: Ctx, input: { spaceId: string; members: { actorId: string; role?: "admin" | "moderator" | "member"; joinedAt?: Date }[] }) {
  assertImporter(ctx);
  const space = await findSpace(ctx, input.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  const ids = [...new Set(input.members.map((m) => m.actorId))];
  if (ids.length === 0) return { added: 0 };
  const found = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.id, ids)));
  if (found.length !== ids.length) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const byId = new Map(input.members.map((m) => [m.actorId, m]));
  return ctx.db.transaction(async (tx) => {
    const added = await tx
      .insert(spaceMembers)
      .values(ids.map((actorId) => ({ spaceId: space.id, actorId, role: byId.get(actorId)!.role ?? "member", source: "import" as const, joinedAt: byId.get(actorId)!.joinedAt })))
      .onConflictDoNothing()
      .returning({ actorId: spaceMembers.actorId });
    if (added.length) await audit(ctx, tx, "spaceMembers.imported", "space", space.id, { count: added.length });
    return { added: added.length };
  });
}

/**
 * Imports an event: its post (author, times and slug as for `importPost`) plus the event row and hosts. Past events
 * get no reminders; upcoming ones get the default reminder, as if created here. Nobody is invited or notified.
 */
export async function importEvent(
  ctx: Ctx,
  input: ImportPostInput & { title: string; startsAt: Date; endsAt: Date; timezone: string; location: LocationInput; capacity?: number | null; hostIds?: string[] },
) {
  assertImporter(ctx);
  const space = await findSpace(ctx, input.spaceId);
  if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
  if (space.type !== "events") throw new DomainError("BAD_REQUEST", "Events are created in event spaces", "EVENTS_CREATED_EVENT_SPACES");
  checkTimes(input.startsAt, input.endsAt, input.timezone);
  const location = checkLocation(input.location);
  const hostIds = [...new Set(input.hostIds?.length ? input.hostIds : [input.authorId])];
  for (const id of hostIds) await loadCommunityActor(ctx, id);
  const reminder = defaultReminder(await communityLanguage(ctx.db, ctx.viewer.communityId));
  const row = await insertImportedPost(ctx, space, input, async (tx, post) => {
    await tx.insert(events).values({
      postId: post.id,
      spaceId: space.id,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      timezone: input.timezone,
      ...location,
      capacity: input.capacity ?? null,
      createdAt: post.createdAt,
      updatedAt: post.createdAt,
    });
    await tx.insert(eventHosts).values(hostIds.map((actorId) => ({ eventId: post.id, actorId })));
    if (input.startsAt > new Date()) {
      await tx.insert(eventReminders).values({ ...reminder, senderId: hostIds[0]!, isDefault: true, eventId: post.id, createdById: ctx.viewer.id });
    }
  });
  return { id: row.id, slug: row.slug, startsAt: input.startsAt, endsAt: input.endsAt };
}

/** Imports RSVPs as they were (status and time); nobody is notified and capacity is not re-checked. */
export async function importRsvps(ctx: Ctx, input: { eventId: string; rsvps: { actorId: string; status: "going" | "not_going" | "waitlist"; respondedAt?: Date }[] }) {
  assertImporter(ctx);
  const [found] = await ctx.db
    .select({ id: events.postId })
    .from(events)
    .innerJoin(spaces, eq(spaces.id, events.spaceId))
    .where(and(eq(events.postId, input.eventId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!found) throw new DomainError("NOT_FOUND", "Event not found", "EVENT_NOT_FOUND");
  const ids = [...new Set(input.rsvps.map((r) => r.actorId))];
  if (ids.length === 0) return { imported: 0 };
  const people = await ctx.db
    .select({ id: actors.id })
    .from(actors)
    .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.id, ids)));
  if (people.length !== ids.length) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  const rows = await ctx.db
    .insert(eventRsvps)
    .values(input.rsvps.map((r) => ({ eventId: found.id, actorId: r.actorId, status: r.status, respondedAt: r.respondedAt ?? new Date() })))
    .onConflictDoNothing()
    .returning({ actorId: eventRsvps.actorId });
  return { imported: rows.length };
}
