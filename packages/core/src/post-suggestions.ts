import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { schema } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { audit } from "./audit";
import { loadActorSummaries } from "./actors";
import { assertModerator, assertScope, isStaff, loadSpaceAccess, moderatesSpace } from "./permissions";
import { getPostRow } from "./posts";
import { checkPostTopics, setPostTopics } from "./topics";

const { postSuggestions, posts, spaceMembers, topics } = schema;
type Row = typeof postSuggestions.$inferSelect;
type Status = Row["status"];

/**
 * AI topic tagging and title rewriting land here as suggestions, never as edits: an agent (or a
 * moderator) proposes, and a person who moderates the space accepts (which applies it) or dismisses it.
 */
export async function suggestPostChange(
  ctx: Ctx,
  input: { postId: string; kind: "topics" | "title"; topicIds?: string[]; title?: string; reason?: string },
) {
  const post = await getPostRow(ctx, input.postId);
  assertScope(ctx, "posts.suggest", post.spaceId);
  const isAgent = ctx.viewer.kind === "agent" && !!ctx.viewer.scopes;
  if (!isAgent && !(await moderatesSpace(ctx, post.spaceId))) throw new DomainError("FORBIDDEN", "Only moderators and authorized agents can suggest changes", "MODERATORS_AUTHORIZED_AGENTS_SUGGEST_CHANGES");
  const { space } = await loadSpaceAccess(ctx, post.spaceId);
  let value: Row["value"];
  if (input.kind === "title") {
    const title = input.title?.trim();
    if (!title) throw new DomainError("BAD_REQUEST", "Suggest a title", "SUGGEST_A_TITLE");
    if (!space.allowTitles) throw new DomainError("BAD_REQUEST", "Posts in this space have no title", "POSTS_SPACE_HAVE_NO_TITLE");
    value = { title };
  } else {
    if (!input.topicIds?.length) throw new DomainError("BAD_REQUEST", "Suggest at least one topic", "SUGGEST_LEAST_TOPIC");
    value = { topicIds: await checkPostTopics(ctx, space, input.topicIds, { moderator: true, publishing: false }) };
  }
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(postSuggestions)
      .values({ postId: post.id, kind: input.kind, value, reason: input.reason ?? null, suggestedById: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId })
      .returning();
    await audit(ctx, tx, "posts.suggest", "post_suggestion", created!.id, { postId: post.id, spaceId: post.spaceId, kind: input.kind });
    return created!;
  });
  return (await present(ctx, [row]))[0]!;
}

async function present(ctx: Ctx, rows: Row[]) {
  const topicIds = rows.flatMap((r) => r.value.topicIds ?? []);
  const [people, topicRows, postRows] = await Promise.all([
    loadActorSummaries(ctx, rows.flatMap((r) => [r.suggestedById, r.viaAgentId, r.reviewedById])),
    topicIds.length ? ctx.db.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, topicIds)) : [],
    rows.length
      ? ctx.db.select({ id: posts.id, spaceId: posts.spaceId, title: posts.title, bodyText: posts.bodyText }).from(posts).where(inArray(posts.id, rows.map((r) => r.postId)))
      : [],
  ]);
  const topicName = new Map(topicRows.map((t) => [t.id, t.name]));
  const postMap = new Map(postRows.map((p) => [p.id, p]));
  return rows.map((r) => {
    const p = postMap.get(r.postId)!;
    return {
      id: r.id,
      post: { id: p.id, spaceId: p.spaceId, title: p.title, excerpt: p.bodyText.slice(0, 140) },
      kind: r.kind,
      title: r.value.title ?? null,
      // Topics deleted since the suggestion was made are left out.
      topics: (r.value.topicIds ?? []).filter((id) => topicName.has(id)).map((id) => ({ id, name: topicName.get(id)! })),
      reason: r.reason,
      status: r.status,
      suggestedBy: people.get(r.suggestedById)!,
      viaAgent: r.viaAgentId ? (people.get(r.viaAgentId) ?? null) : null,
      reviewedBy: r.reviewedById ? (people.get(r.reviewedById) ?? null) : null,
      reviewedAt: r.reviewedAt,
      createdAt: r.createdAt,
    };
  });
}

/** Suggestions in spaces the viewer moderates (all of them for community staff), plus the viewer's own. */
export async function listPostSuggestions(ctx: Ctx, input: { status: Status; postId?: string; cursor?: string; limit: number }) {
  assertScope(ctx, "posts.read");
  if (input.postId) await getPostRow(ctx, input.postId);
  const staff = isStaff(ctx) && ctx.viewer.kind === "human";
  const moderated = ctx.db
    .select({ id: spaceMembers.spaceId })
    .from(spaceMembers)
    .where(and(eq(spaceMembers.actorId, ctx.viewer.id), inArray(spaceMembers.role, ["admin", "moderator"])));
  const rows = await ctx.db
    .select({ s: postSuggestions })
    .from(postSuggestions)
    .innerJoin(posts, eq(posts.id, postSuggestions.postId))
    .innerJoin(schema.spaces, eq(schema.spaces.id, posts.spaceId))
    .where(
      and(
        eq(schema.spaces.communityId, ctx.viewer.communityId),
        eq(postSuggestions.status, input.status),
        input.postId ? eq(postSuggestions.postId, input.postId) : undefined,
        input.cursor ? lt(postSuggestions.id, input.cursor) : undefined,
        staff
          ? undefined
          : or(eq(postSuggestions.suggestedById, ctx.viewer.id), ctx.viewer.kind === "human" ? inArray(posts.spaceId, moderated) : undefined),
      ),
    )
    .orderBy(desc(postSuggestions.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit).map((r) => r.s);
  return { items: await present(ctx, page), nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
}

/** Accepting applies the suggested title or topics to the post; dismissing leaves it as it is. People only. */
export async function reviewPostSuggestion(ctx: Ctx, input: { suggestionId: string; decision: "accept" | "dismiss" }) {
  const [suggestion] = await ctx.db.select().from(postSuggestions).where(eq(postSuggestions.id, input.suggestionId));
  if (!suggestion) throw new DomainError("NOT_FOUND", "Suggestion not found", "SUGGESTION_NOT_FOUND");
  const post = await getPostRow(ctx, suggestion.postId);
  await assertModerator(ctx, post.spaceId, "posts.moderate");
  if (suggestion.status !== "pending") throw new DomainError("CONFLICT", "This suggestion was already reviewed", "SUGGESTION_WAS_ALREADY_REVIEWED");
  const { space } = await loadSpaceAccess(ctx, post.spaceId);
  const topicIds =
    input.decision === "accept" && suggestion.kind === "topics"
      ? await checkPostTopics(
          ctx,
          space,
          // Topics deleted in the meantime are dropped.
          (await ctx.db.select({ id: topics.id }).from(topics).where(and(eq(topics.spaceId, space.id), inArray(topics.id, suggestion.value.topicIds ?? [])))).map((t) => t.id),
          { moderator: true, publishing: post.status !== "draft" },
        )
      : null;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(postSuggestions)
      .set({ status: input.decision === "accept" ? "accepted" : "dismissed", reviewedById: ctx.viewer.id, reviewedAt: new Date() })
      .where(and(eq(postSuggestions.id, suggestion.id), eq(postSuggestions.status, "pending")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This suggestion was already reviewed", "SUGGESTION_WAS_ALREADY_REVIEWED");
    if (input.decision === "accept") {
      if (suggestion.kind === "title") await tx.update(posts).set({ title: suggestion.value.title, updatedAt: new Date() }).where(eq(posts.id, post.id));
      if (topicIds) await setPostTopics(tx, post.id, topicIds);
    }
    await audit(ctx, tx, "posts.reviewSuggestion", "post_suggestion", suggestion.id, {
      postId: post.id,
      spaceId: post.spaceId,
      kind: suggestion.kind,
      decision: input.decision,
      suggestedBy: suggestion.suggestedById,
    });
  });
  const [row] = await ctx.db.select().from(postSuggestions).where(eq(postSuggestions.id, suggestion.id));
  return (await present(ctx, [row!]))[0]!;
}
