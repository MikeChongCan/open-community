import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { schema } from "@terminus/db";

type JoinAnswer = schema.JoinAnswer;
import { DomainError, type Ctx } from "./context";
import { admitMember } from "./access";
import { loadActorSummaries } from "./actors";
import { audit, notify } from "./audit";
import { assertScope, isStaff } from "./permissions";
import { communityFields, fieldValuesOf, saveFieldValues, type FieldInput } from "./profiles";

const { actors, communities, joinQuestions, joinRequests } = schema;

export const MAX_JOIN_QUESTIONS = 3;
/** Default wait before a rejected applicant may apply again. */
export const DEFAULT_REAPPLY_DAYS = 30;

type QuestionInput = { kind: "text" | "choice" | "email"; prompt: string; options?: string[]; required?: boolean };

async function loadCommunity(ctx: Ctx) {
  const [community] = await ctx.db.select().from(communities).where(eq(communities.id, ctx.viewer.communityId));
  if (!community) throw new DomainError("NOT_FOUND", "Community not found", "COMMUNITY_NOT_FOUND");
  return community;
}

function listQuestions(ctx: Ctx) {
  return ctx.db
    .select({ id: joinQuestions.id, kind: joinQuestions.kind, prompt: joinQuestions.prompt, options: joinQuestions.options, required: joinQuestions.required })
    .from(joinQuestions)
    .where(eq(joinQuestions.communityId, ctx.viewer.communityId))
    .orderBy(asc(joinQuestions.position));
}

async function latestRequest(ctx: Ctx, actorId: string) {
  const [request] = await ctx.db
    .select()
    .from(joinRequests)
    .where(eq(joinRequests.actorId, actorId))
    .orderBy(desc(joinRequests.createdAt))
    .limit(1);
  return request ?? null;
}

const publicRequest = (r: typeof joinRequests.$inferSelect) => ({
  id: r.id,
  status: r.status,
  answers: r.answers,
  reviewNote: r.reviewNote,
  reviewedAt: r.reviewedAt,
  reapplyAfter: r.reapplyAfter,
  createdAt: r.createdAt,
});

/** Profile fields asked on the sign-up form, with what the applicant already filled in. */
async function signupFields(ctx: Ctx) {
  const fields = (await communityFields(ctx.db, ctx.viewer.communityId)).filter((f) => f.onSignup);
  const values = (await fieldValuesOf(ctx.db, fields, [ctx.viewer.id])).get(ctx.viewer.id);
  return { fields, values };
}

/** What an applicant sees: how to join, the questions, the sign-up profile fields, and their latest request. */
export async function getJoinStatus(ctx: Ctx) {
  const [community, questions, request, signup] = await Promise.all([loadCommunity(ctx), listQuestions(ctx), latestRequest(ctx, ctx.viewer.id), signupFields(ctx)]);
  return {
    policy: community.joinPolicy,
    memberStatus: ctx.viewer.status ?? ("active" as const),
    questions,
    profileFields: signup.fields.map((f) => ({
      id: f.id,
      type: f.type,
      label: f.label,
      description: f.description,
      options: f.options,
      required: f.required,
      value: signup.values?.get(f.id) ?? null,
    })),
    request: request ? publicRequest(request) : null,
  };
}

/** Submits a join request: answers to the join questions, and the profile fields asked on sign-up (saved to the profile). */
export async function applyToJoin(ctx: Ctx, input: { answers: { questionId: string; answer: string }[]; fields?: FieldInput[] }) {
  if (ctx.viewer.status !== "pending") throw new DomainError("CONFLICT", "You are already a member", "ALREADY_MEMBER");
  const previous = await latestRequest(ctx, ctx.viewer.id);
  if (previous?.status === "pending") throw new DomainError("CONFLICT", "Your request is waiting for review", "REQUEST_WAITING_REVIEW");
  if (previous?.status === "rejected") {
    if (!previous.reapplyAfter) throw new DomainError("FORBIDDEN", "This community does not accept a new request from you", "COMMUNITY_DOES_NOT_ACCEPT_NEW_REQUEST");
    if (previous.reapplyAfter > new Date()) {
      throw new DomainError("FORBIDDEN", `You can apply again after ${previous.reapplyAfter.toISOString()}`, "REQUEST_AGAIN_AFTER", {
      date: previous.reapplyAfter.toISOString(),
    });
    }
  }
  const community = await loadCommunity(ctx);
  if (community.joinPolicy === "invite") throw new DomainError("FORBIDDEN", "This community is invite-only; ask an admin for an invite link", "COMMUNITY_INVITE_ASK_ADMIN_INVITE_LINK");
  const questions = await listQuestions(ctx);
  const given = new Map(input.answers.map((a) => [a.questionId, a.answer.trim()]));
  const answers: JoinAnswer[] = [];
  for (const q of questions) {
    const answer = given.get(q.id) ?? "";
    if (!answer) {
      if (q.required) throw new DomainError("BAD_REQUEST", `Please answer: ${q.prompt}`, "ANSWER_REQUIRED", { question: q.prompt });
      continue;
    }
    if (q.kind === "choice" && !q.options.includes(answer)) throw new DomainError("BAD_REQUEST", `Pick one of the options for: ${q.prompt}`, "PICK_OPTION_FOR", { question: q.prompt });
    if (q.kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(answer)) throw new DomainError("BAD_REQUEST", `Enter an email for: ${q.prompt}`, "ENTER_EMAIL_FOR", { question: q.prompt });
    answers.push({ questionId: q.id, prompt: q.prompt, answer });
  }
  const signup = await signupFields(ctx);
  const request = await ctx.db.transaction(async (tx) => {
    if (input.fields?.length) {
      await saveFieldValues(tx, { actorId: ctx.viewer.id, fields: signup.fields, values: input.fields, may: (f) => f.onSignup, enforceRequired: true });
    }
    const given = new Set([...(signup.values?.keys() ?? []), ...(input.fields ?? []).filter((f) => f.value !== null && f.value !== "").map((f) => f.fieldId)]);
    const missing = signup.fields.find((f) => f.required && !given.has(f.id));
    if (missing) throw new DomainError("BAD_REQUEST", `Please fill in: ${missing.label}`, "FILL_IN", { field: missing.label });
    const [request] = await tx.insert(joinRequests).values({ communityId: ctx.viewer.communityId, actorId: ctx.viewer.id, answers }).returning();
    const staff = await tx
      .select({ id: actors.id })
      .from(actors)
      .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(actors.role, ["admin", "moderator"]), eq(actors.status, "active"), eq(actors.kind, "human")));
    await notify(tx, { recipientIds: staff.map((s) => s.id), actorId: ctx.viewer.id, type: "join.requested", subjectType: "join_request", subjectId: request!.id });
    await audit(ctx, tx, "join.apply", "join_request", request!.id);
    return request!;
  });
  return publicRequest(request);
}

/** The approval queue, oldest first. Staff, or agents whose key has `join.read`. */
export async function listJoinRequests(ctx: Ctx, input: { status: "pending" | "approved" | "rejected"; limit: number; cursor?: string }) {
  assertScope(ctx, "join.read");
  if (!isStaff(ctx) && !(ctx.viewer.kind === "agent" && ctx.viewer.scopes)) throw new DomainError("FORBIDDEN", "Only admins and moderators can review join requests", "ADMINS_MODERATORS_REVIEW_JOIN_REQUESTS");
  const rows = await ctx.db
    .select()
    .from(joinRequests)
    .where(
      and(
        eq(joinRequests.communityId, ctx.viewer.communityId),
        eq(joinRequests.status, input.status),
        input.cursor ? lt(joinRequests.id, input.cursor) : undefined,
      ),
    )
    .orderBy(desc(joinRequests.id))
    .limit(input.limit + 1);
  const page = rows.slice(0, input.limit);
  const people = await loadActorSummaries(ctx, page.flatMap((r) => [r.actorId, r.reviewedById, r.suggestion?.actorId ?? null]));
  return {
    items: page.map((r) => ({
      ...publicRequest(r),
      applicant: people.get(r.actorId)!,
      suggestion: r.suggestion ? { ...r.suggestion, by: people.get(r.suggestion.actorId) ?? null } : null,
      reviewedBy: r.reviewedById ? (people.get(r.reviewedById) ?? null) : null,
    })),
    nextCursor: rows.length > input.limit ? page.at(-1)!.id : null,
  };
}

async function loadPendingRequest(ctx: Ctx, requestId: string) {
  const [request] = await ctx.db
    .select()
    .from(joinRequests)
    .where(and(eq(joinRequests.id, requestId), eq(joinRequests.communityId, ctx.viewer.communityId)));
  if (!request) throw new DomainError("NOT_FOUND", "Join request not found", "JOIN_REQUEST_NOT_FOUND");
  if (request.status !== "pending") throw new DomainError("CONFLICT", "This request was already reviewed", "REQUEST_WAS_ALREADY_REVIEWED");
  return request;
}

/** An agent's (or moderator's) recommendation, shown on the approval card. It never admits anyone. */
export async function suggestJoinDecision(ctx: Ctx, input: { requestId: string; verdict: "approve" | "reject"; reason: string }) {
  assertScope(ctx, "join.suggest");
  if (!isStaff(ctx) && !(ctx.viewer.kind === "agent" && ctx.viewer.scopes)) {
    throw new DomainError("FORBIDDEN", "Only staff and authorized agents can suggest decisions", "STAFF_AUTHORIZED_AGENTS_SUGGEST_DECISIONS");
  }
  const request = await loadPendingRequest(ctx, input.requestId);
  const suggestion = { verdict: input.verdict, reason: input.reason, actorId: ctx.viewer.id, at: new Date().toISOString() };
  await ctx.db.transaction(async (tx) => {
    await tx.update(joinRequests).set({ suggestion }).where(eq(joinRequests.id, request.id));
    await audit(ctx, tx, "join.suggest", "join_request", request.id, { verdict: input.verdict });
  });
  return { ok: true as const };
}

/** Approve or reject. Only human admins and moderators decide; agents can only suggest. */
export async function reviewJoinRequest(
  ctx: Ctx,
  input: { requestId: string; decision: "approve" | "reject"; note?: string; reapplyAfterDays?: number | null },
) {
  assertScope(ctx, "join.review");
  if (!isStaff(ctx) || ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only admins and moderators can approve or reject", "ADMINS_MODERATORS_APPROVE_REJECT");
  const request = await loadPendingRequest(ctx, input.requestId);
  const days = input.reapplyAfterDays === undefined ? DEFAULT_REAPPLY_DAYS : input.reapplyAfterDays;
  const reapplyAfter = input.decision === "reject" && days !== null ? new Date(Date.now() + days * 86_400_000) : null;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(joinRequests)
      .set({
        status: input.decision === "approve" ? "approved" : "rejected",
        reviewedById: ctx.viewer.id,
        reviewNote: input.note ?? null,
        reviewedAt: new Date(),
        reapplyAfter,
      })
      .where(and(eq(joinRequests.id, request.id), eq(joinRequests.status, "pending")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This request was already reviewed", "REQUEST_WAS_ALREADY_REVIEWED");
    let gained: string[] = [];
    if (input.decision === "approve") {
      await tx.update(actors).set({ status: "active" }).where(and(eq(actors.id, request.actorId), eq(actors.status, "pending")));
      ({ gainedSpaceIds: gained } = await admitMember(tx, { id: request.actorId, communityId: request.communityId }));
    }
    await notify(tx, {
      recipientIds: [request.actorId],
      actorId: ctx.viewer.id,
      type: input.decision === "approve" ? "join.approved" : "join.rejected",
      subjectType: "join_request",
      subjectId: request.id,
    });
    await audit(ctx, tx, `join.${input.decision}`, "join_request", request.id, {
      applicantId: request.actorId,
      ...(gained.length ? { access: [{ actorId: request.actorId, gained, lost: [] }] } : {}),
    });
  });
  return { ok: true as const };
}

/** How people join and what applicants are asked. Admins only. */
export async function updateJoinSettings(ctx: Ctx, input: { policy: "open" | "approval" | "invite"; questions: QuestionInput[] }) {
  assertScope(ctx, "join.settings");
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can change how people join", "ADMINS_CHANGE_HOW_PEOPLE_JOIN");
  if (input.questions.length > MAX_JOIN_QUESTIONS) throw new DomainError("BAD_REQUEST", `At most ${MAX_JOIN_QUESTIONS} questions`, "TOO_MANY_JOIN_QUESTIONS", { max: MAX_JOIN_QUESTIONS });
  for (const q of input.questions) {
    if (q.kind === "choice" && (q.options?.length ?? 0) < 2) throw new DomainError("BAD_REQUEST", "A choice question needs at least two options", "CHOICE_QUESTION_NEEDS_LEAST_TWO_OPTIONS");
  }
  await ctx.db.transaction(async (tx) => {
    await tx.update(communities).set({ joinPolicy: input.policy, updatedAt: new Date() }).where(eq(communities.id, ctx.viewer.communityId));
    await tx.delete(joinQuestions).where(eq(joinQuestions.communityId, ctx.viewer.communityId));
    if (input.questions.length) {
      await tx.insert(joinQuestions).values(
        input.questions.map((q, position) => ({
          communityId: ctx.viewer.communityId,
          position,
          kind: q.kind,
          prompt: q.prompt,
          options: q.kind === "choice" ? (q.options ?? []) : [],
          required: q.required ?? true,
        })),
      );
    }
    await audit(ctx, tx, "join.settings", "community", ctx.viewer.communityId, { policy: input.policy, questions: input.questions.length });
  });
  return getJoinStatus(ctx);
}
