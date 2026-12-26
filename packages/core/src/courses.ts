import { and, asc, eq, ilike, inArray, isNotNull, isNull, max, ne, or, sql } from "drizzle-orm";
import { schema, type Conn, type Db } from "@terminus/db";
import { DomainError, type CoursePurchaseOffer, type CoursePurchaseOption, type Ctx } from "./context";
import { savedIds } from "./saved-flags";
import { translate } from "@terminus/i18n/server";
import { communityLanguage } from "./email-language";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { assertScope, findSpace, isStaff, meetsAccessCondition, spaceMembership, viewableSpaceIds, viewerLevel } from "./permissions";
import { createPost } from "./posts";
import { toPlainText, validateRichText } from "./richtext";
import { createSpace } from "./space-admin";
import { assertImporter } from "./imports";
import { removeRunMember } from "./course-runs";
import { lessonVideos, withVideoFacts } from "./videos";

const { actors, courseCertificates, courseEnrollments, courseLessons, courseRuns, courseSections, courses, courseUnlockNotices, lessonProgress, posts, quizAttempts, spaceMembers, spaces } = schema;

type Course = typeof courses.$inferSelect;
type QuizBlock = Extract<schema.LessonBlock, { type: "quiz" }>;
type Section = typeof courseSections.$inferSelect;
type Lesson = typeof courseLessons.$inferSelect;
type Enrollment = typeof courseEnrollments.$inferSelect;
type Space = typeof spaces.$inferSelect;
type CourseRole = Enrollment["role"];
export type LessonBlock = schema.LessonBlock;
export type LessonResource = schema.LessonResource;
/** Blocks and resources as clients send them: ids are optional and filled in by the server. */
type QuizQuestionInput = Omit<schema.QuizQuestion, "id" | "options" | "correctOptionIds" | "acceptedAnswers"> & {
  id?: string;
  options?: { id?: string; text: string }[];
  correctOptionIds?: string[];
  acceptedAnswers?: string[];
};
export type LessonBlockInput = LessonBlock extends infer B
  ? B extends { type: "quiz" }
    ? Omit<B, "id" | "questions"> & { id?: string; questions: QuizQuestionInput[] }
    : B extends { id: string }
      ? Omit<B, "id"> & { id?: string }
      : never
  : never;
export type LessonResourceInput = Omit<LessonResource, "id"> & { id?: string };

const DAY = 86_400_000;
export const MAX_DRIP_DAYS = 999;

/**
 * Why a lesson (or the whole course) is closed to the viewer, for a RestrictedAction:
 * - private / level / time: the course's access rule is not met (ask for a grant, level up, wait);
 * - paid: a paid course the viewer has not bought (or been granted);
 * - drip: its section opens at `unlockAt` (null: N days after enrolling, and they have not enrolled yet);
 * - sequential: the previous lesson `lessonId` must be completed first;
 * - quiz: a gating quiz in the earlier lesson `lessonId` must be passed first.
 */
export type CourseLock =
  | { kind: "private" }
  | { kind: "paid" }
  | { kind: "level"; requiredLevel: number; level: number }
  | { kind: "time"; requiredDays: number; days: number }
  | { kind: "drip"; unlockAt: Date | null; days: number | null }
  | { kind: "sequential"; lessonId: string; lessonTitle: string }
  | { kind: "quiz"; lessonId: string; lessonTitle: string };

// --- Loading and access --------------------------------------------------------------------------

/** The course settings of a course space; spaces made as `course` before they had settings get the defaults. */
async function courseRow(db: Conn, spaceId: string): Promise<Course> {
  const [row] = await db.select().from(courses).where(eq(courses.spaceId, spaceId));
  if (row) return row;
  await db.insert(courses).values({ spaceId }).onConflictDoNothing();
  const [created] = await db.select().from(courses).where(eq(courses.spaceId, spaceId));
  return created!;
}

export async function enrollmentOf(db: Conn, courseId: string, actorId: string) {
  const [row] = await db
    .select()
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.actorId, actorId)));
  return row ?? null;
}

/** Why the course's access rule keeps the viewer out, or null when they may take it. */
async function accessLock(ctx: Ctx, course: Course): Promise<CourseLock | null> {
  // An enrollment the viewer made or was given keeps the course theirs; access-group ones only while the group does.
  if (await meetsAccessCondition(ctx, { kind: "course_owner", courseId: course.spaceId })) return null;
  switch (course.access) {
    case "open":
      return null;
    case "private":
      return { kind: "private" };
    // Bought (a `purchase` enrollment) or granted (any own enrollment, or an access group) passed the check above.
    case "paid":
      return { kind: "paid" };
    case "level": {
      // Agents never earn levels; their API-key scopes and course roles govern what they may do.
      if (ctx.viewer.kind === "agent" || (await meetsAccessCondition(ctx, { kind: "level", min: course.minLevel }))) return null;
      return { kind: "level", requiredLevel: course.minLevel, level: (await viewerLevel(ctx)) ?? 1 };
    }
    case "time": {
      if (ctx.viewer.kind === "agent" || (await meetsAccessCondition(ctx, { kind: "days_since_join", min: course.minDaysSinceJoin }))) return null;
      const [me] = await ctx.db.select({ joinedAt: actors.joinedAt }).from(actors).where(eq(actors.id, ctx.viewer.id));
      return { kind: "time", requiredDays: course.minDaysSinceJoin, days: me ? Math.floor((Date.now() - me.joinedAt.getTime()) / DAY) : 0 };
    }
  }
}

/**
 * What the viewer may do in a course. Seeing it follows its space: secret course spaces are 404 to non-members,
 * private ones show their card and a lock; an enrollment also lets the member see it. Taking it (reading
 * lessons beyond free previews) follows the course's access rule. Community staff, instructors and TAs teach:
 * they see drafts and every lesson unlocked; editing is for staff and instructors (people), and for agents
 * with a TA role and a `courses.write` key, on drafts only.
 */
export async function loadCourse(ctx: Ctx, courseId: string) {
  const space = await findSpace(ctx, courseId);
  if (!space || space.type !== "course") throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
  const [course, membership, enrollment] = await Promise.all([courseRow(ctx.db, space.id), spaceMembership(ctx, space.id), enrollmentOf(ctx.db, space.id, ctx.viewer.id)]);
  const staff = isStaff(ctx);
  // An enrollment that came with an access group lapses with the group (the space membership went with it).
  const ownEnrollment = !!enrollment && enrollment.source !== "access_group";
  const canView = staff || !!membership || ownEnrollment || space.visibility === "open";
  if (!canView && space.visibility !== "private") throw new DomainError("NOT_FOUND", "Course not found", "COURSE_NOT_FOUND");
  const role = enrollment?.role ?? null;
  const teaches = staff || role === "instructor" || role === "ta";
  const lock = !canView ? ({ kind: "private" } as const) : teaches ? null : await accessLock(ctx, course);
  return {
    space,
    course,
    membership,
    enrollment,
    role,
    canView,
    teaches,
    /** Edits the course: community staff and instructors, people only (agents: see `assertCourseEditor`). */
    canEdit: ctx.viewer.kind === "human" && (staff || role === "instructor"),
    /** May take the course (lessons beyond previews, progress). */
    granted: canView && !lock,
    lock,
  };
}

export type CourseAccess = Awaited<ReturnType<typeof loadCourse>>;

/** Reading a course: the space must be visible (private ones answer FORBIDDEN, with their card on `getCourse`). */
export async function loadReadableCourse(ctx: Ctx, courseId: string) {
  const access = await loadCourse(ctx, courseId);
  if (!access.canView) throw new DomainError("FORBIDDEN", "This course is private; ask an admin or instructor for access", "COURSE_PRIVATE_ASK_ADMIN_INSTRUCTOR_ACCESS");
  return access;
}

/**
 * Changing course content. People: community staff and instructors. Agents: an API key naming the action
 * explicitly (a `*` key is not enough) and a TA role in the course (or community staff role); they write drafts,
 * and a person publishes (`humanOnly` actions: publishing, settings, sections, members).
 */
export function assertCourseEditor(ctx: Ctx, access: CourseAccess, action: string, opts: { humanOnly?: boolean } = {}) {
  assertScope(ctx, action, access.space.id);
  if (ctx.viewer.kind === "agent") {
    if (opts.humanOnly) throw new DomainError("FORBIDDEN", "Agents can draft lessons; a person does this", "AGENTS_DRAFT_LESSONS_PERSON_DOES");
    const [ns] = action.split(".");
    const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === `${ns}.*`);
    if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
    if (!access.teaches) throw new DomainError("FORBIDDEN", "Agents need a TA role in this course", "AGENTS_NEED_TA_ROLE_COURSE");
    return;
  }
  if (!access.canEdit) throw new DomainError("FORBIDDEN", "Only instructors and admins can change this course", "INSTRUCTORS_ADMINS_CHANGE_COURSE");
}

/** Instructors and community staff (people) manage who is in the course and their roles. */
export function assertCourseManager(ctx: Ctx, access: CourseAccess, action: string) {
  assertScope(ctx, action, access.space.id);
  if (ctx.viewer.kind !== "human" || !access.canEdit) throw new DomainError("FORBIDDEN", "Only instructors and admins (people) manage course members", "INSTRUCTORS_ADMINS_PEOPLE_MANAGE_COURSE_MEMBERS");
}

// --- Outline: sections, lessons, locks, progress -------------------------------------------------

/** The quiz blocks of a lesson. */
export const quizBlocks = (blocks: LessonBlock[]) => blocks.filter((b): b is QuizBlock => b.type === "quiz");
export const quizKey = (lessonId: string, blockId: string) => `${lessonId}:${blockId}`;

/** Quiz blocks (as `lessonId:blockId`) a member has passed in a course. */
export async function passedQuizzes(db: Conn, courseId: string, actorId: string) {
  const rows = await db
    .selectDistinct({ lessonId: quizAttempts.lessonId, blockId: quizAttempts.blockId })
    .from(quizAttempts)
    .where(and(eq(quizAttempts.courseId, courseId), eq(quizAttempts.actorId, actorId), eq(quizAttempts.passed, true)));
  return new Set(rows.map((r) => quizKey(r.lessonId, r.blockId)));
}

/** A gating quiz of the lesson the member has not passed yet. */
const unpassedGate = (lesson: Lesson, passed: Set<string>) => quizBlocks(lesson.blocks).find((q) => q.gate && !passed.has(quizKey(lesson.id, q.id)));

const videoSeconds = (blocks: LessonBlock[]) => blocks.reduce((sum, b) => sum + (b.type === "video" ? (b.durationSeconds ?? 0) : 0), 0);
const hasVideo = (blocks: LessonBlock[]) => blocks.some((b) => b.type === "video");

/** When a section opens for a member: null when it is not dripped; `pending` when it counts from an enrollment they have not made. */
function sectionUnlockAt(section: Section, anchor: Date | null): Date | "pending" | null {
  if (section.drip === "date") return section.dripAt;
  if (section.drip === "days") {
    const days = section.dripDays ?? 0;
    if (days === 0) return null;
    return anchor ? new Date(anchor.getTime() + days * DAY) : "pending";
  }
  return null;
}

/**
 * The date "N days" drip counts from for this member: their enrollment, their admission to the community, or the
 * start of their run (cohort); members who are in no run count from their enrollment.
 */
async function dripAnchor(db: Conn, course: Course, actorId: string, enrollment: Enrollment | null) {
  if (course.dripFrom === "run_start") return enrollment?.runId ? await runStart(db, enrollment.runId) : (enrollment?.enrolledAt ?? null);
  if (course.dripFrom === "enrollment") return enrollment?.enrolledAt ?? null;
  const [me] = await db.select({ joinedAt: actors.joinedAt }).from(actors).where(eq(actors.id, actorId));
  return me?.joinedAt ?? null;
}

async function runStart(db: Conn, runId: string) {
  const [run] = await db.select({ startsAt: courseRuns.startsAt }).from(courseRuns).where(eq(courseRuns.id, runId));
  return run?.startsAt ?? null;
}

/**
 * The course as the viewer sees it: sections in order, the lessons they may know about (drafts only for those
 * who teach) with each one's completion and lock, and their progress over published lessons.
 * Free-preview lessons are never locked. Teachers, and members an admin released everything for, see no locks.
 * A gating quiz locks the lessons after its lesson until it is passed (whether or not the course is sequential).
 */
export async function outline(ctx: Ctx, access: CourseAccess) {
  const { course, enrollment } = access;
  const [sections, lessons, progress, passed] = await Promise.all([
    ctx.db.select().from(courseSections).where(eq(courseSections.courseId, course.spaceId)).orderBy(asc(courseSections.position), asc(courseSections.createdAt)),
    ctx.db
      .select()
      .from(courseLessons)
      .where(and(eq(courseLessons.courseId, course.spaceId), access.teaches ? undefined : eq(courseLessons.status, "published")))
      .orderBy(asc(courseLessons.position), asc(courseLessons.createdAt)),
    ctx.db.select().from(lessonProgress).where(and(eq(lessonProgress.courseId, course.spaceId), eq(lessonProgress.actorId, ctx.viewer.id))),
    passedQuizzes(ctx.db, course.spaceId, ctx.viewer.id),
  ]);
  const done = new Map(progress.map((p) => [p.lessonId, p]));
  const anchor = await dripAnchor(ctx.db, course, ctx.viewer.id, enrollment);
  const now = Date.now();
  const free = access.teaches || !!enrollment?.unlockAll;
  // Lessons in reading order: by section, then by position within it.
  let blocking: Lesson | null = null;
  let gating: Lesson | null = null;
  const outlineSections = sections.map((section) => {
    const unlockAt = sectionUnlockAt(section, anchor);
    const dripLocked = !free && (unlockAt === "pending" || (unlockAt !== null && unlockAt.getTime() > now));
    const items = lessons
      .filter((l) => l.sectionId === section.id)
      .map((lesson) => {
        const completedAt = done.get(lesson.id)?.completedAt ?? null;
        let lock: CourseLock | null = null;
        if (!free && !lesson.isPreview) {
          if (access.lock) lock = access.lock;
          else if (dripLocked) lock = { kind: "drip", unlockAt: unlockAt === "pending" ? null : unlockAt, days: section.drip === "days" ? section.dripDays : null };
          else if (gating) lock = { kind: "quiz", lessonId: gating.id, lessonTitle: gating.title };
          else if (access.course.sequential && blocking) lock = { kind: "sequential", lessonId: blocking.id, lessonTitle: blocking.title };
        }
        if (lesson.status === "published" && !free && !gating && unpassedGate(lesson, passed)) gating = lesson;
        // In a sequential course every published lesson has to be completed before the next one opens.
        if (lesson.status === "published" && !completedAt && !blocking) blocking = lesson;
        return { lesson, completedAt, watchedPercent: done.get(lesson.id)?.watchedPercent ?? 0, lock };
      });
    return { section, unlockAt: unlockAt === "pending" ? null : unlockAt, locked: dripLocked, items };
  });
  const published = outlineSections.flatMap((s) => s.items).filter((i) => i.lesson.status === "published");
  const completed = published.filter((i) => i.completedAt).length;
  return {
    sections: outlineSections,
    passed,
    progress: { completed, total: published.length, percent: published.length ? Math.round((completed / published.length) * 100) : 0 },
  };
}

export type Outline = Awaited<ReturnType<typeof outline>>;
export type OutlineItem = Outline["sections"][number]["items"][number];

const lessonSummary = ({ lesson, completedAt, lock }: OutlineItem) => ({
  id: lesson.id,
  sectionId: lesson.sectionId,
  title: lesson.title,
  position: lesson.position,
  status: lesson.status,
  isPreview: lesson.isPreview,
  hasVideo: hasVideo(lesson.blocks),
  durationSeconds: lesson.durationSeconds ?? (videoSeconds(lesson.blocks) || null),
  thumbnailUrl: lesson.thumbnailUrl,
  publishedAt: lesson.publishedAt,
  completed: !!completedAt,
  completedAt,
  lock,
});

/** The first lesson to go on with: the first open one not completed yet (published only). */
function nextOpenLesson(o: Outline, after?: string) {
  const items = o.sections.flatMap((s) => s.items).filter((i) => i.lesson.status === "published");
  const start = after ? items.findIndex((i) => i.lesson.id === after) + 1 : 0;
  return items.slice(start).find((i) => !i.completedAt && !i.lock)?.lesson.id ?? null;
}

const settingsOf = (c: Course) => ({
  issueCertificates: c.issueCertificates,
  access: c.access,
  minLevel: c.minLevel,
  minDaysSinceJoin: c.minDaysSinceJoin,
  sequential: c.sequential,
  requireWatch: c.requireWatch,
  watchThreshold: c.watchThreshold,
  dripFrom: c.dripFrom,
  notifyOnUnlock: c.notifyOnUnlock,
});

const enrollmentOut = (e: Enrollment | null) =>
  e ? { role: e.role, source: e.source, runId: e.runId, unlockAll: e.unlockAll, enrolledAt: e.enrolledAt, completedAt: e.completedAt, lastLessonId: e.lastLessonId } : null;

async function studentCount(db: Conn, courseId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.role, "student")));
  return row?.n ?? 0;
}

/** The sales-page fields of a course, for those who see the course (the public page has its own projection). */
export const salesPageOf = (c: Course) => ({
  publicSalesPage: c.publicSalesPage,
  subtitle: c.subtitle,
  previewVideoUrl: c.previewVideoUrl,
  outcomes: c.outcomes,
  instructorBio: c.instructorBio,
  faq: c.faq,
});

/**
 * Buying state of paid courses for the viewer (null for other courses): the offer comes from the payment module
 * (`ctx.coursePurchase`); without one a paid course has no price and cannot be bought.
 */
async function purchaseStates(ctx: Ctx, rows: { course: Course; granted: boolean }[]) {
  const paid = rows.filter((r) => r.course.access === "paid");
  const offers = paid.length && ctx.coursePurchase ? await ctx.coursePurchase(ctx.db, { communityId: ctx.viewer.communityId, courseIds: paid.map((r) => r.course.spaceId) }) : new Map<string, CoursePurchaseOffer>();
  const out = new Map<string, { priceDisplay: string | null; amount: number | null; currency: string | null; purchasable: boolean; owned: boolean; options: CoursePurchaseOption[] } | null>();
  for (const r of rows) {
    if (r.course.access !== "paid") {
      out.set(r.course.spaceId, null);
      continue;
    }
    const offer = offers.get(r.course.spaceId);
    out.set(r.course.spaceId, {
      priceDisplay: offer?.priceDisplay ?? null,
      amount: offer?.amount ?? null,
      currency: offer?.currency ?? null,
      purchasable: !!offer?.purchasable && !r.granted && ctx.viewer.kind === "human",
      owned: r.granted,
      options: offer?.options ?? (offer ? [{ planId: null, interval: "one_time", amount: offer.amount, currency: offer.currency, priceDisplay: offer.priceDisplay }] : []),
    });
  }
  return out;
}

const courseInfo = (space: Space, course: Course) => ({
  id: space.id,
  slug: course.slug,
  name: space.name,
  emoji: space.emoji,
  description: space.description,
  coverUrl: course.coverUrl,
  visibility: space.visibility,
  acceptsJoinRequests: space.acceptsJoinRequests,
  settings: settingsOf(course),
});

/**
 * A course's page: its settings, the viewer's enrollment and role, progress, and the outline with locks. For
 * non-members of a private course space only the card and the lock (no outline); secret ones are 404.
 */
export async function getCourse(ctx: Ctx, courseId: string) {
  assertScope(ctx, "courses.read", courseId);
  const access = await loadCourse(ctx, courseId);
  const o = access.canView ? await outline(ctx, access) : null;
  const purchase = (await purchaseStates(ctx, [{ course: access.course, granted: access.granted }])).get(access.space.id) ?? null;
  return {
    ...courseInfo(access.space, access.course),
    canView: access.canView,
    purchase,
    salesPage: salesPageOf(access.course),
    canEdit: access.canEdit,
    teaches: access.teaches,
    role: access.role,
    enrollment: enrollmentOut(access.enrollment),
    granted: access.granted,
    lock: access.lock,
    progress: o?.progress ?? { completed: 0, total: 0, percent: 0 },
    nextLessonId: o ? nextOpenLesson(o) : null,
    studentCount: await studentCount(ctx.db, access.space.id),
    certificate: await certificateOf(ctx.db, access.space.id, ctx.viewer.id),
    sections: (o?.sections ?? []).map((s) => ({
      id: s.section.id,
      title: s.section.title,
      position: s.section.position,
      drip: s.section.drip,
      dripDays: s.section.dripDays,
      dripAt: s.section.dripAt,
      /** For the viewer: when it opens (dripped sections), and whether it is still closed. */
      unlockAt: s.unlockAt,
      locked: s.locked,
      lessons: s.items.map(lessonSummary),
    })),
  };
}

/** The course catalog: courses the viewer can see (secret ones only for their members), with their own progress. `mine`: enrolled ones. */
export async function listCourses(ctx: Ctx, input: { filter?: "all" | "mine" } = {}) {
  assertScope(ctx, "courses.read");
  const rows = await ctx.db
    .select()
    .from(spaces)
    .where(and(eq(spaces.communityId, ctx.viewer.communityId), eq(spaces.type, "course"), isNull(spaces.deletedAt)))
    .orderBy(asc(spaces.position), asc(spaces.createdAt));
  const scoped = ctx.viewer.scopes?.spaceIds;
  const items = [];
  for (const space of rows) {
    if (scoped && !scoped.includes(space.id)) continue;
    const access = await loadCourse(ctx, space.id).catch((e) => {
      if (e instanceof DomainError && e.code === "NOT_FOUND") return null;
      throw e;
    });
    if (!access) continue;
    if (input.filter === "mine" && !access.enrollment) continue;
    const o = access.canView ? await outline(ctx, access) : null;
    items.push({
      ...courseInfo(space, access.course),
      canView: access.canView,
      purchase: (await purchaseStates(ctx, [{ course: access.course, granted: access.granted }])).get(space.id) ?? null,
      role: access.role,
      enrolled: !!access.enrollment,
      granted: access.granted,
      lock: access.lock,
      lessonCount: o?.progress.total ?? 0,
      progress: o?.progress ?? { completed: 0, total: 0, percent: 0 },
      nextLessonId: o ? nextOpenLesson(o) : null,
      studentCount: await studentCount(ctx.db, space.id),
    });
  }
  return { items };
}

// --- Lessons: reading and progress ---------------------------------------------------------------

export async function lessonRow(ctx: Ctx, lessonId: string) {
  const [row] = await ctx.db
    .select({ lesson: courseLessons })
    .from(courseLessons)
    .innerJoin(spaces, eq(spaces.id, courseLessons.courseId))
    .where(and(eq(courseLessons.id, lessonId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!row) throw new DomainError("NOT_FOUND", "Lesson not found", "LESSON_NOT_FOUND");
  return row.lesson;
}

/** A lesson the viewer may know about, with its place in their outline. Drafts are 404 to students. */
export async function loadLesson(ctx: Ctx, lessonId: string, action: string) {
  const row = await lessonRow(ctx, lessonId);
  assertScope(ctx, action, row.courseId);
  const access = await loadReadableCourse(ctx, row.courseId);
  if (row.status === "draft" && !access.teaches) throw new DomainError("NOT_FOUND", "Lesson not found", "LESSON_NOT_FOUND");
  const o = await outline(ctx, access);
  const items = o.sections.flatMap((s) => s.items);
  const index = items.findIndex((i) => i.lesson.id === lessonId);
  return { access, outline: o, item: items[index]!, items, index };
}

/** The bound discussion post, when the viewer can read its space (it keeps its own space's access). */
async function readableDiscussion(ctx: Ctx, postId: string | null) {
  if (!postId) return null;
  const [post] = await ctx.db
    .select({ id: posts.id, spaceId: posts.spaceId })
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.status, "published"), isNull(posts.deletedAt)));
  if (!post) return null;
  return (await viewableSpaceIds(ctx, [post.spaceId])).has(post.spaceId) ? post.id : null;
}

/**
 * A lesson page. Locked lessons come back without their content and with the reason (a RestrictedAction):
 * the course's access rule, drip (when it opens) or the sequence (which lesson to finish first).
 * Free previews are open to every member who can see the course.
 */
export async function getLesson(ctx: Ctx, lessonId: string) {
  const { access, outline: o, item, items, index } = await loadLesson(ctx, lessonId, "courses.read");
  const { lesson, lock } = item;
  // Paid content is refused outright (403 COURSE_LOCK_PAID with the course id, for the buy button), not sent as a locked card: free previews stay open.
  if (lock?.kind === "paid") throw new DomainError("FORBIDDEN", lockError(lock).message, "COURSE_LOCK_PAID", { courseId: lesson.courseId });
  const neighbours = items.filter((i) => i.lesson.status === "published" || access.teaches);
  const at = neighbours.findIndex((i) => i.lesson.id === lessonId);
  void index;
  return {
    ...lessonSummary(item),
    courseId: lesson.courseId,
    courseName: access.space.name,
    blocks: lock ? null : access.teaches ? lesson.blocks : studentBlocks(lesson.blocks),
    resources: lock ? null : lesson.resources,
    discussionPostId: lock ? null : await readableDiscussion(ctx, lesson.discussionPostId),
    watchedPercent: item.watchedPercent,
    bookmarked: (await savedIds(ctx, "lesson", [lessonId])).has(lessonId),
    prevLessonId: neighbours[at - 1]?.lesson.id ?? null,
    nextLessonId: neighbours[at + 1]?.lesson.id ?? null,
    /** Can mark it complete: an open, published lesson of a course the viewer may take. */
    canComplete: !lock && lesson.status === "published" && access.granted,
    /** The course requires watching this lesson's video up to `watchThreshold` percent before completing it. */
    watchRequired: access.course.requireWatch && hasVideo(lesson.blocks) ? access.course.watchThreshold : null,
    progress: o.progress,
    canEdit: access.canEdit,
    teaches: access.teaches,
    quizzes: lock ? [] : await quizStates(ctx.db, lesson, ctx.viewer.id),
    /** Hosted videos the blocks show and their state; play them through `videoPlayback`. */
    videos: lock ? [] : await lessonVideos(ctx.db, lesson.courseId, lesson.blocks),
  };
}

/** Quiz blocks as students get them: questions without right answers or explanations. */
export function studentBlocks(blocks: LessonBlock[]): LessonBlock[] {
  return blocks.map((b) => (b.type === "quiz" ? { ...b, questions: b.questions.map(({ correctOptionIds: _c, acceptedAnswers: _a, explanation: _e, ...q }) => q as schema.QuizQuestion) } : b));
}

/** A member's attempts, best score and pass for each quiz block of a lesson. */
export async function quizStates(db: Conn, lesson: Lesson, actorId: string) {
  const quizzes = quizBlocks(lesson.blocks);
  if (!quizzes.length) return [];
  const attempts = await db
    .select({ blockId: quizAttempts.blockId, score: quizAttempts.score, passed: quizAttempts.passed })
    .from(quizAttempts)
    .where(and(eq(quizAttempts.lessonId, lesson.id), eq(quizAttempts.actorId, actorId)));
  return quizzes.map((q) => {
    const mine = attempts.filter((a) => a.blockId === q.id);
    return {
      blockId: q.id,
      attempts: mine.length,
      attemptsLeft: q.maxAttempts ? Math.max(0, q.maxAttempts - mine.length) : null,
      bestScore: mine.length ? Math.max(...mine.map((a) => a.score)) : null,
      passed: mine.some((a) => a.passed),
      passPercent: q.passPercent,
      gate: q.gate,
    };
  });
}

// --- Certificates --------------------------------------------------------------------------------

export async function certificateOf(db: Conn, courseId: string, actorId: string) {
  const [row] = await db
    .select({ code: courseCertificates.code, issuedAt: courseCertificates.issuedAt })
    .from(courseCertificates)
    .where(and(eq(courseCertificates.courseId, courseId), eq(courseCertificates.actorId, actorId)));
  return row ?? null;
}

/** Who course notices come from: the first instructor, else a community admin. */
export async function courseVoice(db: Conn, courseId: string, communityId: string) {
  const [instructor] = await db
    .select({ id: courseEnrollments.actorId })
    .from(courseEnrollments)
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.role, "instructor")))
    .orderBy(asc(courseEnrollments.enrolledAt))
    .limit(1);
  if (instructor) return instructor.id;
  const [admin] = await db.select({ id: actors.id }).from(actors).where(and(eq(actors.communityId, communityId), eq(actors.role, "admin"))).limit(1);
  return admin?.id ?? null;
}

/** A short public code: 12 characters without look-alikes. */
function certificateCode() {
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

/**
 * Issues the member's certificate once they have earned it: the course issues certificates, every published lesson
 * is complete (the enrollment's completion) and every quiz in a published lesson is passed. Kept once issued.
 */
export async function issueCertificateIfEarned(tx: Tx, courseId: string, actorId: string) {
  const [row] = await tx
    .select({ course: courses, space: spaces, enrollment: courseEnrollments, name: actors.displayName, communityName: schema.communities.name })
    .from(courseEnrollments)
    .innerJoin(courses, eq(courses.spaceId, courseEnrollments.courseId))
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
    .innerJoin(schema.communities, eq(schema.communities.id, spaces.communityId))
    .where(and(eq(courseEnrollments.courseId, courseId), eq(courseEnrollments.actorId, actorId)));
  if (!row || !row.course.issueCertificates || !row.enrollment.completedAt || row.enrollment.role !== "student") return null;
  const existing = await certificateOf(tx, courseId, actorId);
  if (existing) return existing;
  const published = await tx.select().from(courseLessons).where(and(eq(courseLessons.courseId, courseId), eq(courseLessons.status, "published")));
  const passed = await passedQuizzes(tx, courseId, actorId);
  if (published.some((l) => quizBlocks(l.blocks).some((q) => !passed.has(quizKey(l.id, q.id))))) return null;
  const [cert] = await tx
    .insert(courseCertificates)
    .values({ code: certificateCode(), courseId, actorId, recipientName: row.name, courseName: row.space.name, communityName: row.communityName })
    .onConflictDoNothing()
    .returning();
  if (!cert) return certificateOf(tx, courseId, actorId);
  const voice = await courseVoice(tx, courseId, row.space.communityId);
  if (voice) {
    await notify(tx, {
      recipientIds: [actorId],
      actorId: voice,
      type: "course.certificate_issued",
      subjectType: "course",
      subjectId: courseId,
      spaceId: courseId,
      data: { name: row.space.name, code: cert.code },
    });
  }
  await tx.insert(schema.outboxEvents).values({ type: "courses.certificate_issued", payload: { courseId, actorId, code: cert.code, communityId: row.space.communityId } });
  return { code: cert.code, issuedAt: cert.issuedAt };
}

/**
 * Enrolls the viewer: on first progress, or when they press "Start learning". A member who has the course only
 * through an access group is recorded as `access_group` under every access rule, so the enrollment lapses with the
 * group (a refund or an ended subscription). An own grant (`purchase`, `manual`, `import`, `run`) is never
 * downgraded, and a plain `self` enrollment left by an older build is upgraded: it is not a grant of their own.
 */
export async function ensureEnrollment(ctx: Ctx, tx: Tx, access: CourseAccess) {
  const own = (source: Enrollment["source"] | undefined) => !!source && source !== "access_group" && source !== "self";
  const throughGroup = access.membership?.source === "access_group" && !own(access.enrollment?.source);
  if (access.enrollment) {
    if (!throughGroup || access.enrollment.source === "access_group") return access.enrollment;
    const [row] = await tx
      .update(courseEnrollments)
      .set({ source: "access_group" })
      .where(and(eq(courseEnrollments.courseId, access.space.id), eq(courseEnrollments.actorId, ctx.viewer.id)))
      .returning();
    return row ?? access.enrollment;
  }
  const source = throughGroup ? "access_group" : "self";
  const [row] = await tx.insert(courseEnrollments).values({ courseId: access.space.id, actorId: ctx.viewer.id, source }).onConflictDoNothing().returning();
  if (row) await audit(ctx, tx, "courses.enroll", "course", access.space.id, { source });
  return row ?? (await enrollmentOf(tx, access.space.id, ctx.viewer.id))!;
}

/** Start a course the viewer may take. Private courses need a grant first. */
export async function enrollCourse(ctx: Ctx, courseId: string) {
  assertScope(ctx, "courses.enroll", courseId);
  const access = await loadReadableCourse(ctx, courseId);
  if (!access.granted) throw lockError(access.lock!);
  await ctx.db.transaction((tx) => ensureEnrollment(ctx, tx, access));
  return getCourse(ctx, courseId);
}

/** A lock as an API error: the English message, and the reason and params the apps translate. */
export function lockError(lock: CourseLock) {
  const message = lockMessage(lock);
  switch (lock.kind) {
    case "private":
      return new DomainError("FORBIDDEN", message, "COURSE_LOCK_PRIVATE");
    case "paid":
      return new DomainError("FORBIDDEN", message, "COURSE_LOCK_PAID");
    case "level":
      return new DomainError("FORBIDDEN", message, "COURSE_LOCK_LEVEL", { level: lock.requiredLevel });
    case "time":
      return new DomainError("FORBIDDEN", message, "COURSE_LOCK_TIME", { days: lock.requiredDays });
    case "drip":
      return lock.unlockAt
        ? new DomainError("FORBIDDEN", message, "LESSON_LOCK_DRIP_DATE", { date: lock.unlockAt.toISOString() })
        : new DomainError("FORBIDDEN", message, "LESSON_LOCK_DRIP_DAYS", { days: lock.days ?? 0 });
    case "sequential":
      return new DomainError("FORBIDDEN", message, "LESSON_LOCK_SEQUENTIAL", { lesson: lock.lessonTitle });
    case "quiz":
      return new DomainError("FORBIDDEN", message, "LESSON_LOCK_QUIZ", { lesson: lock.lessonTitle });
  }
}

export function lockMessage(lock: CourseLock) {
  switch (lock.kind) {
    case "private":
      return "This course is private; ask an instructor or admin for access";
    case "paid":
      return "Buy this course to take it";
    case "level":
      return `This course unlocks at level ${lock.requiredLevel}`;
    case "time":
      return `This course opens after ${lock.requiredDays} days in the community`;
    case "drip":
      return lock.unlockAt ? `This lesson opens on ${lock.unlockAt.toISOString()}` : `This lesson opens ${lock.days} days after you start the course`;
    case "sequential":
      return `Complete "${lock.lessonTitle}" first`;
    case "quiz":
      return `Pass the quiz in "${lock.lessonTitle}" first`;
  }
}

export function assertCanProgress(access: CourseAccess, item: OutlineItem) {
  if (item.lesson.status !== "published") throw new DomainError("BAD_REQUEST", "Draft lessons cannot be completed", "DRAFT_LESSONS_CANNOT_COMPLETED");
  if (item.lock) throw lockError(item.lock);
  if (!access.granted) throw lockError(access.lock ?? { kind: "private" });
}

/**
 * Marks the lesson complete inside a transaction; keeps the enrollment's place and completion in step, and issues
 * the certificate when the course is complete.
 */
export async function markComplete(ctx: Ctx, tx: Tx, access: CourseAccess, item: OutlineItem, total: number, completedBefore: number) {
  const enrollment = await ensureEnrollment(ctx, tx, access);
  const now = new Date();
  await tx
    .insert(lessonProgress)
    .values({ lessonId: item.lesson.id, actorId: ctx.viewer.id, courseId: access.space.id, completedAt: now })
    .onConflictDoUpdate({ target: [lessonProgress.lessonId, lessonProgress.actorId], set: { completedAt: now } });
  const allDone = completedBefore + 1 >= total;
  await tx
    .update(courseEnrollments)
    .set({ lastLessonId: item.lesson.id, lastActivityAt: now, completedAt: allDone ? (enrollment.completedAt ?? now) : null })
    .where(and(eq(courseEnrollments.courseId, access.space.id), eq(courseEnrollments.actorId, ctx.viewer.id)));
  await audit(ctx, tx, "courses.lesson_complete", "course_lesson", item.lesson.id, { courseId: access.space.id, courseCompleted: allDone });
  if (allDone) await issueCertificateIfEarned(tx, access.space.id, ctx.viewer.id);
}

/** A lesson with a gating quiz is completed once the quiz is passed. */
function assertGatePassed(o: Outline, item: OutlineItem) {
  const gate = unpassedGate(item.lesson, o.passed);
  if (gate) throw new DomainError("FORBIDDEN", "Pass this lesson's quiz first", "PASS_LESSONS_QUIZ");
}

/** "Complete and continue": completes the lesson and says which one comes next. With the watch rule on, the video must have been watched far enough. */
export async function completeLesson(ctx: Ctx, lessonId: string) {
  const { access, outline: o, item } = await loadLesson(ctx, lessonId, "courses.progress");
  assertCanProgress(access, item);
  if (!item.completedAt) {
    if (access.course.requireWatch && hasVideo(item.lesson.blocks) && item.watchedPercent < access.course.watchThreshold) {
      throw new DomainError("FORBIDDEN", `Watch at least ${access.course.watchThreshold}% of the video first`, "WATCH_VIDEO_FIRST", {
      percent: access.course.watchThreshold,
    });
    }
    assertGatePassed(o, item);
    await ctx.db.transaction((tx) => markComplete(ctx, tx, access, item, o.progress.total, o.progress.completed));
  }
  return progressResult(ctx, lessonId, access.space.id);
}

export async function progressResult(ctx: Ctx, lessonId: string, courseId: string) {
  const access = await loadCourse(ctx, courseId);
  const o = await outline(ctx, access);
  const item = o.sections.flatMap((s) => s.items).find((i) => i.lesson.id === lessonId)!;
  return {
    lessonId,
    completed: !!item.completedAt,
    watchedPercent: item.watchedPercent,
    progress: o.progress,
    nextLessonId: nextOpenLesson(o, lessonId),
    courseCompleted: !!access.enrollment?.completedAt,
  };
}

/** Students can take a completion back. */
export async function uncompleteLesson(ctx: Ctx, lessonId: string) {
  const { access, item } = await loadLesson(ctx, lessonId, "courses.progress");
  if (item.completedAt) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(lessonProgress).set({ completedAt: null }).where(and(eq(lessonProgress.lessonId, lessonId), eq(lessonProgress.actorId, ctx.viewer.id)));
      await tx
        .update(courseEnrollments)
        .set({ completedAt: null, lastActivityAt: new Date() })
        .where(and(eq(courseEnrollments.courseId, access.space.id), eq(courseEnrollments.actorId, ctx.viewer.id)));
      await audit(ctx, tx, "courses.lesson_uncomplete", "course_lesson", lessonId, { courseId: access.space.id });
    });
  }
  return progressResult(ctx, lessonId, access.space.id);
}

/**
 * The player reports how far the video has been watched (the highest percentage is kept) and when it ended.
 * The end completes the lesson automatically, unless the course's watch rule is on and not met yet.
 */
export async function reportLessonWatch(ctx: Ctx, input: { lessonId: string; percent: number; ended?: boolean; durationSeconds?: number }) {
  const { access, outline: o, item } = await loadLesson(ctx, input.lessonId, "courses.progress");
  assertCanProgress(access, item);
  const percent = Math.max(item.watchedPercent, Math.min(100, Math.max(0, Math.round(input.percent))));
  const meetsRule = !access.course.requireWatch || percent >= access.course.watchThreshold;
  await fillVideoDuration(ctx, item.lesson, input.durationSeconds);
  await ctx.db.transaction(async (tx) => {
    if (percent > item.watchedPercent) {
      await ensureEnrollment(ctx, tx, access);
      await tx
        .insert(lessonProgress)
        .values({ lessonId: item.lesson.id, actorId: ctx.viewer.id, courseId: access.space.id, watchedPercent: percent })
        .onConflictDoUpdate({ target: [lessonProgress.lessonId, lessonProgress.actorId], set: { watchedPercent: percent } });
    }
    if (input.ended && !item.completedAt && meetsRule && !unpassedGate(item.lesson, o.passed)) await markComplete(ctx, tx, access, item, o.progress.total, o.progress.completed);
  });
  return progressResult(ctx, input.lessonId, access.space.id);
}

/**
 * The player knows a video file's length; editors often leave it empty. When the lesson has exactly one video block,
 * with no duration on it or on the lesson, the first report fills it in (only then, so a student can never change
 * a duration someone set). Not audited: it records a fact about the file, not an edit.
 */
async function fillVideoDuration(ctx: Ctx, lesson: typeof courseLessons.$inferSelect, reported: number | undefined) {
  if (reported === undefined || lesson.durationSeconds !== null) return;
  const seconds = Math.round(reported);
  if (!(seconds > 0 && seconds <= 100_000)) return;
  const videos = lesson.blocks.filter((b) => b.type === "video");
  if (videos.length !== 1 || videos[0]!.type !== "video" || videos[0]!.durationSeconds) return;
  const blockId = videos[0]!.id;
  const blocks = lesson.blocks.map((b) => (b.id === blockId && b.type === "video" ? { ...b, durationSeconds: seconds } : b));
  // Compare-and-set on the stored blocks: an edit or another report in between wins.
  await ctx.db
    .update(courseLessons)
    .set({ blocks })
    .where(and(eq(courseLessons.id, lesson.id), isNull(courseLessons.durationSeconds), sql`${courseLessons.blocks} = ${JSON.stringify(lesson.blocks)}::jsonb`));
}

// --- Search --------------------------------------------------------------------------------------

/**
 * Of the given courses, the lessons the viewer can open: courses they can see (and their API key names), lessons
 * published (drafts for those who teach) and not locked for them (access rule, drip, sequence, quiz gate).
 * Search and Ask show and cite only these.
 */
export async function openLessons(ctx: Ctx, courseIds: string[]) {
  const open = new Map<string, { courseId: string; courseName: string }>();
  for (const courseId of new Set(courseIds)) {
    if (ctx.viewer.scopes?.spaceIds && !ctx.viewer.scopes.spaceIds.includes(courseId)) continue;
    const access = await loadCourse(ctx, courseId).catch(() => null);
    if (!access?.canView) continue;
    const o = await outline(ctx, access);
    for (const item of o.sections.flatMap((s) => s.items)) {
      if (!item.lock) open.set(item.lesson.id, { courseId, courseName: access.space.name });
    }
  }
  return open;
}

/**
 * Full-text search over lesson titles, text and video transcripts, in courses the viewer can see, returning only
 * lessons they may open (never locked or draft ones, except for those who teach).
 */
export async function searchLessons(ctx: Ctx, input: { q: string; courseId?: string; limit: number; offset?: number }) {
  assertScope(ctx, "courses.read", input.courseId);
  const q = input.q.trim();
  if (!q) return { items: [] };
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const rows = await ctx.db
    .select({ lesson: courseLessons })
    .from(courseLessons)
    .innerJoin(spaces, eq(spaces.id, courseLessons.courseId))
    .where(
      and(
        eq(spaces.communityId, ctx.viewer.communityId),
        isNull(spaces.deletedAt),
        input.courseId ? eq(courseLessons.courseId, input.courseId) : undefined,
        or(
          sql`to_tsvector('simple', ${courseLessons.title} || ' ' || ${courseLessons.bodyText}) @@ plainto_tsquery('simple', ${q})`,
          ilike(courseLessons.title, like),
          ilike(courseLessons.bodyText, like),
        ),
      ),
    )
    .limit(200);
  const byCourse = new Map<string, Lesson[]>();
  for (const { lesson } of rows) byCourse.set(lesson.courseId, [...(byCourse.get(lesson.courseId) ?? []), lesson]);
  const open = await openLessons(ctx, [...byCourse.keys()]);
  const items = [];
  for (const [courseId, lessons] of byCourse) {
    for (const lesson of lessons) {
      const where = open.get(lesson.id);
      if (!where) continue;
      const at = lesson.bodyText.toLowerCase().indexOf(q.toLowerCase());
      items.push({
        lessonId: lesson.id,
        courseId,
        courseName: where.courseName,
        title: lesson.title,
        snippet: at < 0 ? lesson.bodyText.slice(0, 160) : lesson.bodyText.slice(Math.max(0, at - 60), at + 100),
      });
    }
  }
  return { items: items.slice(input.offset ?? 0, (input.offset ?? 0) + input.limit) };
}

// --- Building the course -------------------------------------------------------------------------

type SettingsInput = Partial<ReturnType<typeof settingsOf>> & { coverUrl?: string | null } & SalesPageInput;
type SalesPageInput = Partial<ReturnType<typeof salesPageOf>> & { slug?: string };

const COURSE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Serializes slug changes within a community (inside the caller's transaction). */
const lockCourseSlugs = (tx: Tx, communityId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('terminus.course-slug'), hashtext(${communityId}))`);

async function courseSlugTaken(tx: Tx, communityId: string, slug: string, exceptCourseId?: string) {
  const [row] = await tx
    .select({ id: courses.spaceId })
    .from(courses)
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(and(eq(spaces.communityId, communityId), eq(courses.slug, slug), exceptCourseId ? ne(courses.spaceId, exceptCourseId) : undefined))
    .limit(1);
  return !!row;
}

/** A course's sales-page slug must be URL-safe and unique within its community. */
async function assertCourseSlug(tx: Tx, communityId: string, slug: string, exceptCourseId?: string) {
  if (!COURSE_SLUG.test(slug) || slug.length > 80) throw new DomainError("BAD_REQUEST", "Use lowercase letters, digits and single hyphens for the course link");
  await lockCourseSlugs(tx, communityId);
  if (await courseSlugTaken(tx, communityId, slug, exceptCourseId)) throw new DomainError("CONFLICT", `Another course already uses "${slug}"`, "COURSE_SLUG_TAKEN", { slug });
}

/** A new course's slug: its space's slug when that is URL-safe and free, else one made from its id. */
async function defaultCourseSlug(tx: Tx, communityId: string, space: { id: string; slug: string }) {
  await lockCourseSlugs(tx, communityId);
  const candidate = space.slug.toLowerCase();
  if (COURSE_SLUG.test(candidate) && candidate.length <= 80 && !(await courseSlugTaken(tx, communityId, candidate))) return candidate;
  return `course-${space.id.replaceAll("-", "").slice(-12)}`;
}

function checkSettings(s: SettingsInput) {
  if (s.minLevel !== undefined && (s.minLevel < 1 || s.minLevel > 9)) throw new DomainError("BAD_REQUEST", "Levels go from 1 to 9", "LEVELS_GO_FROM_1_9");
  if (s.minDaysSinceJoin !== undefined && (s.minDaysSinceJoin < 0 || s.minDaysSinceJoin > MAX_DRIP_DAYS)) throw new DomainError("BAD_REQUEST", `Days go from 0 to ${MAX_DRIP_DAYS}`, "DRIP_DAYS_RANGE", { max: MAX_DRIP_DAYS });
  if (s.watchThreshold !== undefined && (s.watchThreshold < 1 || s.watchThreshold > 100)) throw new DomainError("BAD_REQUEST", "The watch threshold is a percentage", "WATCH_THRESHOLD_PERCENTAGE");
}

/** Creates a course: a `course` space (admins) and its settings; a person creating it becomes its instructor. */
export async function createCourse(
  ctx: Ctx,
  input: { name: string; description?: string | null; emoji?: string | null; visibility: "open" | "private" | "secret"; groupId?: string | null } & SettingsInput,
) {
  assertScope(ctx, "courses.manage");
  const { name, description, emoji, visibility, groupId, ...settings } = input;
  checkSettings(settings);
  const space = await createSpace(ctx, { name, description, emoji, visibility, groupId, type: "course" });
  await ctx.db.transaction(async (tx) => {
    if (settings.slug) await assertCourseSlug(tx, ctx.viewer.communityId, settings.slug);
    const slug = settings.slug ?? (await defaultCourseSlug(tx, ctx.viewer.communityId, space));
    await tx.insert(courses).values({ spaceId: space.id, ...settings, slug }).onConflictDoNothing();
    if (ctx.viewer.kind === "human") {
      await tx.insert(courseEnrollments).values({ courseId: space.id, actorId: ctx.viewer.id, role: "instructor", source: "manual" }).onConflictDoNothing();
    }
    await audit(ctx, tx, "courses.create", "course", space.id, { name, ...settings });
  });
  return getCourse(ctx, space.id);
}

/** Course settings (access, sequence, watch rule, drip) and its card (name, description, cover). People who edit the course. */
export async function updateCourse(ctx: Ctx, input: { courseId: string; name?: string; description?: string | null; emoji?: string | null } & SettingsInput) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const { courseId, name, description, emoji, ...settings } = input;
  checkSettings(settings);
  await ctx.db.transaction(async (tx) => {
    if (settings.slug !== undefined) await assertCourseSlug(tx, ctx.viewer.communityId, settings.slug, courseId);
    if (Object.keys(settings).length) await tx.update(courses).set(settings).where(eq(courses.spaceId, courseId));
    if (name !== undefined || description !== undefined || emoji !== undefined) {
      await tx
        .update(spaces)
        .set({ name: name?.trim(), description: description === undefined ? undefined : description?.trim() || null, emoji })
        .where(eq(spaces.id, courseId));
    }
    await audit(ctx, tx, "courses.update", "course", courseId, { ...settings, ...(name ? { name } : {}) });
  });
  return getCourse(ctx, courseId);
}

async function loadSection(ctx: Ctx, sectionId: string) {
  const [section] = await ctx.db
    .select({ section: courseSections })
    .from(courseSections)
    .innerJoin(spaces, eq(spaces.id, courseSections.courseId))
    .where(and(eq(courseSections.id, sectionId), eq(spaces.communityId, ctx.viewer.communityId)));
  if (!section) throw new DomainError("NOT_FOUND", "Section not found", "SECTION_NOT_FOUND");
  return section.section;
}

type DripInput = { drip?: "none" | "days" | "date"; dripDays?: number | null; dripAt?: Date | null };

/** Normalizes a section's drip: days needs 0–999 days, date needs a time; the other field is cleared. */
function dripValues(input: DripInput, current?: Section) {
  const drip = input.drip ?? current?.drip ?? "none";
  const dripDays = input.dripDays !== undefined ? input.dripDays : (current?.dripDays ?? null);
  const dripAt = input.dripAt !== undefined ? input.dripAt : (current?.dripAt ?? null);
  if (drip === "days" && (dripDays === null || dripDays < 0 || dripDays > MAX_DRIP_DAYS)) throw new DomainError("BAD_REQUEST", `Drip days go from 0 to ${MAX_DRIP_DAYS}`, "DRIP_DAYS_RANGE", { max: MAX_DRIP_DAYS });
  if (drip === "date" && !dripAt) throw new DomainError("BAD_REQUEST", "A fixed-date drip needs a date", "FIXED_DATE_DRIP_NEEDS_DATE");
  return { drip, dripDays: drip === "days" ? dripDays : null, dripAt: drip === "date" ? dripAt : null };
}

export async function createSection(ctx: Ctx, input: { courseId: string; title: string } & DripInput) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const [last] = await ctx.db.select({ n: max(courseSections.position) }).from(courseSections).where(eq(courseSections.courseId, input.courseId));
  const section = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(courseSections)
      .values({ courseId: input.courseId, title: input.title.trim(), position: (last?.n ?? -1) + 1, ...dripValues(input) })
      .returning();
    await audit(ctx, tx, "courses.section_create", "course_section", row!.id, { courseId: input.courseId, title: row!.title });
    return row!;
  });
  return sectionOut(section);
}

const sectionOut = (s: Section) => ({ id: s.id, courseId: s.courseId, title: s.title, position: s.position, drip: s.drip, dripDays: s.dripDays, dripAt: s.dripAt });

/** Rename a section or change its drip (days after enrollment, up to 999, or a fixed date). */
export async function updateSection(ctx: Ctx, input: { sectionId: string; title?: string } & DripInput) {
  const current = await loadSection(ctx, input.sectionId);
  const access = await loadReadableCourse(ctx, current.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const section = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(courseSections)
      .set({ title: input.title?.trim(), ...dripValues(input, current) })
      .where(eq(courseSections.id, input.sectionId))
      .returning();
    await audit(ctx, tx, "courses.section_update", "course_section", row!.id, { courseId: row!.courseId, drip: row!.drip, dripDays: row!.dripDays, dripAt: row!.dripAt });
    return row!;
  });
  return sectionOut(section);
}

/** Deletes an empty section (move or delete its lessons first). */
export async function deleteSection(ctx: Ctx, sectionId: string) {
  const section = await loadSection(ctx, sectionId);
  const access = await loadReadableCourse(ctx, section.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const [lesson] = await ctx.db.select({ id: courseLessons.id }).from(courseLessons).where(eq(courseLessons.sectionId, sectionId)).limit(1);
  if (lesson) throw new DomainError("CONFLICT", "Move or delete this section's lessons first", "MOVE_DELETE_SECTIONS_LESSONS");
  await ctx.db.transaction(async (tx) => {
    await tx.delete(courseSections).where(eq(courseSections.id, sectionId));
    await audit(ctx, tx, "courses.section_delete", "course_section", sectionId, { courseId: section.courseId, title: section.title });
  });
  return { ok: true as const };
}

export async function reorderSections(ctx: Ctx, input: { courseId: string; sectionIds: string[] }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const own = await ctx.db.select({ id: courseSections.id }).from(courseSections).where(eq(courseSections.courseId, input.courseId));
  const ids = new Set(own.map((s) => s.id));
  if (input.sectionIds.some((id) => !ids.has(id))) throw new DomainError("BAD_REQUEST", "Every section must belong to this course", "EVERY_SECTION_MUST_BELONG_COURSE");
  await ctx.db.transaction(async (tx) => {
    for (const [position, id] of input.sectionIds.entries()) await tx.update(courseSections).set({ position }).where(eq(courseSections.id, id));
    await audit(ctx, tx, "courses.section_reorder", "course", input.courseId, { sectionIds: input.sectionIds });
  });
  return { ok: true as const };
}

// --- Import (see imports.ts: as it was, nobody notified or enrolled) ---------------------------------

/** Imports a course: its `course` space (slug kept when free) and default settings. Nobody is enrolled. */
export async function importCourse(
  ctx: Ctx,
  input: { name: string; description?: string | null; emoji?: string | null; visibility: "open" | "private" | "secret"; groupId?: string | null; slug?: string },
) {
  assertImporter(ctx);
  const space = await createSpace(ctx, { ...input, type: "course" });
  await ctx.db.transaction(async (tx) => {
    await tx.insert(courses).values({ spaceId: space.id, slug: await defaultCourseSlug(tx, ctx.viewer.communityId, space) }).onConflictDoNothing();
    await audit(ctx, tx, "course.imported", "course", space.id, { name: input.name });
  });
  return { id: space.id, slug: space.slug };
}

/** Imports a section at the end of its course, with its original creation time. */
export async function importCourseSection(ctx: Ctx, input: { courseId: string; title: string; createdAt?: Date }) {
  assertImporter(ctx);
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const [last] = await ctx.db.select({ n: max(courseSections.position) }).from(courseSections).where(eq(courseSections.courseId, input.courseId));
  const createdAt = input.createdAt ?? new Date();
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(courseSections)
      .values({ courseId: input.courseId, title: input.title.trim(), position: (last?.n ?? -1) + 1, createdAt, updatedAt: createdAt })
      .returning();
    await audit(ctx, tx, "course_section.imported", "course_section", row!.id, { courseId: input.courseId });
    return sectionOut(row!);
  });
}

/**
 * Imports a lesson at the end of its section: blocks, draft or published, and its original times. Publishing it
 * here does not reopen anyone's completed course (nobody is enrolled yet) and nobody is told.
 */
export async function importLesson(
  ctx: Ctx,
  input: { sectionId: string; title: string; blocks: LessonBlockInput[]; status: "draft" | "published"; createdAt?: Date; publishedAt?: Date | null },
) {
  assertImporter(ctx);
  const section = await loadSection(ctx, input.sectionId);
  const access = await loadReadableCourse(ctx, section.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const { blocks } = await withVideoFacts(ctx.db, section.courseId, prepareContent(input.blocks, undefined).blocks ?? []);
  const [last] = await ctx.db.select({ n: max(courseLessons.position) }).from(courseLessons).where(eq(courseLessons.sectionId, section.id));
  const createdAt = input.createdAt ?? new Date();
  return ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(courseLessons)
      .values({
        courseId: section.courseId,
        sectionId: section.id,
        title: input.title.trim(),
        position: (last?.n ?? -1) + 1,
        blocks,
        resources: [],
        bodyText: lessonText(blocks),
        status: input.status,
        publishedAt: input.status === "published" ? (input.publishedAt ?? createdAt) : null,
        createdAt,
        updatedAt: createdAt,
      })
      .returning({ id: courseLessons.id });
    await audit(ctx, tx, "course_lesson.imported", "course_lesson", row!.id, { courseId: section.courseId });
    return { id: row!.id };
  });
}

/** Refreshes imported lesson content quietly, preserving its status, ordering and original edit time. */
export async function importLessonBody(ctx: Ctx, input: { lessonId: string; blocks: LessonBlockInput[] }) {
  assertImporter(ctx);
  const lesson = await lessonRow(ctx, input.lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const { blocks } = await withVideoFacts(ctx.db, lesson.courseId, prepareContent(input.blocks, undefined).blocks ?? []);
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(courseLessons)
      .set({ blocks, bodyText: lessonText(blocks), updatedAt: sql`${courseLessons.updatedAt}` })
      .where(eq(courseLessons.id, lesson.id));
    await audit(ctx, tx, "course_lesson.importedBody", "course_lesson", lesson.id, { courseId: lesson.courseId });
  });
  return { id: lesson.id };
}

/** Imports who took a course (and their join time) as students or instructors; nobody is told (no `course.granted`). */
export async function importCourseEnrollments(ctx: Ctx, input: { courseId: string; enrollments: { actorId: string; role?: CourseRole; enrolledAt?: Date }[] }) {
  assertImporter(ctx);
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const ids = [...new Set(input.enrollments.map((e) => e.actorId))];
  if (!ids.length) return { added: 0 };
  const found = await ctx.db.select({ id: actors.id }).from(actors).where(and(inArray(actors.id, ids), eq(actors.communityId, ctx.viewer.communityId)));
  if (found.length !== ids.length) throw new DomainError("NOT_FOUND", "Member not found", "MEMBER_NOT_FOUND");
  return ctx.db.transaction(async (tx) => {
    const added = await tx
      .insert(courseEnrollments)
      .values(input.enrollments.map((e) => ({ courseId: input.courseId, actorId: e.actorId, role: e.role ?? "student", source: "import" as const, enrolledAt: e.enrolledAt ?? new Date() })))
      .onConflictDoNothing()
      .returning({ actorId: courseEnrollments.actorId });
    await tx
      .insert(spaceMembers)
      .values(ids.map((actorId) => ({ spaceId: input.courseId, actorId, source: "import" as const })))
      .onConflictDoNothing();
    if (added.length) await audit(ctx, tx, "course_enrollments.imported", "course", input.courseId, { count: added.length });
    return { added: added.length };
  });
}

/** Gives blocks and resources ids, and projects the lesson to plain text (text blocks, titles, transcripts) for search. */
function prepareContent(blocks: LessonBlockInput[] | undefined, resources: LessonResourceInput[] | undefined) {
  const withIds = blocks?.map((b) => checkBlock({ ...b, id: b.id || crypto.randomUUID() }));
  if (withIds && new Set(withIds.map((b) => b.id)).size !== withIds.length) throw new DomainError("BAD_REQUEST", "Block ids must be unique", "BLOCK_IDS_MUST_UNIQUE");
  return {
    blocks: withIds,
    resources: resources?.map((r) => ({ ...r, id: r.id || crypto.randomUUID() })),
  };
}

/**
 * Checks quiz and assignment blocks and fills in their defaults: question and option ids, one right option for
 * single choice, at least one for multiple choice, accepted answers for short answers; due dates as ISO text.
 */
function checkBlock(block: LessonBlockInput & { id: string }): LessonBlock {
  if (block.type === "text") return { ...block, doc: validateRichText(block.doc) };
  if (block.type === "assignment") {
    const due = block.dueAt ? new Date(block.dueAt) : null;
    if (due && Number.isNaN(due.getTime())) throw new DomainError("BAD_REQUEST", "Invalid due date", "INVALID_DUE_DATE");
    return { ...block, title: block.title.trim(), instructions: validateRichText(block.instructions), dueAt: due ? due.toISOString() : null };
  }
  if (block.type !== "quiz") return block as LessonBlock;
  const questions = block.questions.map((q) => {
    const options = (q.options ?? []).map((o) => ({ text: o.text.trim(), id: o.id || crypto.randomUUID() }));
    const optionIds = new Set(options.map((o) => o.id));
    const correctOptionIds = [...new Set(q.correctOptionIds ?? [])];
    const acceptedAnswers = (q.acceptedAnswers ?? []).map((a) => a.trim()).filter(Boolean);
    if (q.kind === "short") {
      if (!acceptedAnswers.length) throw new DomainError("BAD_REQUEST", `Question "${q.prompt}" needs at least one accepted answer`, "QUIZ_QUESTION_NEEDS_ACCEPTED_ANSWER", { question: q.prompt });
      return { ...q, id: q.id || crypto.randomUUID(), options: [], correctOptionIds: [], acceptedAnswers };
    }
    if (options.length < 2) throw new DomainError("BAD_REQUEST", `Question "${q.prompt}" needs at least two options`, "QUIZ_QUESTION_NEEDS_TWO_OPTIONS", { question: q.prompt });
    if (optionIds.size !== options.length) throw new DomainError("BAD_REQUEST", "Option ids must be unique", "OPTION_IDS_MUST_UNIQUE");
    if (correctOptionIds.some((id) => !optionIds.has(id))) throw new DomainError("BAD_REQUEST", `Question "${q.prompt}" marks an unknown option as right`, "QUIZ_QUESTION_UNKNOWN_RIGHT_OPTION", { question: q.prompt });
    if (q.kind === "single" ? correctOptionIds.length !== 1 : correctOptionIds.length < 1) {
      throw new DomainError(
        "BAD_REQUEST",
        `Question "${q.prompt}" needs ${q.kind === "single" ? "exactly one" : "at least one"} right option`,
        q.kind === "single" ? "QUIZ_QUESTION_NEEDS_ONE_RIGHT_OPTION" : "QUIZ_QUESTION_NEEDS_RIGHT_OPTION",
        { question: q.prompt },
      );
    }
    return { ...q, id: q.id || crypto.randomUUID(), options, correctOptionIds, acceptedAnswers: [] };
  });
  if (new Set(questions.map((q) => q.id)).size !== questions.length) throw new DomainError("BAD_REQUEST", "Question ids must be unique", "QUESTION_IDS_MUST_UNIQUE");
  return { ...block, questions, maxAttempts: block.maxAttempts ?? null };
}

function lessonText(blocks: LessonBlock[]) {
  return blocks
    .map((b) => {
      if (b.type === "text") return toPlainText(b.doc);
      if (b.type === "video" || b.type === "embed") return [b.title, b.transcript].filter(Boolean).join("\n");
      if (b.type === "file") return b.title;
      // Questions and instructions only: right answers never go into search text.
      if (b.type === "quiz") return [b.title, ...b.questions.map((q) => q.prompt)].filter(Boolean).join("\n");
      if (b.type === "assignment") return [b.title, toPlainText(b.instructions)].filter(Boolean).join("\n");
      return "";
    })
    .filter(Boolean)
    .join("\n")
    .slice(0, 500_000);
}

/** A post in this community the lesson can be discussed under. */
async function checkDiscussionPost(ctx: Ctx, postId: string) {
  const [post] = await ctx.db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(spaces, eq(spaces.id, posts.spaceId))
    .where(and(eq(posts.id, postId), eq(spaces.communityId, ctx.viewer.communityId), isNull(posts.deletedAt), isNull(spaces.deletedAt)));
  if (!post) throw new DomainError("BAD_REQUEST", "Discussion post not found", "DISCUSSION_POST_NOT_FOUND");
}

/** Adds a lesson to a section, as a draft. Agents with a TA role draft lessons too; a person publishes them. */
export async function createLesson(
  ctx: Ctx,
  input: {
    sectionId: string;
    title: string;
    blocks?: LessonBlockInput[];
    resources?: LessonResourceInput[];
    isPreview?: boolean;
    discussionPostId?: string | null;
    durationSeconds?: number | null;
    thumbnailUrl?: string | null;
  },
) {
  const section = await loadSection(ctx, input.sectionId);
  const access = await loadReadableCourse(ctx, section.courseId);
  assertCourseEditor(ctx, access, "courses.write");
  if (input.discussionPostId) await checkDiscussionPost(ctx, input.discussionPostId);
  const prepared = prepareContent(input.blocks, input.resources);
  const { resources = [] } = prepared;
  const facts = await withVideoFacts(ctx.db, section.courseId, prepared.blocks ?? []);
  const blocks = facts.blocks;
  const [last] = await ctx.db.select({ n: max(courseLessons.position) }).from(courseLessons).where(eq(courseLessons.sectionId, section.id));
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(courseLessons)
      .values({
        courseId: section.courseId,
        sectionId: section.id,
        title: input.title.trim(),
        position: (last?.n ?? -1) + 1,
        blocks,
        resources,
        bodyText: lessonText(blocks),
        isPreview: input.isPreview ?? false,
        discussionPostId: input.discussionPostId ?? null,
        durationSeconds: input.durationSeconds ?? null,
        thumbnailUrl: input.thumbnailUrl ?? facts.thumbnailUrl,
      })
      .returning({ id: courseLessons.id });
    await audit(ctx, tx, "courses.lesson_create", "course_lesson", row!.id, { courseId: section.courseId, title: input.title });
    return row!.id;
  });
  return getLesson(ctx, id);
}

/** Edits a lesson: title, blocks, resources, free preview, discussion post. Agents edit drafts only. */
export async function updateLesson(
  ctx: Ctx,
  input: {
    lessonId: string;
    title?: string;
    blocks?: LessonBlockInput[];
    resources?: LessonResourceInput[];
    isPreview?: boolean;
    discussionPostId?: string | null;
    durationSeconds?: number | null;
    thumbnailUrl?: string | null;
  },
) {
  const lesson = await lessonRow(ctx, input.lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertCourseEditor(ctx, access, "courses.write");
  if (ctx.viewer.kind === "agent" && lesson.status !== "draft") throw new DomainError("FORBIDDEN", "Agents edit drafts; a person changes published lessons", "AGENTS_EDIT_DRAFTS_PERSON_CHANGES_PUBLISHED");
  if (input.discussionPostId) await checkDiscussionPost(ctx, input.discussionPostId);
  const prepared = prepareContent(input.blocks, input.resources);
  const { resources } = prepared;
  const facts = prepared.blocks ? await withVideoFacts(ctx.db, lesson.courseId, prepared.blocks) : null;
  const blocks = facts?.blocks;
  // A newly attached video's poster becomes the lesson's thumbnail when it has none (and none is being set).
  const thumbnailUrl = input.thumbnailUrl !== undefined ? input.thumbnailUrl : !lesson.thumbnailUrl && facts?.thumbnailUrl ? facts.thumbnailUrl : undefined;
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(courseLessons)
      .set({
        title: input.title?.trim(),
        blocks,
        resources,
        bodyText: blocks ? lessonText(blocks) : undefined,
        isPreview: input.isPreview,
        discussionPostId: input.discussionPostId,
        durationSeconds: input.durationSeconds,
        thumbnailUrl,
      })
      .where(eq(courseLessons.id, lesson.id));
    await audit(ctx, tx, "courses.lesson_update", "course_lesson", lesson.id, {
      courseId: lesson.courseId,
      fields: Object.keys(input).filter((k) => k !== "lessonId"),
    });
  });
  return getLesson(ctx, lesson.id);
}

/**
 * Sets the transcript of a video or embed block (pasted or uploaded text; no transcription service). Transcripts
 * feed search and the AI TA. Agents with a TA role and a `courses.write` key may set them on published lessons too.
 */
export async function setLessonTranscript(ctx: Ctx, input: { lessonId: string; blockId: string; transcript: string | null }) {
  const lesson = await lessonRow(ctx, input.lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertCourseEditor(ctx, access, "courses.write");
  const block = lesson.blocks.find((b) => b.id === input.blockId);
  if (!block || (block.type !== "video" && block.type !== "embed")) throw new DomainError("BAD_REQUEST", "Transcripts go on video and embed blocks", "TRANSCRIPTS_GO_VIDEO_EMBED_BLOCKS");
  const blocks = lesson.blocks.map((b) => (b.id === input.blockId ? ({ ...b, transcript: input.transcript?.trim() || null } as LessonBlock) : b));
  await ctx.db.transaction(async (tx) => {
    await tx.update(courseLessons).set({ blocks, bodyText: lessonText(blocks) }).where(eq(courseLessons.id, lesson.id));
    await audit(ctx, tx, "courses.transcript_set", "course_lesson", lesson.id, { courseId: lesson.courseId, blockId: input.blockId, length: input.transcript?.length ?? 0 });
  });
  return getLesson(ctx, lesson.id);
}

export async function deleteLesson(ctx: Ctx, lessonId: string) {
  const lesson = await lessonRow(ctx, lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: lesson.status !== "draft" });
  await ctx.db.transaction(async (tx) => {
    await tx.delete(courseLessons).where(eq(courseLessons.id, lessonId));
    await audit(ctx, tx, "courses.lesson_delete", "course_lesson", lessonId, { courseId: lesson.courseId, title: lesson.title });
  });
  return { ok: true as const };
}

/** Puts lessons in a section, in this order (moving them there from other sections of the course). */
export async function reorderLessons(ctx: Ctx, input: { sectionId: string; lessonIds: string[] }) {
  const section = await loadSection(ctx, input.sectionId);
  const access = await loadReadableCourse(ctx, section.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  if (input.lessonIds.length) {
    const own = await ctx.db
      .select({ id: courseLessons.id })
      .from(courseLessons)
      .where(and(eq(courseLessons.courseId, section.courseId), inArray(courseLessons.id, input.lessonIds)));
    if (own.length !== new Set(input.lessonIds).size) throw new DomainError("BAD_REQUEST", "Every lesson must belong to this course", "EVERY_LESSON_MUST_BELONG_COURSE");
  }
  await ctx.db.transaction(async (tx) => {
    for (const [position, id] of input.lessonIds.entries()) {
      await tx.update(courseLessons).set({ position, sectionId: section.id }).where(eq(courseLessons.id, id));
    }
    await audit(ctx, tx, "courses.lesson_reorder", "course_section", section.id, { courseId: section.courseId, lessonIds: input.lessonIds });
  });
  return { ok: true as const };
}

/**
 * Publishes or unpublishes lessons in bulk (people only). Students who had finished the course have a new lesson
 * to do when one is published, so their course completion is cleared.
 */
export async function publishLessons(ctx: Ctx, input: { courseId: string; lessonIds: string[]; publish?: boolean }) {
  const publish = input.publish ?? true;
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseEditor(ctx, access, "courses.publish", { humanOnly: true });
  const rows = await ctx.db
    .select({ id: courseLessons.id, status: courseLessons.status })
    .from(courseLessons)
    .where(and(eq(courseLessons.courseId, input.courseId), inArray(courseLessons.id, input.lessonIds)));
  if (rows.length !== new Set(input.lessonIds).size) throw new DomainError("BAD_REQUEST", "Every lesson must belong to this course", "EVERY_LESSON_MUST_BELONG_COURSE");
  const changing = rows.filter((r) => (r.status === "published") !== publish).map((r) => r.id);
  if (changing.length) {
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(courseLessons)
        .set(publish ? { status: "published", publishedAt: new Date() } : { status: "draft" })
        .where(inArray(courseLessons.id, changing));
      if (publish) {
        await tx.update(courseEnrollments).set({ completedAt: null }).where(and(eq(courseEnrollments.courseId, input.courseId), isNotNull(courseEnrollments.completedAt)));
      }
      await audit(ctx, tx, publish ? "courses.lessons_publish" : "courses.lessons_unpublish", "course", input.courseId, { lessonIds: changing });
    });
  }
  return { ok: true as const, changed: changing.length };
}

/** Opens a discussion post for a lesson in a post space (the editor must be able to post there) and binds it. */
export async function createLessonDiscussion(ctx: Ctx, input: { lessonId: string; spaceId: string }) {
  const lesson = await lessonRow(ctx, input.lessonId);
  const access = await loadReadableCourse(ctx, lesson.courseId);
  assertCourseEditor(ctx, access, "courses.write", { humanOnly: true });
  const text = translate(await communityLanguage(ctx.db, ctx.viewer.communityId), /* i18n */ { id: "Lesson discussion: {course} · {lesson}", comment: "Body of the post opened to discuss a lesson" }, { course: access.space.name, lesson: lesson.title });
  const post = await createPost(ctx, { spaceId: input.spaceId, title: lesson.title, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] } });
  await ctx.db.transaction(async (tx) => {
    await tx.update(courseLessons).set({ discussionPostId: post.id }).where(eq(courseLessons.id, lesson.id));
    await audit(ctx, tx, "courses.lesson_update", "course_lesson", lesson.id, { courseId: lesson.courseId, fields: ["discussionPostId"] });
  });
  return getLesson(ctx, lesson.id);
}

// --- Members and roles ---------------------------------------------------------------------------

/** The roster with each member's progress: for those who teach (staff, instructors, TAs). */
export async function listCourseMembers(ctx: Ctx, input: { courseId: string; role?: CourseRole }) {
  assertScope(ctx, "courses.read", input.courseId);
  const access = await loadReadableCourse(ctx, input.courseId);
  if (!access.teaches) throw new DomainError("FORBIDDEN", "Only instructors, TAs and admins see the roster", "INSTRUCTORS_TAS_ADMINS_SEE_ROSTER");
  const rows = await ctx.db
    .select()
    .from(courseEnrollments)
    .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
    .where(and(eq(courseEnrollments.courseId, input.courseId), ne(actors.status, "deactivated"), input.role ? eq(courseEnrollments.role, input.role) : undefined))
    .orderBy(asc(courseEnrollments.enrolledAt));
  const [published, done] = await Promise.all([
    ctx.db.select({ id: courseLessons.id }).from(courseLessons).where(and(eq(courseLessons.courseId, input.courseId), eq(courseLessons.status, "published"))),
    ctx.db
      .select({ actorId: lessonProgress.actorId, n: sql<number>`count(*)::int` })
      .from(lessonProgress)
      .innerJoin(courseLessons, eq(courseLessons.id, lessonProgress.lessonId))
      .where(and(eq(lessonProgress.courseId, input.courseId), isNotNull(lessonProgress.completedAt), eq(courseLessons.status, "published")))
      .groupBy(lessonProgress.actorId),
  ]);
  const completed = new Map(done.map((d) => [d.actorId, d.n]));
  const people = await loadActorSummaries(ctx, rows.map((r) => r.actors.id));
  const total = published.length;
  return {
    items: rows.map(({ course_enrollments: e }) => {
      const n = completed.get(e.actorId) ?? 0;
      return {
        actor: people.get(e.actorId)!,
        ...enrollmentOut(e)!,
        lastActivityAt: e.lastActivityAt,
        progress: { completed: n, total, percent: total ? Math.round((n / total) * 100) : 0 },
      };
    }),
  };
}

async function loadMembers(ctx: Ctx, actorIds: string[]) {
  const rows = await ctx.db
    .select({ id: actors.id, kind: actors.kind })
    .from(actors)
    .where(and(inArray(actors.id, actorIds), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")));
  if (rows.length !== new Set(actorIds).size) throw new DomainError("BAD_REQUEST", "Every member must be an active member of this community", "EVERY_MEMBER_MUST_ACTIVE_MEMBER_COMMUNITY");
  return rows;
}

/** Instructors are people; an agent can be a TA (the AI TA) or a student. */
function checkRole(kind: "human" | "agent", role: CourseRole) {
  if (kind === "agent" && role === "instructor") throw new DomainError("BAD_REQUEST", "An agent can be a TA, not an instructor", "AGENT_TA_NOT_INSTRUCTOR");
}

/**
 * Grants the course to members (a manual grant: what private courses need) or gives them a course role. They
 * also join the course's space so they can see it. New members hear about it.
 */
export async function addCourseMembers(ctx: Ctx, input: { courseId: string; actorIds: string[]; role?: CourseRole }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseManager(ctx, access, "courses.manage");
  const role = input.role ?? "student";
  const members = await loadMembers(ctx, input.actorIds);
  for (const m of members) checkRole(m.kind, role);
  await ctx.db.transaction(async (tx) => {
    const added = await tx
      .insert(courseEnrollments)
      .values(members.map((m) => ({ courseId: input.courseId, actorId: m.id, role, source: "manual" as const })))
      .onConflictDoNothing()
      .returning({ actorId: courseEnrollments.actorId });
    // Existing enrollments become manual grants (they no longer depend on an access group) with the given role.
    const existing = members.map((m) => m.id).filter((id) => !added.some((a) => a.actorId === id));
    if (existing.length) {
      await tx
        .update(courseEnrollments)
        .set({ role, source: "manual" })
        .where(and(eq(courseEnrollments.courseId, input.courseId), inArray(courseEnrollments.actorId, existing)));
    }
    const gainedSpace = await tx
      .insert(spaceMembers)
      .values(members.map((m) => ({ spaceId: input.courseId, actorId: m.id, source: "manual" as const })))
      .onConflictDoNothing()
      .returning({ actorId: spaceMembers.actorId });
    await notify(tx, {
      recipientIds: added.map((a) => a.actorId),
      actorId: ctx.viewer.id,
      type: "course.granted",
      subjectType: "course",
      subjectId: input.courseId,
      spaceId: input.courseId,
      data: { name: access.space.name, role },
    });
    await audit(ctx, tx, "courses.members_add", "course", input.courseId, {
      actorIds: members.map((m) => m.id),
      role,
      access: gainedSpace.map((g) => ({ actorId: g.actorId, gained: [input.courseId], lost: [] })),
    });
  });
  return { ok: true as const };
}

/** Changes a member's course role, or releases all content for them (no drip, no sequence). */
export async function updateCourseMember(ctx: Ctx, input: { courseId: string; actorId: string; role?: CourseRole; unlockAll?: boolean }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseManager(ctx, access, "courses.manage");
  const [member] = await loadMembers(ctx, [input.actorId]);
  if (input.role) checkRole(member!.kind, input.role);
  const enrollment = await enrollmentOf(ctx.db, input.courseId, input.actorId);
  await ctx.db.transaction(async (tx) => {
    if (enrollment) {
      await tx
        .update(courseEnrollments)
        .set({ role: input.role, unlockAll: input.unlockAll })
        .where(and(eq(courseEnrollments.courseId, input.courseId), eq(courseEnrollments.actorId, input.actorId)));
    } else {
      // Releasing content for someone who has not started yet enrolls them (a grant).
      await tx.insert(courseEnrollments).values({ courseId: input.courseId, actorId: input.actorId, role: input.role ?? "student", unlockAll: input.unlockAll ?? false, source: "manual" });
      await tx.insert(spaceMembers).values({ spaceId: input.courseId, actorId: input.actorId, source: "manual" }).onConflictDoNothing();
    }
    await audit(ctx, tx, "courses.member_update", "course", input.courseId, { actorId: input.actorId, role: input.role, unlockAll: input.unlockAll });
  });
  return { ok: true as const };
}

/**
 * Takes the course away from a member: their enrollment goes (their progress is kept if they come back). A student
 * who has the course through a run leaves the run too (its space and its event invitations).
 */
export async function removeCourseMember(ctx: Ctx, input: { courseId: string; actorId: string }) {
  const access = await loadReadableCourse(ctx, input.courseId);
  assertCourseManager(ctx, access, "courses.manage");
  const enrollment = await enrollmentOf(ctx.db, input.courseId, input.actorId);
  if (enrollment?.runId) return removeRunMember(ctx, { runId: enrollment.runId, actorId: input.actorId });
  await ctx.db.transaction(async (tx) => {
    await tx.delete(courseEnrollments).where(and(eq(courseEnrollments.courseId, input.courseId), eq(courseEnrollments.actorId, input.actorId)));
    await audit(ctx, tx, "courses.member_remove", "course", input.courseId, { actorId: input.actorId });
  });
  return { ok: true as const };
}

// --- Drip notifications (worker) -----------------------------------------------------------------

/** Unlocks older than this are not announced (e.g. a drip set up after the date passed). */
const NOTICE_WINDOW = 7 * DAY;

/**
 * Run by the worker: tells each student when a dripped section opens for them (once per member and section).
 * Only sections that were still closed when the member enrolled, opened in the last week and have a published
 * lesson are announced; members everything was released for are skipped.
 */
export async function sendCourseUnlockNotices(db: Db, now = new Date()) {
  const dripped = await db
    .select({ section: courseSections, course: courses, space: spaces })
    .from(courseSections)
    .innerJoin(courses, eq(courses.spaceId, courseSections.courseId))
    .innerJoin(spaces, eq(spaces.id, courses.spaceId))
    .where(
      and(
        ne(courseSections.drip, "none"),
        eq(courses.notifyOnUnlock, true),
        isNull(spaces.deletedAt),
        sql`exists (select 1 from ${courseLessons} where ${courseLessons.sectionId} = ${courseSections.id} and ${courseLessons.status} = 'published')`,
      ),
    );
  let sent = 0;
  const runStarts = new Map<string, Date>();
  for (const { section, course, space } of dripped) {
    if (section.drip === "date" && (!section.dripAt || section.dripAt > now || now.getTime() - section.dripAt.getTime() > NOTICE_WINDOW)) continue;
    if (course.dripFrom === "run_start") {
      const runs = await db.select({ id: courseRuns.id, startsAt: courseRuns.startsAt }).from(courseRuns).where(eq(courseRuns.courseId, course.spaceId));
      for (const r of runs) runStarts.set(r.id, r.startsAt);
    }
    const students = await db
      .select({ enrollment: courseEnrollments, joinedAt: actors.joinedAt })
      .from(courseEnrollments)
      .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
      .leftJoin(courseUnlockNotices, and(eq(courseUnlockNotices.sectionId, section.id), eq(courseUnlockNotices.actorId, courseEnrollments.actorId)))
      .where(
        and(
          eq(courseEnrollments.courseId, course.spaceId),
          eq(courseEnrollments.role, "student"),
          eq(courseEnrollments.unlockAll, false),
          eq(actors.status, "active"),
          isNull(courseUnlockNotices.actorId),
        ),
      );
    const due = students
      .filter(({ enrollment, joinedAt }) => {
        const anchor =
          course.dripFrom === "community_join"
            ? joinedAt
            : course.dripFrom === "run_start" && enrollment.runId
              ? (runStarts.get(enrollment.runId) ?? enrollment.enrolledAt)
              : enrollment.enrolledAt;
        const unlockAt = sectionUnlockAt(section, anchor);
        if (!(unlockAt instanceof Date)) return false;
        return unlockAt <= now && unlockAt > enrollment.enrolledAt && now.getTime() - unlockAt.getTime() <= NOTICE_WINDOW;
      })
      .map((s) => s.enrollment.actorId);
    if (due.length === 0) continue;
    const [instructor] = await db
      .select({ id: courseEnrollments.actorId })
      .from(courseEnrollments)
      .where(and(eq(courseEnrollments.courseId, course.spaceId), eq(courseEnrollments.role, "instructor")))
      .limit(1);
    const [admin] = instructor
      ? [instructor]
      : await db.select({ id: actors.id }).from(actors).where(and(eq(actors.communityId, space.communityId), eq(actors.role, "admin"))).limit(1);
    await db.transaction(async (tx) => {
      const fresh = await tx
        .insert(courseUnlockNotices)
        .values(due.map((actorId) => ({ sectionId: section.id, actorId })))
        .onConflictDoNothing()
        .returning({ actorId: courseUnlockNotices.actorId });
      if (!fresh.length) return;
      await notify(tx, {
        recipientIds: fresh.map((f) => f.actorId),
        actorId: admin?.id ?? fresh[0]!.actorId,
        type: "course.section_unlocked",
        subjectType: "course",
        subjectId: course.spaceId,
        spaceId: course.spaceId,
        data: { name: space.name, sectionId: section.id, sectionTitle: section.title },
      });
      sent += fresh.length;
    });
  }
  return sent;
}

