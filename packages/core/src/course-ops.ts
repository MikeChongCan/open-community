import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { translate } from "@terminus/i18n/server";
import type { MessageDescriptor } from "@lingui/core";
import { emailLanguage, viewerLanguage } from "./email-language";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { assertScope } from "./permissions";
import { toPlainText, validateRichText } from "./richtext";
import { isTimeZone, zonedParts } from "./event-calendar";
import {
  assertCanProgress,
  courseVoice,
  ensureEnrollment,
  issueCertificateIfEarned,
  lessonRow,
  loadLesson,
  loadReadableCourse,
  lockError,
  outline,
  quizBlocks,
  quizKey,
  quizStates,
  type CourseAccess,
} from "./courses";

/**
 * Running a course (#13): quizzes, assignments with feedback, the instructor's progress view, reminders and
 * certificates.
 *
 * Assignments: a dedicated `assignment_submissions` table rather than posts. A submission's visibility follows its
 * assignment block (the course, for peer review, or instructors and TAs only) instead of a space; drafts autosave;
 * and it carries a review status (submitted / reviewed, no grades, as in Maven). Feedback and peer comments live in
 * `submission_comments`. An agent TA's feedback is a draft (an approval card) until a person who teaches sends it.
 */

const {
  actors,
  assignmentReminders,
  assignmentSubmissions,
  courseCertificates,
  courseEnrollments,
  courseLessons,
  courseNudges,
  courses,
  lessonProgress,
  quizAttempts,
  spaces,
  submissionComments,
} = schema;

type Lesson = typeof courseLessons.$inferSelect;
type LessonBlock = schema.LessonBlock;
type QuizBlock = Extract<LessonBlock, { type: "quiz" }>;
type AssignmentBlock = Extract<LessonBlock, { type: "assignment" }>;
type SubmissionRow = typeof assignmentSubmissions.$inferSelect;
type CommentRow = typeof submissionComments.$inferSelect;
type NudgeRow = typeof courseNudges.$inferSelect;
type RichText = schema.RichText;

const DAY = 86_400_000;
/** A student with no course activity for this long is behind. */
const INACTIVE_DAYS = 7;
/** Students are reminded once, this long before an assignment is due. */
const REMINDER_WINDOW = DAY;

// --- Who may do what -----------------------------------------------------------------------------

/** Reading what students do (progress, submissions, reminders): staff, instructors and TAs, agent TAs included. */
function assertTeaches(ctx: Ctx, access: CourseAccess, action: string) {
  assertScope(ctx, action, access.space.id);
  if (!access.teaches) throw new DomainError("FORBIDDEN", "Only instructors, TAs and admins can see this", "INSTRUCTORS_TAS_ADMINS_SEE");
}

/** Decisions on students' work and on agents' drafts: people who teach. */
function assertTeachingPerson(ctx: Ctx, access: CourseAccess, action: string) {
  assertTeaches(ctx, access, action);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "An agent TA drafts this; a person decides", "AGENT_TA_DRAFTS_PERSON_DECIDES");
}

/** Agent TAs write drafts and suggestions with an API key naming the action explicitly (a `*` key is not enough). */
function assertAgentTa(ctx: Ctx, access: CourseAccess, action: string) {
  assertTeaches(ctx, access, action);
  const [ns] = action.split(".");
  const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === `${ns}.*`);
  if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
}

/** The people who teach a course (instructors and TAs, not agents): they hear about submissions and failed quizzes. */
async function teachingPeople(db: Conn, courseId: string, roles: ("instructor" | "ta")[] = ["instructor", "ta"]) {
  const rows = await db
    .select({ id: courseEnrollments.actorId })
    .from(courseEnrollments)
    .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
    .where(and(eq(courseEnrollments.courseId, courseId), inArray(courseEnrollments.role, roles), eq(actors.kind, "human"), eq(actors.status, "active")));
  return rows.map((r) => r.id);
}

function findBlock<T extends LessonBlock["type"]>(lesson: Lesson, blockId: string, type: T) {
  const block = lesson.blocks.find((b) => b.id === blockId);
  if (!block || block.type !== type) throw new DomainError("NOT_FOUND", type === "quiz" ? "Quiz not found" : "Assignment not found", type === "quiz" ? "QUIZ_NOT_FOUND" : "ASSIGNMENT_NOT_FOUND");
  return block as Extract<LessonBlock, { type: T }>;
}

const touch = (tx: Tx, courseId: string, actorId: string) =>
  tx
    .update(courseEnrollments)
    .set({ lastActivityAt: new Date() })
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.actorId, actorId)));

// --- Quizzes -------------------------------------------------------------------------------------

type Answer = { questionId: string; optionIds?: string[]; text?: string };

const normalize = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/** Scores answers: single and multiple choice need exactly the right options; short answers one accepted answer. */
export function scoreQuiz(quiz: QuizBlock, answers: Answer[]) {
  const byQuestion = new Map(answers.map((a) => [a.questionId, a]));
  const results = quiz.questions.map((q) => {
    const answer = byQuestion.get(q.id);
    let correct = false;
    if (q.kind === "short") {
      const given = normalize(answer?.text ?? "");
      correct = !!given && q.acceptedAnswers.some((a) => normalize(a) === given);
    } else {
      const chosen = new Set(answer?.optionIds ?? []);
      const right = new Set(q.correctOptionIds);
      correct = chosen.size === right.size && [...right].every((id) => chosen.has(id));
    }
    return { question: q, correct };
  });
  const correct = results.filter((r) => r.correct).length;
  const total = quiz.questions.length;
  const score = total ? Math.round((correct / total) * 100) : 0;
  return { results, correct, total, score, passed: score >= quiz.passPercent };
}

/**
 * Takes a quiz block: scores the answers, counts the attempt against the retake limit, and tells the instructors when
 * a student fails. Passing may complete the course's requirements and issue the certificate. With instant feedback
 * the right answers and explanations come back.
 */
export async function attemptQuiz(ctx: Ctx, input: { lessonId: string; blockId: string; answers: Answer[] }) {
  const { access, item } = await loadLesson(ctx, input.lessonId, "courses.progress");
  assertCanProgress(access, item);
  const quiz = findBlock(item.lesson, input.blockId, "quiz");
  const known = new Set(quiz.questions.map((q) => q.id));
  if (input.answers.some((a) => !known.has(a.questionId))) throw new DomainError("BAD_REQUEST", "Answers must be for this quiz's questions", "ANSWERS_MUST_QUIZS_QUESTIONS");
  const [before] = await quizStates(ctx.db, { ...item.lesson, blocks: [quiz] }, ctx.viewer.id);
  if (before!.attemptsLeft === 0) throw new DomainError("FORBIDDEN", "No attempts left; ask an instructor to reset the quiz", "NO_ATTEMPTS_LEFT_ASK_INSTRUCTOR_RESET");
  const scored = scoreQuiz(quiz, input.answers);
  const certificate = await ctx.db.transaction(async (tx) => {
    await ensureEnrollment(ctx, tx, access);
    await tx.insert(quizAttempts).values({
      courseId: access.space.id,
      lessonId: item.lesson.id,
      blockId: quiz.id,
      actorId: ctx.viewer.id,
      answers: input.answers,
      correct: scored.correct,
      total: scored.total,
      score: scored.score,
      passed: scored.passed,
    });
    await touch(tx, access.space.id, ctx.viewer.id);
    const attemptsLeft = before!.attemptsLeft === null ? null : before!.attemptsLeft - 1;
    await audit(ctx, tx, scored.passed ? "courses.quiz_passed" : "courses.quiz_failed", "course_lesson", item.lesson.id, {
      courseId: access.space.id,
      blockId: quiz.id,
      score: scored.score,
      attemptsLeft,
    });
    if (!scored.passed && !access.teaches) {
      await notify(tx, {
        recipientIds: await teachingPeople(tx, access.space.id, ["instructor"]),
        actorId: ctx.viewer.id,
        type: "quiz.failed",
        subjectType: "course_lesson",
        subjectId: item.lesson.id,
        spaceId: access.space.id,
        data: { name: access.space.name, courseId: access.space.id, lessonTitle: item.lesson.title, quizTitle: quiz.title ?? null, score: scored.score, passPercent: quiz.passPercent, attemptsLeft },
      });
    }
    return scored.passed ? issueCertificateIfEarned(tx, access.space.id, ctx.viewer.id) : null;
  });
  const [after] = await quizStates(ctx.db, { ...item.lesson, blocks: [quiz] }, ctx.viewer.id);
  return {
    ...after!,
    score: scored.score,
    attemptPassed: scored.passed,
    results: scored.results.map(({ question: q, correct }) => ({
      questionId: q.id,
      correct,
      ...(quiz.instantFeedback ? { correctOptionIds: q.correctOptionIds, acceptedAnswers: q.acceptedAnswers, explanation: q.explanation ?? null } : {}),
    })),
    certificate,
  };
}

/** Clears a student's attempts at a quiz (they ran out, or the quiz changed). People who teach. */
export async function resetQuizAttempts(ctx: Ctx, input: { lessonId: string; blockId: string; actorId: string }) {
  const lesson = await lessonRow(ctx, input.lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertTeachingPerson(ctx, access, "courses.review");
  findBlock(lesson, input.blockId, "quiz");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(quizAttempts).where(and(eq(quizAttempts.lessonId, lesson.id), eq(quizAttempts.blockId, input.blockId), eq(quizAttempts.actorId, input.actorId)));
    await audit(ctx, tx, "courses.quiz_reset", "course_lesson", lesson.id, { courseId: lesson.courseId, blockId: input.blockId, actorId: input.actorId });
  });
  return { ok: true as const };
}

// --- Assignments: submissions and feedback -------------------------------------------------------

async function presentSubmissions(ctx: Ctx, rows: SubmissionRow[], teaches: boolean) {
  if (!rows.length) return [];
  const [lessons, comments] = await Promise.all([
    ctx.db.select().from(courseLessons).where(inArray(courseLessons.id, [...new Set(rows.map((r) => r.lessonId))])),
    ctx.db
      .select()
      .from(submissionComments)
      .where(and(inArray(submissionComments.submissionId, rows.map((r) => r.id)), ne(submissionComments.status, "discarded")))
      .orderBy(asc(submissionComments.createdAt)),
  ]);
  const lessonMap = new Map(lessons.map((l) => [l.id, l]));
  // Agent drafts are for those who teach only.
  const visible = comments.filter((c) => c.status === "published" || teaches);
  const people = await loadActorSummaries(ctx, [...rows.flatMap((r) => [r.actorId, r.reviewedById]), ...visible.flatMap((c) => [c.authorId, c.draftedById, c.viaAgentId])]);
  return rows.map((r) => {
    const lesson = lessonMap.get(r.lessonId)!;
    const block = lesson.blocks.find((b) => b.id === r.blockId && b.type === "assignment") as AssignmentBlock | undefined;
    const dueAt = block?.dueAt ? new Date(block.dueAt) : null;
    const mine = visible.filter((c) => c.submissionId === r.id);
    return {
      id: r.id,
      courseId: r.courseId,
      lessonId: r.lessonId,
      lessonTitle: lesson.title,
      blockId: r.blockId,
      assignmentTitle: block?.title ?? lesson.title,
      dueAt,
      author: people.get(r.actorId)!,
      body: r.body,
      status: r.status,
      submittedAt: r.submittedAt,
      late: !!(dueAt && r.submittedAt && r.submittedAt > dueAt),
      reviewedAt: r.reviewedAt,
      reviewedBy: r.reviewedById ? (people.get(r.reviewedById) ?? null) : null,
      updatedAt: r.updatedAt,
      comments: mine.map((c) => ({
        id: c.id,
        kind: c.kind,
        status: c.status,
        author: people.get(c.authorId)!,
        draftedBy: c.draftedById ? (people.get(c.draftedById) ?? null) : null,
        viaAgent: c.viaAgentId ? (people.get(c.viaAgentId) ?? null) : null,
        body: c.body,
        createdAt: c.createdAt,
      })),
      pendingDrafts: mine.filter((c) => c.status === "draft").length,
    };
  });
}

/**
 * A submission the viewer may see: their own (drafts too), any submitted one for those who teach, and classmates'
 * submitted work when the assignment shares submissions with the course and the viewer can open the lesson.
 */
export async function loadSubmission(ctx: Ctx, submissionId: string) {
  const [row] = await ctx.db
    .select({ submission: assignmentSubmissions })
    .from(assignmentSubmissions)
    .innerJoin(spaces, eq(spaces.id, assignmentSubmissions.courseId))
    .where(and(eq(assignmentSubmissions.id, submissionId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Submission not found", "SUBMISSION_NOT_FOUND");
  const submission = row.submission;
  const mine = submission.actorId === ctx.viewer.id;
  const access = await loadReadableCourse(ctx, submission.courseId).catch((e) => {
    if (mine) throw e;
    throw new DomainError("NOT_FOUND", "Submission not found", "SUBMISSION_NOT_FOUND");
  });
  assertScope(ctx, "courses.read", submission.courseId);
  if (mine || (access.teaches && submission.status !== "draft")) return { submission, access };
  if (submission.status === "draft") throw new DomainError("NOT_FOUND", "Submission not found", "SUBMISSION_NOT_FOUND");
  const { item } = await loadLesson(ctx, submission.lessonId, "courses.read").catch(() => {
    throw new DomainError("NOT_FOUND", "Submission not found", "SUBMISSION_NOT_FOUND");
  });
  const block = item.lesson.blocks.find((b) => b.id === submission.blockId);
  if (block?.type !== "assignment" || block.visibility !== "course" || item.lock || !access.granted || item.lesson.status !== "published") {
    throw new DomainError("NOT_FOUND", "Submission not found", "SUBMISSION_NOT_FOUND");
  }
  return { submission, access };
}

/** An assignment block for the viewer: their own submission and the ones they may see. */
export async function getAssignment(ctx: Ctx, input: { lessonId: string; blockId: string }) {
  const { access, item } = await loadLesson(ctx, input.lessonId, "courses.read");
  if (item.lock && !access.teaches) throw lockError(item.lock);
  const block = findBlock(item.lesson, input.blockId, "assignment");
  const shared = access.teaches || (block.visibility === "course" && access.granted);
  const rows = await ctx.db
    .select()
    .from(assignmentSubmissions)
    .where(
      and(
        eq(assignmentSubmissions.lessonId, item.lesson.id),
        eq(assignmentSubmissions.blockId, block.id),
        shared ? undefined : eq(assignmentSubmissions.actorId, ctx.viewer.id),
      ),
    )
    .orderBy(desc(assignmentSubmissions.submittedAt));
  const visible = rows.filter((r) => r.actorId === ctx.viewer.id || r.status !== "draft");
  const presented = await presentSubmissions(ctx, visible, access.teaches);
  return {
    lessonId: item.lesson.id,
    blockId: block.id,
    title: block.title,
    dueAt: block.dueAt ? new Date(block.dueAt) : null,
    visibility: block.visibility,
    mine: presented.find((p) => p.author.id === ctx.viewer.id) ?? null,
    submissions: presented.filter((p) => p.author.id !== ctx.viewer.id),
    canSubmit: !access.teaches && access.granted && !item.lock && item.lesson.status === "published",
    teaches: access.teaches,
  };
}

/**
 * Saves the viewer's work on an assignment: drafts autosave (`submit` false) and `submit` hands it in. A submitted
 * one changes only by submitting again (back to "submitted"). The first submission tells the people who teach.
 */
export async function saveSubmission(ctx: Ctx, input: { lessonId: string; blockId: string; body: RichText; submit?: boolean }) {
  const { access, item } = await loadLesson(ctx, input.lessonId, "courses.progress");
  assertCanProgress(access, item);
  if (access.teaches) throw new DomainError("FORBIDDEN", "Instructors and TAs review submissions; they do not submit", "INSTRUCTORS_TAS_REVIEW_SUBMISSIONS_THEY_DO");
  const block = findBlock(item.lesson, input.blockId, "assignment");
  input = { ...input, body: validateRichText(input.body) };
  const bodyText = toPlainText(input.body).trim();
  if (input.submit && !bodyText) throw new DomainError("BAD_REQUEST", "Write something before submitting", "WRITE_SOMETHING_BEFORE_SUBMITTING");
  const [existing] = await ctx.db
    .select()
    .from(assignmentSubmissions)
    .where(and(eq(assignmentSubmissions.lessonId, item.lesson.id), eq(assignmentSubmissions.blockId, block.id), eq(assignmentSubmissions.actorId, ctx.viewer.id)));
  if (existing && existing.status !== "draft" && !input.submit) throw new DomainError("CONFLICT", "Already submitted; submit again to change it", "ALREADY_SUBMITTED_SUBMIT_AGAIN_CHANGE");
  const now = new Date();
  const id = await ctx.db.transaction(async (tx) => {
    await ensureEnrollment(ctx, tx, access);
    const values = {
      body: input.body,
      bodyText,
      status: input.submit ? ("submitted" as const) : ("draft" as const),
      submittedAt: input.submit ? now : null,
      reviewedAt: null,
      reviewedById: null,
      updatedAt: now,
    };
    const [row] = await tx
      .insert(assignmentSubmissions)
      .values({ courseId: access.space.id, lessonId: item.lesson.id, blockId: block.id, actorId: ctx.viewer.id, ...values })
      .onConflictDoUpdate({ target: [assignmentSubmissions.lessonId, assignmentSubmissions.blockId, assignmentSubmissions.actorId], set: values })
      .returning();
    await touch(tx, access.space.id, ctx.viewer.id);
    if (input.submit) {
      await audit(ctx, tx, "courses.assignment_submitted", "assignment_submission", row!.id, {
        courseId: access.space.id,
        lessonId: item.lesson.id,
        blockId: block.id,
        resubmitted: !!existing && existing.status !== "draft",
      });
      if (!existing || existing.status === "draft") {
        await notify(tx, {
          recipientIds: await teachingPeople(tx, access.space.id),
          actorId: ctx.viewer.id,
          type: "assignment.submitted",
          subjectType: "assignment_submission",
          subjectId: row!.id,
          spaceId: access.space.id,
          data: { name: access.space.name, courseId: access.space.id, lessonId: item.lesson.id, assignmentTitle: block.title },
        });
      }
    }
    return row!.id;
  });
  return getSubmission(ctx, id);
}

/** The viewer's submission for an assignment block that files are being attached to (a draft is started when there is none). */
export async function submissionForUpload(ctx: Ctx, input: { lessonId: string; blockId: string }) {
  const { access, item } = await loadLesson(ctx, input.lessonId, "courses.progress");
  assertCanProgress(access, item);
  if (access.teaches) throw new DomainError("FORBIDDEN", "Instructors and TAs review submissions; they do not submit", "INSTRUCTORS_TAS_REVIEW_SUBMISSIONS_THEY_DO");
  const block = findBlock(item.lesson, input.blockId, "assignment");
  const [existing] = await ctx.db
    .select({ id: assignmentSubmissions.id })
    .from(assignmentSubmissions)
    .where(and(eq(assignmentSubmissions.lessonId, item.lesson.id), eq(assignmentSubmissions.blockId, block.id), eq(assignmentSubmissions.actorId, ctx.viewer.id)));
  if (existing) return existing.id;
  return (await saveSubmission(ctx, { lessonId: item.lesson.id, blockId: block.id, body: { type: "doc", content: [] } })).id;
}

export async function getSubmission(ctx: Ctx, submissionId: string) {
  const { submission, access } = await loadSubmission(ctx, submissionId);
  return (await presentSubmissions(ctx, [submission], access.teaches))[0]!;
}

/** The review queue: submitted work in a course, newest first, with feedback and agent drafts. Those who teach. */
export async function listSubmissions(ctx: Ctx, input: { courseId: string; status?: "submitted" | "reviewed" | "drafts" | "all"; lessonId?: string }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertTeaches(ctx, access, "courses.read");
  const rows = await ctx.db
    .select()
    .from(assignmentSubmissions)
    .where(
      and(
        eq(assignmentSubmissions.courseId, input.courseId),
        input.status === "submitted" || input.status === "reviewed" ? eq(assignmentSubmissions.status, input.status) : ne(assignmentSubmissions.status, "draft"),
        input.lessonId ? eq(assignmentSubmissions.lessonId, input.lessonId) : undefined,
        input.status === "drafts"
          ? sql`exists (select 1 from ${submissionComments} where ${submissionComments.submissionId} = ${assignmentSubmissions.id} and ${submissionComments.status} = 'draft')`
          : undefined,
      ),
    )
    .orderBy(desc(assignmentSubmissions.submittedAt))
    .limit(200);
  return { items: await presentSubmissions(ctx, rows, true) };
}

/** Marks a submission reviewed, or back to submitted. People who teach. */
export async function setSubmissionStatus(ctx: Ctx, input: { submissionId: string; status: "submitted" | "reviewed" }) {
  const { submission, access } = await loadSubmission(ctx, input.submissionId);
  assertTeachingPerson(ctx, access, "courses.review");
  if (submission.status === "draft") throw new DomainError("BAD_REQUEST", "This submission has not been submitted", "SUBMISSION_HAS_NOT_BEEN_SUBMITTED");
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(assignmentSubmissions)
      .set(input.status === "reviewed" ? { status: "reviewed", reviewedAt: new Date(), reviewedById: ctx.viewer.id } : { status: "submitted", reviewedAt: null, reviewedById: null })
      .where(eq(assignmentSubmissions.id, submission.id));
    await audit(ctx, tx, "courses.submission_status", "assignment_submission", submission.id, { courseId: submission.courseId, status: input.status });
  });
  return getSubmission(ctx, submission.id);
}

const markReviewed = (tx: Tx, submission: SubmissionRow, reviewerId: string) =>
  tx
    .update(assignmentSubmissions)
    .set({ status: "reviewed", reviewedAt: new Date(), reviewedById: reviewerId })
    .where(and(eq(assignmentSubmissions.id, submission.id), ne(assignmentSubmissions.status, "draft")));

/**
 * Replies on a submission. People who teach give feedback (published; the submission becomes reviewed). An agent
 * TA's feedback is a draft, shown to people who teach as an approval card, never to the student, until a person
 * sends it. The author replies; classmates comment when the assignment shares submissions with the course.
 */
export async function commentOnSubmission(ctx: Ctx, input: { submissionId: string; body: RichText }) {
  const { submission, access } = await loadSubmission(ctx, input.submissionId);
  input = { ...input, body: validateRichText(input.body) };
  const bodyText = toPlainText(input.body).trim();
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Write something first", "WRITE_SOMETHING_FIRST");
  if (submission.status === "draft") throw new DomainError("BAD_REQUEST", "This submission has not been submitted", "SUBMISSION_HAS_NOT_BEEN_SUBMITTED");
  const mine = submission.actorId === ctx.viewer.id;
  let kind: "feedback" | "comment" = "comment";
  let status: "draft" | "published" = "published";
  if (!mine && access.teaches) {
    kind = "feedback";
    if (ctx.viewer.kind === "agent") {
      assertAgentTa(ctx, access, "courses.review");
      status = "draft";
    } else assertTeachingPerson(ctx, access, "courses.review");
  } else assertScope(ctx, "courses.progress", submission.courseId);
  const lesson = await lessonRow(ctx, submission.lessonId);
  const block = lesson.blocks.find((b) => b.id === submission.blockId) as AssignmentBlock | undefined;
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(submissionComments)
      .values({ submissionId: submission.id, authorId: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId, kind, status, body: input.body, bodyText })
      .returning();
    if (kind === "feedback" && status === "published") await markReviewed(tx, submission, ctx.viewer.id);
    await audit(ctx, tx, status === "draft" ? "courses.feedback_drafted" : `courses.submission_${kind}`, "submission_comment", row!.id, {
      courseId: submission.courseId,
      submissionId: submission.id,
    });
    const data = { name: access.space.name, courseId: submission.courseId, lessonId: submission.lessonId, assignmentTitle: block?.title ?? lesson.title, submissionId: submission.id };
    if (status === "draft") {
      await notify(tx, {
        recipientIds: await teachingPeople(tx, submission.courseId),
        actorId: ctx.viewer.id,
        type: "assignment.feedback_drafted",
        subjectType: "assignment_submission",
        subjectId: submission.id,
        spaceId: submission.courseId,
        data,
      });
    } else if (!mine) {
      await notify(tx, { recipientIds: [submission.actorId], actorId: ctx.viewer.id, type: "assignment.feedback", subjectType: "assignment_submission", subjectId: submission.id, spaceId: submission.courseId, data });
    } else {
      // The author's reply goes to the people who gave feedback.
      const reviewers = await tx
        .selectDistinct({ id: submissionComments.authorId })
        .from(submissionComments)
        .where(and(eq(submissionComments.submissionId, submission.id), eq(submissionComments.kind, "feedback"), eq(submissionComments.status, "published")));
      await notify(tx, { recipientIds: reviewers.map((r) => r.id), actorId: ctx.viewer.id, type: "assignment.feedback", subjectType: "assignment_submission", subjectId: submission.id, spaceId: submission.courseId, data });
    }
  });
  return getSubmission(ctx, submission.id);
}

async function loadDraft(ctx: Ctx, commentId: string) {
  const [comment] = await ctx.db.select().from(submissionComments).where(eq(submissionComments.id, commentId));
  if (!comment) throw new DomainError("NOT_FOUND", "Feedback not found", "FEEDBACK_NOT_FOUND");
  const { submission, access } = await loadSubmission(ctx, comment.submissionId);
  if (!access.teaches) throw new DomainError("NOT_FOUND", "Feedback not found", "FEEDBACK_NOT_FOUND");
  assertTeachingPerson(ctx, access, "courses.review");
  if (comment.status !== "draft") throw new DomainError("CONFLICT", "This draft was already decided", "DRAFT_WAS_ALREADY_DECIDED");
  return { comment, submission, access };
}

/**
 * Sends an agent TA's feedback draft, as written or edited. It goes out from the person who approved it, marked as
 * drafted by the agent; the submission becomes reviewed and the student hears about it.
 */
export async function approveFeedback(ctx: Ctx, input: { commentId: string; body?: RichText }) {
  const { comment, submission, access } = await loadDraft(ctx, input.commentId);
  const body = input.body ? validateRichText(input.body) : comment.body;
  const bodyText = toPlainText(body).trim();
  if (!bodyText) throw new DomainError("BAD_REQUEST", "Feedback cannot be empty", "FEEDBACK_CANNOT_EMPTY");
  const lesson = await lessonRow(ctx, submission.lessonId);
  const block = lesson.blocks.find((b) => b.id === submission.blockId) as AssignmentBlock | undefined;
  await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(submissionComments)
      .set({ status: "published", body, bodyText, authorId: ctx.viewer.id, draftedById: comment.authorId, decidedById: ctx.viewer.id, decidedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(submissionComments.id, comment.id), eq(submissionComments.status, "draft")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This draft was already decided", "DRAFT_WAS_ALREADY_DECIDED");
    await markReviewed(tx, submission, ctx.viewer.id);
    await audit(ctx, tx, "courses.feedback_approved", "submission_comment", comment.id, {
      courseId: submission.courseId,
      submissionId: submission.id,
      draftedBy: comment.authorId,
      edited: input.body !== undefined && bodyText !== comment.bodyText,
    });
    await notify(tx, {
      recipientIds: [submission.actorId],
      actorId: ctx.viewer.id,
      type: "assignment.feedback",
      subjectType: "assignment_submission",
      subjectId: submission.id,
      spaceId: submission.courseId,
      data: { name: access.space.name, lessonId: submission.lessonId, assignmentTitle: block?.title ?? lesson.title, submissionId: submission.id },
    });
  });
  return getSubmission(ctx, submission.id);
}

export async function discardFeedback(ctx: Ctx, input: { commentId: string }) {
  const { comment, submission } = await loadDraft(ctx, input.commentId);
  await ctx.db.transaction(async (tx) => {
    await tx.update(submissionComments).set({ status: "discarded", decidedById: ctx.viewer.id, decidedAt: new Date() }).where(eq(submissionComments.id, comment.id));
    await audit(ctx, tx, "courses.feedback_discarded", "submission_comment", comment.id, { courseId: submission.courseId, submissionId: submission.id, draftedBy: comment.authorId });
  });
  return getSubmission(ctx, submission.id);
}

// --- The instructor's progress view --------------------------------------------------------------

/**
 * Every student × published lesson: completion, quiz scores and assignment status; the funnel (how many completed
 * each lesson, and how many are stuck there: their first unfinished lesson) and the completion rate.
 */
export async function courseProgressReport(ctx: Ctx, courseId: string) {
  const access = await loadReadableCourse(ctx, courseId);
  assertTeaches(ctx, access, "courses.read");
  const o = await outline(ctx, access);
  const lessons = o.sections.flatMap((s) => s.items.filter((i) => i.lesson.status === "published").map((i) => ({ lesson: i.lesson, sectionTitle: s.section.title })));
  const language = await viewerLanguage(ctx);
  const lessonIds = lessons.map((l) => l.lesson.id);
  const enrollments = await ctx.db
    .select({ e: courseEnrollments })
    .from(courseEnrollments)
    .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.role, "student"), ne(actors.status, "deactivated")))
    .orderBy(asc(courseEnrollments.enrolledAt));
  const studentIds = enrollments.map((r) => r.e.actorId);
  const none = studentIds.length === 0 || lessonIds.length === 0;
  const [done, attempts, submissions, certificates, people] = await Promise.all([
    none
      ? []
      : ctx.db
          .select({ actorId: lessonProgress.actorId, lessonId: lessonProgress.lessonId, completedAt: lessonProgress.completedAt })
          .from(lessonProgress)
          .where(and(eq(lessonProgress.courseId, courseId), inArray(lessonProgress.lessonId, lessonIds), inArray(lessonProgress.actorId, studentIds))),
    none
      ? []
      : ctx.db
          .select({
            actorId: quizAttempts.actorId,
            lessonId: quizAttempts.lessonId,
            blockId: quizAttempts.blockId,
            attempts: sql<number>`count(*)::int`,
            best: sql<number>`max(${quizAttempts.score})::int`,
            passed: sql<boolean>`bool_or(${quizAttempts.passed})`,
          })
          .from(quizAttempts)
          .where(and(eq(quizAttempts.courseId, courseId), inArray(quizAttempts.actorId, studentIds)))
          .groupBy(quizAttempts.actorId, quizAttempts.lessonId, quizAttempts.blockId),
    none
      ? []
      : ctx.db
          .select({ actorId: assignmentSubmissions.actorId, lessonId: assignmentSubmissions.lessonId, blockId: assignmentSubmissions.blockId, status: assignmentSubmissions.status, submittedAt: assignmentSubmissions.submittedAt })
          .from(assignmentSubmissions)
          .where(and(eq(assignmentSubmissions.courseId, courseId), inArray(assignmentSubmissions.actorId, studentIds))),
    ctx.db.select({ actorId: courseCertificates.actorId, code: courseCertificates.code }).from(courseCertificates).where(eq(courseCertificates.courseId, courseId)),
    loadActorSummaries(ctx, studentIds),
  ]);
  const certByActor = new Map(certificates.map((c) => [c.actorId, c.code]));
  const funnel = lessons.map(({ lesson }) => ({ lessonId: lesson.id, title: lesson.title, completed: 0, stuck: 0 }));
  const students = enrollments.map(({ e }) => {
    const completed = new Map(done.filter((d) => d.actorId === e.actorId && d.completedAt).map((d) => [d.lessonId, d.completedAt!]));
    const firstOpen = lessons.findIndex((l) => !completed.has(l.lesson.id));
    lessons.forEach((l, i) => completed.has(l.lesson.id) && funnel[i]!.completed++);
    if (firstOpen >= 0) funnel[firstOpen]!.stuck++;
    const quizzes = lessons.flatMap(({ lesson }) =>
      quizBlocks(lesson.blocks).map((q) => {
        const a = attempts.find((x) => x.actorId === e.actorId && x.lessonId === lesson.id && x.blockId === q.id);
        return { lessonId: lesson.id, blockId: q.id, attempts: a?.attempts ?? 0, bestScore: a?.best ?? null, passed: !!a?.passed };
      }),
    );
    const assignments = lessons.flatMap(({ lesson }) =>
      assignmentBlocks(lesson.blocks).map((b) => {
        const sub = submissions.find((x) => x.actorId === e.actorId && x.lessonId === lesson.id && x.blockId === b.id);
        const due = b.dueAt ? new Date(b.dueAt) : null;
        const late = !!due && (sub?.submittedAt ? sub.submittedAt > due : due.getTime() < Date.now());
        return { lessonId: lesson.id, blockId: b.id, status: sub?.status ?? ("missing" as const), late };
      }),
    );
    const n = completed.size;
    return {
      actor: people.get(e.actorId)!,
      enrolledAt: e.enrolledAt,
      lastActivityAt: e.lastActivityAt,
      completedAt: e.completedAt,
      progress: { completed: n, total: lessons.length, percent: lessons.length ? Math.round((n / lessons.length) * 100) : 0 },
      certificateCode: certByActor.get(e.actorId) ?? null,
      lessons: [...completed].map(([lessonId, completedAt]) => ({ lessonId, completedAt })),
      quizzes,
      assignments,
    };
  });
  const completedCount = enrollments.filter((r) => r.e.completedAt).length;
  return {
    courseId,
    courseName: access.space.name,
    lessons: lessons.map(({ lesson, sectionTitle }) => ({
      id: lesson.id,
      title: lesson.title,
      sectionTitle,
      quizzes: quizBlocks(lesson.blocks).map((q) => ({ blockId: q.id, title: q.title || translate(language, /* i18n */ { id: "Quiz", comment: "Title of a quiz that has none" }) })),
      assignments: assignmentBlocks(lesson.blocks).map((b) => ({ blockId: b.id, title: b.title, dueAt: b.dueAt ? new Date(b.dueAt) : null })),
    })),
    students,
    funnel,
    completion: {
      students: enrollments.length,
      completed: completedCount,
      percent: enrollments.length ? Math.round((completedCount / enrollments.length) * 100) : 0,
      certificates: students.filter((s) => s.certificateCode).length,
    },
  };
}

const assignmentBlocks = (blocks: LessonBlock[]) => blocks.filter((b): b is AssignmentBlock => b.type === "assignment");

/** Where the export's times are written when the person exporting has no time zone on file (the apps are zh-CN). */
const DEFAULT_EXPORT_TIMEZONE = "Asia/Shanghai";

const pad = (n: number) => String(n).padStart(2, "0");
/** `yyyy-MM-dd HH:mm` in a time zone: what a spreadsheet shows and sorts as a date. */
export function formatCsvTime(at: Date, tz: string) {
  const p = zonedParts(at, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

const csvCell = (tz: string) => (v: unknown) => {
  const s = v === null || v === undefined ? "" : v instanceof Date ? formatCsvTime(v, tz) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const STATUS_CSV: Record<"missing" | "draft" | "submitted" | "reviewed", MessageDescriptor> = {
  missing: /* i18n */ { id: "Not submitted", comment: "Assignment status in a progress export" },
  draft: /* i18n */ { id: "Draft", comment: "Assignment status in a progress export" },
  submitted: /* i18n */ { id: "Submitted", comment: "Assignment status in a progress export" },
  reviewed: /* i18n */ { id: "Reviewed", comment: "Assignment status in a progress export" },
};

/**
 * The progress view as CSV in the exporting person's language (one row per student; UTF-8 with a BOM so spreadsheets read non-ASCII headers). Times
 * are written as `yyyy-MM-dd HH:mm` in the exporting person's time zone (else Asia/Shanghai), named in the
 * header; the start time is repeated as ISO 8601 (UTC) for scripts.
 */
export async function exportCourseProgress(ctx: Ctx, courseId: string) {
  const report = await courseProgressReport(ctx, courseId);
  const [me] = await ctx.db.select({ timezone: actors.timezone }).from(actors).where(eq(actors.id, ctx.viewer.id));
  const tz = me?.timezone && isTimeZone(me.timezone) ? me.timezone : DEFAULT_EXPORT_TIMEZONE;
  const language = await viewerLanguage(ctx);
  const t = (descriptor: MessageDescriptor, values?: Record<string, unknown>) => translate(language, descriptor, values);
  const header = [
    t(/* i18n */ { id: "Name", comment: "Progress export column" }),
    t(/* i18n */ { id: "Username", comment: "Progress export column" }),
    t(/* i18n */ { id: "Started ({tz})", comment: "Progress export column; {tz} is a time zone" }, { tz }),
    t(/* i18n */ { id: "Last activity ({tz})", comment: "Progress export column; {tz} is a time zone" }, { tz }),
    t(/* i18n */ { id: "Progress %", comment: "Progress export column" }),
    t(/* i18n */ { id: "Completed ({tz})", comment: "Progress export column; {tz} is a time zone" }, { tz }),
    t(/* i18n */ { id: "Certificate number", comment: "Progress export column" }),
    t(/* i18n */ { id: "Started (ISO, UTC)", comment: "Progress export column" }),
  ];
  for (const l of report.lessons) {
    header.push(t(/* i18n */ { id: "Lesson: {title}", comment: "Progress export column" }, { title: l.title }));
    for (const q of l.quizzes) header.push(t(/* i18n */ { id: "Quiz: {lesson} / {quiz}", comment: "Progress export column" }, { lesson: l.title, quiz: q.title }));
    for (const a of l.assignments) header.push(t(/* i18n */ { id: "Assignment: {title}", comment: "Progress export column" }, { title: a.title }));
  }
  const rows = report.students.map((s) => {
    const row: unknown[] = [s.actor.displayName, s.actor.handle, s.enrolledAt, s.lastActivityAt, s.progress.percent, s.completedAt, s.certificateCode, s.enrolledAt.toISOString()];
    const completed = new Map(s.lessons.map((l) => [l.lessonId, l.completedAt]));
    for (const l of report.lessons) {
      row.push(completed.get(l.id) ?? "");
      for (const q of l.quizzes) {
        const r = s.quizzes.find((x) => x.lessonId === l.id && x.blockId === q.blockId);
        row.push(r?.attempts ? (r.passed ? t(/* i18n */ { id: "{score} (passed)", comment: "A quiz score in a progress export" }, { score: r.bestScore }) : `${r.bestScore}`) : "");
      }
      for (const a of l.assignments) {
        const r = s.assignments.find((x) => x.lessonId === l.id && x.blockId === a.blockId);
        row.push(r ? (r.late ? t(/* i18n */ { id: "{status} (late)", comment: "An assignment status in a progress export" }, { status: t(STATUS_CSV[r.status]) }) : t(STATUS_CSV[r.status])) : "");
      }
    }
    return row;
  });
  const cell = csvCell(tz);
  const csv = "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  const date = formatCsvTime(new Date(), tz).slice(0, 10);
  return { filename: t(/* i18n */ { id: "{course}-student-progress-{date}.csv", comment: "File name of a progress export" }, { course: report.courseName, date }), csv };
}

// --- Behind schedule: suggestions, reminders -----------------------------------------------------

/**
 * Students who are behind and why: an assignment past its due date not handed in, no course activity for a week,
 * or out of attempts at a quiz they have not passed. Students who completed the course are not behind.
 */
async function behindStudentRows(db: Conn, courseId: string, now = new Date()) {
  const [lessons, enrollments] = await Promise.all([
    db.select().from(courseLessons).where(and(eq(courseLessons.courseId, courseId), eq(courseLessons.status, "published"))),
    db
      .select({ e: courseEnrollments })
      .from(courseEnrollments)
      .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
      .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.role, "student"), isNull(courseEnrollments.completedAt), eq(actors.status, "active"))),
  ]);
  if (!enrollments.length) return [];
  const ids = enrollments.map((r) => r.e.actorId);
  // Reasons are stored with nudge suggestions for whoever teaches: written in the community's default language.
  const [community] = await db.select({ language: schema.communities.defaultLanguage }).from(schema.spaces).innerJoin(schema.communities, eq(schema.communities.id, schema.spaces.communityId)).where(eq(schema.spaces.id, courseId));
  const language = emailLanguage(community?.language);
  const [subs, attempts] = await Promise.all([
    db
      .select({ actorId: assignmentSubmissions.actorId, lessonId: assignmentSubmissions.lessonId, blockId: assignmentSubmissions.blockId, status: assignmentSubmissions.status })
      .from(assignmentSubmissions)
      .where(and(eq(assignmentSubmissions.courseId, courseId), inArray(assignmentSubmissions.actorId, ids))),
    db
      .select({ actorId: quizAttempts.actorId, lessonId: quizAttempts.lessonId, blockId: quizAttempts.blockId, n: sql<number>`count(*)::int`, passed: sql<boolean>`bool_or(${quizAttempts.passed})` })
      .from(quizAttempts)
      .where(and(eq(quizAttempts.courseId, courseId), inArray(quizAttempts.actorId, ids)))
      .groupBy(quizAttempts.actorId, quizAttempts.lessonId, quizAttempts.blockId),
  ]);
  const overdue = lessons.flatMap((l) => assignmentBlocks(l.blocks).filter((b) => b.dueAt && new Date(b.dueAt) < now).map((b) => ({ lesson: l, block: b })));
  const limited = lessons.flatMap((l) => quizBlocks(l.blocks).filter((q) => q.maxAttempts).map((q) => ({ lesson: l, quiz: q })));
  return enrollments.flatMap(({ e }) => {
    const reasons: schema.NudgeReason[] = [];
    for (const { lesson, block } of overdue) {
      const sub = subs.find((x) => x.actorId === e.actorId && x.lessonId === lesson.id && x.blockId === block.id);
      if (!sub || sub.status === "draft") reasons.push({ kind: "overdue", label: block.title });
    }
    const last = e.lastActivityAt ?? e.enrolledAt;
    const idle = Math.floor((now.getTime() - last.getTime()) / DAY);
    if (idle >= INACTIVE_DAYS) reasons.push({ kind: "inactive", label: translate(language, /* i18n */ { id: "{days, plural, one {No learning for # day} other {No learning for # days}}", comment: "Why a student is behind" }, { days: idle }) });
    for (const { lesson, quiz } of limited) {
      const a = attempts.find((x) => x.actorId === e.actorId && x.lessonId === lesson.id && x.blockId === quiz.id);
      if (a && !a.passed && a.n >= quiz.maxAttempts!) reasons.push({ kind: "quiz_failed", label: quiz.title || lesson.title });
    }
    return reasons.length ? [{ enrollment: e, reasons }] : [];
  });
}

export async function behindSchedule(ctx: Ctx, courseId: string) {
  const access = await loadReadableCourse(ctx, courseId);
  assertTeaches(ctx, access, "courses.read");
  const rows = await behindStudentRows(ctx.db, courseId);
  const [people, progress] = await Promise.all([loadActorSummaries(ctx, rows.map((r) => r.enrollment.actorId)), studentProgress(ctx.db, courseId)]);
  return {
    items: rows.map((r) => ({
      actor: people.get(r.enrollment.actorId)!,
      progress: progress(r.enrollment.actorId),
      lastActivityAt: r.enrollment.lastActivityAt,
      reasons: r.reasons,
    })),
  };
}

async function studentProgress(db: Conn, courseId: string) {
  const [published, done] = await Promise.all([
    db.select({ id: courseLessons.id }).from(courseLessons).where(and(eq(courseLessons.courseId, courseId), eq(courseLessons.status, "published"))),
    db
      .select({ actorId: lessonProgress.actorId, n: sql<number>`count(*)::int` })
      .from(lessonProgress)
      .innerJoin(courseLessons, eq(courseLessons.id, lessonProgress.lessonId))
      .where(and(eq(lessonProgress.courseId, courseId), sql`${lessonProgress.completedAt} is not null`, eq(courseLessons.status, "published")))
      .groupBy(lessonProgress.actorId),
  ]);
  const total = published.length;
  return (actorId: string) => {
    const n = done.find((d) => d.actorId === actorId)?.n ?? 0;
    return { completed: n, total, percent: total ? Math.round((n / total) * 100) : 0 };
  };
}

async function presentNudges(ctx: Ctx, rows: NudgeRow[]) {
  const people = await loadActorSummaries(ctx, rows.flatMap((r) => [r.actorId, r.suggestedById, r.viaAgentId, r.decidedById]));
  return rows.map((r) => ({
    id: r.id,
    courseId: r.courseId,
    student: people.get(r.actorId)!,
    reasons: r.reasons,
    message: r.message,
    status: r.status,
    suggestedBy: r.suggestedById ? (people.get(r.suggestedById) ?? null) : null,
    viaAgent: r.viaAgentId ? (people.get(r.viaAgentId) ?? null) : null,
    decidedBy: r.decidedById ? (people.get(r.decidedById) ?? null) : null,
    decidedAt: r.decidedAt,
    createdAt: r.createdAt,
  }));
}

export async function listNudges(ctx: Ctx, input: { courseId: string; status?: "suggested" | "sent" | "dismissed" }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertTeaches(ctx, access, "courses.read");
  const rows = await ctx.db
    .select()
    .from(courseNudges)
    .where(and(eq(courseNudges.courseId, input.courseId), eq(courseNudges.status, input.status ?? "suggested")))
    .orderBy(desc(courseNudges.createdAt))
    .limit(200);
  return { items: await presentNudges(ctx, rows) };
}

async function sendNudgeNotice(tx: Tx, ctx: Ctx, access: CourseAccess, nudge: NudgeRow) {
  await notify(tx, {
    recipientIds: [nudge.actorId],
    actorId: ctx.viewer.id,
    type: "course.nudge",
    subjectType: "course",
    subjectId: access.space.id,
    spaceId: access.space.id,
    data: { name: access.space.name, message: nudge.message, reasons: nudge.reasons },
  });
}

/**
 * Reminds students who are behind. A person who teaches sends it now (taking over an open suggestion for the same
 * student). An agent TA's reminder is a suggestion that a person sends or dismisses.
 */
export async function nudgeStudents(ctx: Ctx, input: { courseId: string; actorIds: string[]; message?: string | null }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  if (ctx.viewer.kind === "agent") assertAgentTa(ctx, access, "courses.review");
  else assertTeachingPerson(ctx, access, "courses.review");
  const students = await ctx.db
    .select({ actorId: courseEnrollments.actorId })
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, input.courseId), eq(courseEnrollments.role, "student"), inArray(courseEnrollments.actorId, input.actorIds)));
  if (students.length !== new Set(input.actorIds).size) throw new DomainError("BAD_REQUEST", "Every member must be a student of this course", "EVERY_MEMBER_MUST_STUDENT_COURSE");
  const behind = new Map((await behindStudentRows(ctx.db, input.courseId)).map((r) => [r.enrollment.actorId, r.reasons]));
  const message = input.message?.trim() || null;
  const ids = await ctx.db.transaction(async (tx) => {
    const out: string[] = [];
    for (const { actorId } of students) {
      const [open] = await tx.select().from(courseNudges).where(and(eq(courseNudges.courseId, input.courseId), eq(courseNudges.actorId, actorId), eq(courseNudges.status, "suggested")));
      if (ctx.viewer.kind === "agent") {
        if (open) {
          out.push(open.id);
          continue;
        }
        const [row] = await tx
          .insert(courseNudges)
          .values({ courseId: input.courseId, actorId, reasons: behind.get(actorId) ?? [], message, suggestedById: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId })
          .returning();
        await audit(ctx, tx, "courses.nudge_suggested", "course_nudge", row!.id, { courseId: input.courseId, actorId });
        out.push(row!.id);
        continue;
      }
      const decided = { status: "sent" as const, decidedById: ctx.viewer.id, decidedAt: new Date(), message: message ?? open?.message ?? null };
      const [row] = open
        ? await tx.update(courseNudges).set(decided).where(eq(courseNudges.id, open.id)).returning()
        : await tx
            .insert(courseNudges)
            .values({ courseId: input.courseId, actorId, reasons: behind.get(actorId) ?? [], suggestedById: ctx.viewer.id, ...decided })
            .returning();
      await sendNudgeNotice(tx, ctx, access, row!);
      await audit(ctx, tx, "courses.nudge_sent", "course_nudge", row!.id, { courseId: input.courseId, actorId });
      out.push(row!.id);
    }
    return out;
  });
  const rows = await ctx.db.select().from(courseNudges).where(inArray(courseNudges.id, ids));
  return { items: await presentNudges(ctx, rows) };
}

async function decideNudge(ctx: Ctx, nudgeId: string, decision: "sent" | "dismissed", message?: string | null) {
  const [nudge] = await ctx.db
    .select({ n: courseNudges })
    .from(courseNudges)
    .innerJoin(spaces, eq(spaces.id, courseNudges.courseId))
    .where(and(eq(courseNudges.id, nudgeId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!nudge) throw new DomainError("NOT_FOUND", "Reminder not found", "REMINDER_NOT_FOUND");
  const access = await loadReadableCourse(ctx, nudge.n.courseId);
  assertTeachingPerson(ctx, access, "courses.review");
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(courseNudges)
      .set({ status: decision, decidedById: ctx.viewer.id, decidedAt: new Date(), ...(message !== undefined ? { message: message?.trim() || null } : {}) })
      .where(and(eq(courseNudges.id, nudgeId), eq(courseNudges.status, "suggested")))
      .returning();
    if (!updated) throw new DomainError("CONFLICT", "This reminder was already decided", "REMINDER_WAS_ALREADY_DECIDED");
    if (decision === "sent") await sendNudgeNotice(tx, ctx, access, updated);
    await audit(ctx, tx, decision === "sent" ? "courses.nudge_sent" : "courses.nudge_dismissed", "course_nudge", nudgeId, {
      courseId: updated.courseId,
      actorId: updated.actorId,
      suggestedBy: updated.suggestedById,
    });
    return updated;
  });
  return (await presentNudges(ctx, [row]))[0]!;
}

export const sendNudge = (ctx: Ctx, input: { nudgeId: string; message?: string | null }) => decideNudge(ctx, input.nudgeId, "sent", input.message);
export const dismissNudge = (ctx: Ctx, input: { nudgeId: string }) => decideNudge(ctx, input.nudgeId, "dismissed");

/** No new suggestion for a student within this long of the last reminder sent or dismissed. */
const NUDGE_COOLDOWN = 7 * DAY;

/** What a worker pass looks at: every course by default; `courseIds` limits it (tests, one-off runs). */
type WorkerScope = { now?: Date; courseIds?: string[] };

/**
 * Run by the worker: suggests reminders for students who are behind, for people who teach to send or dismiss.
 * Idempotent: one open suggestion per student and course, and none within a week of the last decision.
 */
export async function suggestBehindScheduleNudges(db: Db, { now = new Date(), courseIds }: WorkerScope = {}) {
  const rows = await db
    .select({ id: courses.spaceId })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(and(isNull(spaces.deletedAt), courseIds ? inArray(courses.spaceId, courseIds) : undefined, sql`exists (select 1 from ${courseEnrollments} where ${courseEnrollments.courseId} = ${courses.spaceId} and ${courseEnrollments.role} = 'student')`));
  let suggested = 0;
  for (const { id: courseId } of rows) {
    const behind = await behindStudentRows(db, courseId, now);
    if (!behind.length) continue;
    const recent = await db
      .select({ actorId: courseNudges.actorId })
      .from(courseNudges)
      .where(
        and(
          eq(courseNudges.courseId, courseId),
          or(eq(courseNudges.status, "suggested"), gt(courseNudges.decidedAt, new Date(now.getTime() - NUDGE_COOLDOWN))),
        ),
      );
    const skip = new Set(recent.map((r) => r.actorId));
    const due = behind.filter((b) => !skip.has(b.enrollment.actorId));
    if (!due.length) continue;
    const inserted = await db
      .insert(courseNudges)
      .values(due.map((b) => ({ courseId, actorId: b.enrollment.actorId, reasons: b.reasons })))
      .onConflictDoNothing()
      .returning({ id: courseNudges.id });
    suggested += inserted.length;
  }
  return suggested;
}

/**
 * Run by the worker: reminds students about 24 hours before an assignment is due, once per student, assignment and
 * due date (moving the due date allows a new reminder). Students who handed it in are skipped.
 */
export async function sendAssignmentDueReminders(db: Db, { now = new Date(), courseIds }: WorkerScope = {}) {
  const lessons = await db
    .select({ lesson: courseLessons, space: spaces })
    .from(courseLessons)
    .innerJoin(spaces, eq(spaces.id, courseLessons.courseId))
    .where(and(eq(courseLessons.status, "published"), isNull(spaces.deletedAt), courseIds ? inArray(courseLessons.courseId, courseIds) : undefined, sql`${courseLessons.blocks} @> '[{"type":"assignment"}]'::jsonb`));
  let sent = 0;
  for (const { lesson, space } of lessons) {
    for (const block of assignmentBlocks(lesson.blocks)) {
      if (!block.dueAt) continue;
      const dueAt = new Date(block.dueAt);
      if (dueAt <= now || dueAt.getTime() - now.getTime() > REMINDER_WINDOW) continue;
      const students = await db
        .select({ actorId: courseEnrollments.actorId })
        .from(courseEnrollments)
        .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
        .leftJoin(
          assignmentSubmissions,
          and(eq(assignmentSubmissions.lessonId, lesson.id), eq(assignmentSubmissions.blockId, block.id), eq(assignmentSubmissions.actorId, courseEnrollments.actorId)),
        )
        .leftJoin(
          assignmentReminders,
          and(
            eq(assignmentReminders.lessonId, lesson.id),
            eq(assignmentReminders.blockId, block.id),
            eq(assignmentReminders.actorId, courseEnrollments.actorId),
            eq(assignmentReminders.dueAt, dueAt),
          ),
        )
        .where(
          and(
            eq(courseEnrollments.courseId, lesson.courseId),
            eq(courseEnrollments.role, "student"),
            eq(actors.status, "active"),
            isNull(assignmentReminders.actorId),
            sql`(${assignmentSubmissions.id} is null or ${assignmentSubmissions.status} = 'draft')`,
          ),
        );
      if (!students.length) continue;
      const voice = await courseVoice(db, lesson.courseId, space.communityId);
      if (!voice) continue;
      await db.transaction(async (tx) => {
        const fresh = await tx
          .insert(assignmentReminders)
          .values(students.map((s) => ({ lessonId: lesson.id, blockId: block.id, actorId: s.actorId, dueAt })))
          .onConflictDoNothing()
          .returning({ actorId: assignmentReminders.actorId });
        if (!fresh.length) return;
        await notify(tx, {
          recipientIds: fresh.map((f) => f.actorId),
          actorId: voice,
          type: "assignment.due_soon",
          subjectType: "course_lesson",
          subjectId: lesson.id,
          spaceId: lesson.courseId,
          data: { name: space.name, lessonId: lesson.id, lessonTitle: lesson.title, assignmentTitle: block.title, dueAt: block.dueAt },
        });
        sent += fresh.filter((f) => f.actorId !== voice).length;
      });
    }
  }
  return sent;
}

// --- Certificates: the public verification page --------------------------------------------------

/**
 * A certificate by its public code, for the verification page (no sign-in): names, course, community and date.
 * Certificates of deleted courses are no longer verifiable.
 */
export async function publicCertificate(db: Conn, code: string) {
  const [row] = await db
    .select({ c: courseCertificates })
    .from(courseCertificates)
    .innerJoin(spaces, eq(spaces.id, courseCertificates.courseId))
    .where(and(eq(courseCertificates.code, code.trim().toLowerCase()), isNull(spaces.deletedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Certificate not found", "CERTIFICATE_NOT_FOUND");
  const c = row.c;
  return { code: c.code, recipientName: c.recipientName, courseName: c.courseName, communityName: c.communityName, issuedAt: c.issuedAt };
}

/** The same through the API (agents can verify a certificate a member shares). */
export async function getCertificate(ctx: Ctx, code: string) {
  assertScope(ctx, "courses.read");
  return publicCertificate(ctx.db, code);
}
