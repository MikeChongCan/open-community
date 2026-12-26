import { translate } from "@terminus/i18n/server";
import { actorLanguages, communityLanguage, emailLanguage, viewerLanguage, type EmailLanguage } from "./email-language";
import { and, asc, desc, eq, inArray, isNull, max, ne, sql } from "drizzle-orm";
import { schema, type Conn } from "@terminus/db";
import { DomainError, type Ctx } from "./context";
import { actionLine, logTransport, type EmailMessage } from "./email";
import { absoluteWebLink } from "./web-links";
import { admitMember } from "./access";
import { loadActorSummaries } from "./actors";
import { audit, notify, type Tx } from "./audit";
import { spaceRoomFor } from "./chat";
import { postNotBlockedByViewer } from "./blocks";
import { calendarTokenOf, createEvent, hydrateEvents, syncEventMembership } from "./community-events";
import { assertCourseManager, enrollmentOf, loadCourse, lockError, lockMessage } from "./courses";
import { isTimeZone } from "./event-calendar";
import { freeHandle } from "./members";
import { assertScope, findSpace } from "./permissions";
import { slugify, toPlainText } from "./richtext";
import { freeSlug } from "./space-admin";

/**
 * Cohorts (Maven): a run of a course has dates, a weekly layout (course sections mapped to weeks), its own events and
 * its own space. Creating a run creates two secret spaces whose members are exactly the run's students, instructors
 * and TAs: a chat space for discussion and an event space in invitations mode. Because the event invitation rules
 * follow space membership (#15: invitations go out when an event is published, members who join later are invited
 * to every upcoming event, members who leave lose their invitations and RSVPs), enrolling a student in the run is
 * "add them to the run's spaces", and removing them is "take them out" — the rules come with it.
 *
 * Enrolling grants the course (a `course_owner` grant tied to the run) and puts the student in the run's spaces.
 * Admission is open (enroll while seats last, then the waitlist), by application (an instructor approves, agents
 * may suggest) or by invitation (a private or company run: seats given in bulk by email). Reflections (goals,
 * mid-point, final) and an end-of-course survey are simple forms per student that those who teach read with a
 * summary. Refunds depend on payments, which are not built: a run only records its refund policy text.
 */

const { actors, chatMessages, chatRooms, communities, courseEnrollments, courseRunEvents, courseRunMembers, courseRunResponses, courseRunSuggestions, courseRunWeeks, courseRuns, courseSections, events, posts, spaceMembers, spaces } =
  schema;

type Run = typeof courseRuns.$inferSelect;
type RunMember = typeof courseRunMembers.$inferSelect;
type CourseRole = RunMember["role"];
type RunQuestion = schema.RunQuestion;
type RunForms = schema.RunForms;
export type RunFormKind = keyof RunForms;
type QuestionInput = { id?: string; prompt: string; kind?: "text" | "rating"; required?: boolean };

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Most weeks a run may have, and most seats one upload may give. */
export const MAX_RUN_WEEKS = 52;
export const MAX_RUN_SEATS = 500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const RUN_FORM_KINDS: RunFormKind[] = ["goals", "midpoint", "final", "survey"];

/** The reflection and survey questions a run starts with, in a language (shown in the reader's); instructors can change them. */
export const defaultRunForms = (language: EmailLanguage): RunForms => {
  const t = (descriptor: Parameters<typeof translate>[1]) => translate(language, descriptor);
  return {
    goals: [
      { id: "goal", prompt: t(/* i18n */ { id: "By the end of this course, what do you want to be able to do?" }), kind: "text", required: true },
      { id: "why", prompt: t(/* i18n */ { id: "Why do you want to learn this now?" }), kind: "text", required: false },
    ],
    midpoint: [
      { id: "progress", prompt: t(/* i18n */ { id: "So far, how much closer are you to your goal? (1–5)" }), kind: "rating", required: true },
      { id: "stuck", prompt: t(/* i18n */ { id: "Where are you stuck? What help do you need?" }), kind: "text", required: false },
    ],
    final: [
      { id: "achieved", prompt: t(/* i18n */ { id: "Did you reach the goal you set at the start? (1–5)" }), kind: "rating", required: true },
      { id: "takeaway", prompt: t(/* i18n */ { id: "What was your biggest takeaway?" }), kind: "text", required: true },
    ],
    survey: [
      { id: "overall", prompt: t(/* i18n */ { id: "Overall satisfaction (1–5)" }), kind: "rating", required: true },
      { id: "recommend", prompt: t(/* i18n */ { id: "Would you recommend this course to a friend? (1–5)" }), kind: "rating", required: true },
      { id: "improve", prompt: t(/* i18n */ { id: "What could be improved?" }), kind: "text", required: false },
    ],
  };
};

// --- Loading and permissions ---------------------------------------------------------------------

async function runRow(ctx: Ctx, runId: string) {
  const [row] = await ctx.db
    .select({ run: courseRuns })
    .from(courseRuns)
    .innerJoin(spaces, eq(spaces.id, courseRuns.courseId))
    .where(and(eq(courseRuns.id, runId), eq(spaces.communityId, ctx.viewer.communityId), isNull(spaces.deletedAt)));
  if (!row) throw new DomainError("NOT_FOUND", "Run not found", "RUN_NOT_FOUND");
  return row.run;
}

async function runMemberOf(conn: Conn, runId: string, actorId: string) {
  const [row] = await conn.select().from(courseRunMembers).where(and(eq(courseRunMembers.runId, runId), eq(courseRunMembers.actorId, actorId)));
  return row ?? null;
}

/**
 * A run and what the viewer may do with it. Seeing a run follows its course (secret courses are 404 to outsiders,
 * private ones are FORBIDDEN unless the viewer is in the run). Those who teach the course, and the run's own
 * instructors and TAs, teach the run; people who edit the course, and the run's instructors (people), manage it.
 */
async function loadRun(ctx: Ctx, runId: string, action = "courseRuns.read") {
  const run = await runRow(ctx, runId);
  assertScope(ctx, action, run.courseId);
  const access = await loadCourse(ctx, run.courseId);
  const member = await runMemberOf(ctx.db, run.id, ctx.viewer.id);
  const enrolled = member?.status === "enrolled";
  if (!access.canView && !enrolled) throw new DomainError("FORBIDDEN", "This course is private", "COURSE_PRIVATE");
  const runRole = enrolled ? member.role : null;
  const teaches = access.teaches || runRole === "instructor" || runRole === "ta";
  const canManage = ctx.viewer.kind === "human" && (access.canEdit || runRole === "instructor");
  return { run, access, member, enrolled, teaches, canManage };
}

type RunAccess = Awaited<ReturnType<typeof loadRun>>;

function assertManager(ctx: Ctx, ra: RunAccess) {
  if (!ra.canManage) throw new DomainError("FORBIDDEN", "Only the course's instructors and admins (people) manage runs", "COURSES_INSTRUCTORS_ADMINS_PEOPLE_MANAGE_RUNS");
}

/** Agents act only with a key naming the action explicitly (a `*` key is not enough) and a TA role. */
function assertAgentTeaches(ctx: Ctx, ra: RunAccess, action: string) {
  if (ctx.viewer.kind === "agent") {
    const [ns] = action.split(".");
    const explicit = ctx.viewer.scopes?.actions.some((a) => a === action || a === `${ns}.*`);
    if (!explicit) throw new DomainError("FORBIDDEN", `Agents need an API key with the "${action}" scope`, "AGENT_KEY_NEEDS_SCOPE", { action });
  }
  if (!ra.teaches) throw new DomainError("FORBIDDEN", "Only the run's instructors and TAs can do this", "RUNS_INSTRUCTORS_TAS_DO");
}

const phaseOf = (run: Pick<Run, "startsAt" | "endsAt">, now = Date.now()) =>
  now < run.startsAt.getTime() ? ("upcoming" as const) : now > run.endsAt.getTime() ? ("ended" as const) : ("active" as const);
export const runWeekCount = (run: Pick<Run, "startsAt" | "endsAt">) => Math.min(MAX_RUN_WEEKS, Math.max(1, Math.ceil((run.endsAt.getTime() - run.startsAt.getTime()) / WEEK)));
const weekStart = (run: Pick<Run, "startsAt">, n: number) => new Date(run.startsAt.getTime() + (n - 1) * WEEK);
const midpointOf = (run: Pick<Run, "startsAt" | "endsAt">) => new Date((run.startsAt.getTime() + run.endsAt.getTime()) / 2);

/** When each form opens: goals at once, the mid-point check-in halfway, the final reflection and the survey in the last week. */
function formOpensAt(run: Pick<Run, "startsAt" | "endsAt">, kind: RunFormKind) {
  if (kind === "goals") return null;
  if (kind === "midpoint") return midpointOf(run);
  return new Date(Math.max(run.startsAt.getTime(), run.endsAt.getTime() - WEEK));
}

const formsOf = (run: Run, language: EmailLanguage = "en"): RunForms => run.forms ?? defaultRunForms(language);

/** Students enrolled, waiting and applying, per run. */
async function runCounts(conn: Conn, runIds: string[]) {
  const counts = new Map(runIds.map((id) => [id, { enrolled: 0, waitlisted: 0, applied: 0 }]));
  if (runIds.length === 0) return counts;
  const rows = await conn
    .select({ runId: courseRunMembers.runId, status: courseRunMembers.status, n: sql<number>`count(*)::int` })
    .from(courseRunMembers)
    .where(and(inArray(courseRunMembers.runId, runIds), eq(courseRunMembers.role, "student"), inArray(courseRunMembers.status, ["enrolled", "waitlisted", "applied"])))
    .groupBy(courseRunMembers.runId, courseRunMembers.status);
  for (const r of rows) {
    const c = counts.get(r.runId)!;
    if (r.status === "enrolled") c.enrolled = r.n;
    else if (r.status === "waitlisted") c.waitlisted = r.n;
    else c.applied = r.n;
  }
  return counts;
}

function runSummary(run: Run, counts: { enrolled: number; waitlisted: number; applied: number }, member: RunMember | null) {
  return {
    id: run.id,
    courseId: run.courseId,
    title: run.title,
    startsAt: run.startsAt,
    endsAt: run.endsAt,
    timezone: run.timezone,
    phase: phaseOf(run),
    weekCount: runWeekCount(run),
    admission: run.admission,
    capacity: run.capacity,
    enrollmentOpen: run.enrollmentOpen,
    enrolledCount: counts.enrolled,
    waitlistCount: counts.waitlisted,
    seatsLeft: run.capacity === null ? null : Math.max(0, run.capacity - counts.enrolled),
    full: run.capacity !== null && counts.enrolled >= run.capacity,
    refundPolicy: run.refundPolicy,
    viewer: { status: member?.status ?? null, role: member?.status === "enrolled" ? member.role : null },
  };
}

// --- Reading -------------------------------------------------------------------------------------

/** The runs of a course, soonest first, with seats left and the viewer's place in each. */
export async function listRuns(ctx: Ctx, courseId: string) {
  assertScope(ctx, "courseRuns.read", courseId);
  const access = await loadCourse(ctx, courseId);
  const rows = await ctx.db.select().from(courseRuns).where(eq(courseRuns.courseId, courseId)).orderBy(asc(courseRuns.startsAt));
  const mine = rows.length
    ? await ctx.db.select().from(courseRunMembers).where(and(eq(courseRunMembers.actorId, ctx.viewer.id), inArray(courseRunMembers.runId, rows.map((r) => r.id))))
    : [];
  const memberOf = new Map(mine.map((m) => [m.runId, m]));
  // Outsiders of a private course see only runs they are in.
  const visible = access.canView ? rows : rows.filter((r) => memberOf.get(r.id)?.status === "enrolled");
  const counts = await runCounts(ctx.db, visible.map((r) => r.id));
  return { items: visible.map((r) => runSummary(r, counts.get(r.id)!, memberOf.get(r.id) ?? null)), canManage: ctx.viewer.kind === "human" && access.canEdit };
}

/** Where an event falls in a run: its attached week, else the week its start date is in (0: before the run, weekCount + 1: after). */
function weekNumberOf(run: Run, startsAt: Date, attached: number | null) {
  if (attached) return attached;
  const n = Math.floor((startsAt.getTime() - run.startsAt.getTime()) / WEEK) + 1;
  return Math.max(0, Math.min(runWeekCount(run) + 1, n));
}

/**
 * A run's page: the weekly timeline (each week's modules, i.e. course sections, and its events, which turn into
 * replays once they are over), the viewer's place (enrolled, waitlisted, applied), the calendar subscription and the
 * discussion space for members, application questions, and the viewer's reflections.
 */
export async function getRun(ctx: Ctx, runId: string) {
  const ra = await loadRun(ctx, runId);
  const { run, access, member, enrolled, teaches } = ra;
  const insider = enrolled || teaches;
  const [counts, weeks, sections, attached, eventRows, responses] = await Promise.all([
    runCounts(ctx.db, [run.id]),
    ctx.db.select().from(courseRunWeeks).where(eq(courseRunWeeks.runId, run.id)).orderBy(asc(courseRunWeeks.number)),
    ctx.db.select({ id: courseSections.id, title: courseSections.title, position: courseSections.position }).from(courseSections).where(eq(courseSections.courseId, run.courseId)).orderBy(asc(courseSections.position)),
    ctx.db.select().from(courseRunEvents).where(eq(courseRunEvents.runId, run.id)),
    run.eventSpaceId
      ? ctx.db
          .select({ event: events, post: posts })
          .from(events)
          .innerJoin(posts, eq(posts.id, events.postId))
          .where(and(eq(events.spaceId, run.eventSpaceId), isNull(posts.deletedAt), teaches ? undefined : eq(posts.status, "published"), postNotBlockedByViewer(ctx)))
          .orderBy(asc(events.startsAt))
      : [],
    enrolled ? ctx.db.select().from(courseRunResponses).where(and(eq(courseRunResponses.runId, run.id), eq(courseRunResponses.actorId, ctx.viewer.id))) : [],
  ]);
  const sectionOf = new Map(sections.map((s) => [s.id, s]));
  const weekById = new Map(weeks.map((w) => [w.id, w]));
  const attachedOf = new Map(attached.map((a) => [a.eventId, a]));
  const hydrated = await hydrateEvents(ctx, eventRows);
  const presented = hydrated.map((e) => {
    const link = attachedOf.get(e.id);
    const week = link?.weekId ? weekById.get(link.weekId) : undefined;
    return {
      ...e,
      // The recording is for the run's members.
      recordingUrl: insider ? e.recordingUrl : null,
      weekNumber: weekNumberOf(run, e.startsAt, week?.number ?? null),
      weekAttached: !!week,
      recap: link?.recapMessageId && insider && run.spaceId ? { messageId: link.recapMessageId, spaceId: run.spaceId } : null,
    };
  });
  const total = runWeekCount(run);
  const numbers = [...new Set([...Array.from({ length: total }, (_, i) => i + 1), ...weeks.map((w) => w.number)])].sort((a, b) => a - b);
  const timeline = numbers.map((n) => {
    const w = weeks.find((x) => x.number === n);
    return {
      id: w?.id ?? null,
      number: n,
      title: w?.title ?? null,
      description: w?.description ?? null,
      startsAt: weekStart(run, n),
      endsAt: weekStart(run, n + 1),
      sections: (w?.sectionIds ?? []).flatMap((id) => {
        const s = sectionOf.get(id);
        return s ? [{ id: s.id, title: s.title }] : [];
      }),
      events: presented.filter((e) => e.weekNumber === n),
    };
  });
  const language = await viewerLanguage(ctx);
  const forms = formsOf(run, language);
  const mine = new Map(responses.map((r) => [r.kind, r]));
  const now = Date.now();
  const feed = insider && run.eventSpaceId ? `/api/public/calendar/${await calendarTokenOf(ctx.db, ctx.viewer.id)}.ics?space=${run.eventSpaceId}` : null;
  return {
    ...runSummary(run, counts.get(run.id)!, member),
    courseName: access.space.name,
    courseEmoji: access.space.emoji,
    canManage: ra.canManage,
    teaches,
    /** Why the viewer cannot enroll or apply themselves (null: they can, or they are already in). */
    enrollGate: enrolled ? null : enrollGate(ra, language),
    applicationQuestions: run.applicationQuestions,
    application: member && member.role === "student" && member.status !== "enrolled" ? { status: member.status, answers: member.answers, reviewNote: member.reviewNote, statusAt: member.statusAt } : null,
    /** The run's discussion (chat) and event spaces: for its members and those who teach. */
    spaceId: insider ? run.spaceId : null,
    eventSpaceId: insider ? run.eventSpaceId : null,
    /** iCalendar subscription for the run's events (append to the API origin); members only. */
    calendarFeedPath: feed,
    weeks: timeline,
    /** Events before the first week or after the last. */
    outside: presented.filter((e) => e.weekNumber === 0 || e.weekNumber > total),
    forms: RUN_FORM_KINDS.map((kind) => {
      const opensAt = formOpensAt(run, kind);
      const r = mine.get(kind);
      return { kind, questions: forms[kind], opensAt, open: !opensAt || opensAt.getTime() <= now, response: r ? { answers: r.answers, submittedAt: r.submittedAt, updatedAt: r.updatedAt } : null };
    }),
  };
}

/** A gate as an API error (its reason in English, as every API error; a course lock has its own error). */
function gateError(ra: RunAccess, gate: NonNullable<ReturnType<typeof enrollGate>>) {
  if (gate.code === "locked" && ra.access.lock) return lockError(ra.access.lock);
  return new DomainError(gate.code === "applied" || gate.code === "waitlisted" ? "CONFLICT" : "FORBIDDEN", gate.reason);
}

/** Why the viewer cannot enroll in or apply to a run themselves, or null. */
function enrollGate(ra: RunAccess, language: EmailLanguage = "en") {
  const { run, access, member } = ra;
  const t = (descriptor: Parameters<typeof translate>[1]) => translate(language, descriptor);
  if (member?.status === "applied") return { code: "applied" as const, reason: t(/* i18n */ { id: "Application submitted. Waiting for an instructor to review it" }) };
  if (member?.status === "waitlisted") return { code: "waitlisted" as const, reason: t(/* i18n */ { id: "You're on the waitlist and will join automatically when a seat opens up" }) };
  if (phaseOf(run) === "ended") return { code: "ended" as const, reason: t(/* i18n */ { id: "This cohort has ended" }) };
  if (run.admission === "invite") return { code: "invite_only" as const, reason: t(/* i18n */ { id: "This cohort is invite-only (company or private cohort). Contact an instructor or admin" }) };
  if (!run.enrollmentOpen) return { code: "closed" as const, reason: t(/* i18n */ { id: "Enrollment for this cohort is paused" }) };
  // A run grants the course, so only the course's own level or time rule still applies (private courses are opened by runs).
  if (access.lock && access.lock.kind !== "private") return { code: "locked" as const, reason: lockMessage(access.lock) };
  return null;
}

// --- Creating and editing runs -------------------------------------------------------------------

function checkDates(startsAt: Date, endsAt: Date, timezone: string) {
  if (endsAt <= startsAt) throw new DomainError("BAD_REQUEST", "A run ends after it starts", "RUN_ENDS_AFTER_STARTS");
  if (endsAt.getTime() - startsAt.getTime() > MAX_RUN_WEEKS * WEEK) throw new DomainError("BAD_REQUEST", `A run lasts at most ${MAX_RUN_WEEKS} weeks`, "RUN_TOO_LONG", { max: MAX_RUN_WEEKS });
  if (!isTimeZone(timezone)) throw new DomainError("BAD_REQUEST", "Unknown time zone", "UNKNOWN_TIME_ZONE");
}

function checkQuestions(questions: QuestionInput[], prefix: string): RunQuestion[] {
  const out = questions.map((q, i) => ({ id: q.id || `${prefix}${i + 1}`, prompt: q.prompt.trim(), kind: q.kind ?? "text", required: q.required ?? true }));
  if (out.some((q) => !q.prompt)) throw new DomainError("BAD_REQUEST", "A question needs a prompt", "QUESTION_NEEDS_PROMPT");
  if (new Set(out.map((q) => q.id)).size !== out.length) throw new DomainError("BAD_REQUEST", "Question ids must be unique", "QUESTION_IDS_MUST_UNIQUE");
  return out;
}

function checkForms(forms: Partial<Record<RunFormKind, QuestionInput[]>>, current: RunForms): RunForms {
  const next = { ...current };
  for (const kind of RUN_FORM_KINDS) if (forms[kind]) next[kind] = checkQuestions(forms[kind]!, `${kind}-`);
  return next;
}

/** The course's sections, to map onto weeks: section i goes to week i + 1 by default. */
async function courseSectionIds(conn: Conn, courseId: string) {
  const rows = await conn.select({ id: courseSections.id }).from(courseSections).where(eq(courseSections.courseId, courseId)).orderBy(asc(courseSections.position), asc(courseSections.createdAt));
  return rows.map((r) => r.id);
}

const spaceRoleFor = (role: CourseRole) => (role === "instructor" ? ("admin" as const) : role === "ta" ? ("moderator" as const) : ("member" as const));

/**
 * Creates a run (people who edit the course): its weeks (the course's sections mapped one per week), its two secret
 * spaces (discussion and events), and its teaching team: the creator, and the course's instructors and TAs.
 */
export async function createRun(
  ctx: Ctx,
  input: {
    courseId: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    timezone: string;
    admission?: "open" | "application" | "invite";
    capacity?: number | null;
    enrollmentOpen?: boolean;
    applicationQuestions?: QuestionInput[];
    refundPolicy?: string | null;
  },
) {
  const access = await loadCourse(ctx, input.courseId);
  if (!access.canView) throw new DomainError("FORBIDDEN", "This course is private", "COURSE_PRIVATE");
  assertCourseManager(ctx, access, "courseRuns.manage");
  checkDates(input.startsAt, input.endsAt, input.timezone);
  if (input.capacity !== undefined && input.capacity !== null && input.capacity < 1) throw new DomainError("BAD_REQUEST", "Capacity must be at least 1", "CAPACITY_MUST_LEAST_1");
  const title = input.title.trim();
  const course = access.space;
  const [chatSlug, eventSlug] = [await freeSlug(ctx, slugify(`${course.slug}-${title}`)), await freeSlug(ctx, slugify(`${course.slug}-${title}-events`))];
  const sectionIds = await courseSectionIds(ctx.db, course.id);
  const teachers = await ctx.db
    .select({ actorId: courseEnrollments.actorId, role: courseEnrollments.role })
    .from(courseEnrollments)
    .innerJoin(actors, eq(actors.id, courseEnrollments.actorId))
    .where(and(eq(courseEnrollments.courseId, course.id), ne(courseEnrollments.role, "student"), eq(actors.status, "active")));
  const team = new Map<string, CourseRole>(teachers.map((t) => [t.actorId, t.role]));
  team.set(ctx.viewer.id, "instructor");
  const language = await communityLanguage(ctx.db, ctx.viewer.communityId);
  const id = await ctx.db.transaction(async (tx) => {
    const [last] = await tx
      .select({ n: max(spaces.position) })
      .from(spaces)
      .where(and(eq(spaces.communityId, ctx.viewer.communityId), course.groupId ? eq(spaces.groupId, course.groupId) : isNull(spaces.groupId)));
    const base = { communityId: ctx.viewer.communityId, groupId: course.groupId, emoji: course.emoji, visibility: "secret" as const, acceptsJoinRequests: false };
    const [chat, eventSpace] = await tx
      .insert(spaces)
      .values([
        {
          ...base,
          type: "chat" as const,
          slug: chatSlug,
          name: `${course.name} · ${title}`,
          description: translate(language, /* i18n */ { id: "Discussion for {cohort} of \"{course}\"", comment: "Description of a course cohort's chat space" }, { cohort: title, course: course.name }),
          position: (last?.n ?? -1) + 1,
        },
        // Only those who teach post events; members get an invitation to each one when it is published.
        {
          ...base,
          type: "events" as const,
          slug: eventSlug,
          name: translate(language, /* i18n */ { id: "{course} · {cohort} events", comment: "Name of a course cohort's event space" }, { course: course.name, cohort: title }),
          membersCanPost: false,
          eventRsvpMode: "invited" as const,
          position: (last?.n ?? -1) + 2,
        },
      ])
      .returning();
    const [run] = await tx
      .insert(courseRuns)
      .values({
        courseId: course.id,
        title,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        timezone: input.timezone,
        spaceId: chat!.id,
        eventSpaceId: eventSpace!.id,
        admission: input.admission ?? "open",
        capacity: input.capacity ?? null,
        enrollmentOpen: input.enrollmentOpen ?? true,
        applicationQuestions: checkQuestions(input.applicationQuestions ?? [], "q"),
        refundPolicy: input.refundPolicy?.trim() || null,
        createdById: ctx.viewer.id,
      })
      .returning();
    const weeks = runWeekCount(run!);
    await tx.insert(courseRunWeeks).values(Array.from({ length: weeks }, (_, i) => ({ runId: run!.id, number: i + 1, sectionIds: sectionIds[i] ? [sectionIds[i]!] : [] })));
    // Leftover sections go into the last week.
    if (sectionIds.length > weeks) {
      await tx.update(courseRunWeeks).set({ sectionIds: sectionIds.slice(weeks - 1) }).where(and(eq(courseRunWeeks.runId, run!.id), eq(courseRunWeeks.number, weeks)));
    }
    for (const [actorId, role] of team) await admitToRun(tx, run!, actorId, role, "manual");
    await audit(ctx, tx, "courseRuns.create", "course_run", run!.id, {
      courseId: course.id,
      title,
      startsAt: run!.startsAt,
      endsAt: run!.endsAt,
      spaceIds: [chat!.id, eventSpace!.id],
      access: [...team.keys()].map((actorId) => ({ actorId, gained: [chat!.id, eventSpace!.id], lost: [] })),
    });
    return run!.id;
  });
  return getRun(ctx, id);
}

/** Changes a run's dates, admission, capacity (more seats let the waitlist in), questions, forms or refund policy text. */
export async function updateRun(
  ctx: Ctx,
  input: {
    runId: string;
    title?: string;
    startsAt?: Date;
    endsAt?: Date;
    timezone?: string;
    admission?: "open" | "application" | "invite";
    capacity?: number | null;
    enrollmentOpen?: boolean;
    applicationQuestions?: QuestionInput[];
    forms?: Partial<Record<RunFormKind, QuestionInput[]>>;
    refundPolicy?: string | null;
  },
) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  const { run } = ra;
  const startsAt = input.startsAt ?? run.startsAt;
  const endsAt = input.endsAt ?? run.endsAt;
  checkDates(startsAt, endsAt, input.timezone ?? run.timezone);
  if (input.capacity !== undefined && input.capacity !== null && input.capacity < 1) throw new DomainError("BAD_REQUEST", "Capacity must be at least 1", "CAPACITY_MUST_LEAST_1");
  const promoted = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(courseRuns)
      .set({
        title: input.title?.trim(),
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        timezone: input.timezone,
        admission: input.admission,
        capacity: input.capacity,
        enrollmentOpen: input.enrollmentOpen,
        applicationQuestions: input.applicationQuestions ? checkQuestions(input.applicationQuestions, "q") : undefined,
        forms: input.forms ? checkForms(input.forms, formsOf(run, await viewerLanguage(ctx))) : undefined,
        refundPolicy: input.refundPolicy === undefined ? undefined : input.refundPolicy?.trim() || null,
      })
      .where(eq(courseRuns.id, run.id))
      .returning();
    // A longer run gets its new weeks.
    const weeks = runWeekCount(updated!);
    await tx
      .insert(courseRunWeeks)
      .values(Array.from({ length: weeks }, (_, i) => ({ runId: run.id, number: i + 1 })))
      .onConflictDoNothing();
    const { runId: _, ...changed } = input;
    await audit(ctx, tx, "courseRuns.update", "course_run", run.id, { courseId: run.courseId, changed: Object.keys(changed) });
    return input.capacity !== undefined ? promoteRunWaitlist(ctx, tx, updated!) : [];
  });
  await syncRunEvents(ctx, run, promoted);
  return getRun(ctx, run.id);
}

/** The weekly layout: each week's title, note and course sections (modules). Weeks left out go back to empty. */
export async function setRunWeeks(ctx: Ctx, input: { runId: string; weeks: { number: number; title?: string | null; description?: string | null; sectionIds?: string[] }[] }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  const { run } = ra;
  const total = runWeekCount(run);
  const own = new Set(await courseSectionIds(ctx.db, run.courseId));
  for (const w of input.weeks) {
    if (w.number < 1 || w.number > total) throw new DomainError("BAD_REQUEST", `Weeks go from 1 to ${total}`, "WEEK_OUT_OF_RANGE", { max: total });
    if ((w.sectionIds ?? []).some((id) => !own.has(id))) throw new DomainError("BAD_REQUEST", "Every section must belong to this course", "EVERY_SECTION_MUST_BELONG_COURSE");
  }
  if (new Set(input.weeks.map((w) => w.number)).size !== input.weeks.length) throw new DomainError("BAD_REQUEST", "Each week once", "EACH_WEEK_ONCE");
  await ctx.db.transaction(async (tx) => {
    for (let n = 1; n <= total; n++) {
      const w = input.weeks.find((x) => x.number === n);
      const values = { title: w?.title?.trim() || null, description: w?.description?.trim() || null, sectionIds: [...new Set(w?.sectionIds ?? [])] };
      await tx
        .insert(courseRunWeeks)
        .values({ runId: run.id, number: n, ...values })
        .onConflictDoUpdate({ target: [courseRunWeeks.runId, courseRunWeeks.number], set: values });
    }
    await audit(ctx, tx, "courseRuns.weeks", "course_run", run.id, { courseId: run.courseId, weeks: input.weeks.map((w) => ({ number: w.number, sectionIds: w.sectionIds ?? [] })) });
  });
  return getRun(ctx, run.id);
}

async function checkWeek(conn: Conn, runId: string, weekId: string | null | undefined) {
  if (!weekId) return null;
  const [week] = await conn.select({ id: courseRunWeeks.id }).from(courseRunWeeks).where(and(eq(courseRunWeeks.id, weekId), eq(courseRunWeeks.runId, runId)));
  if (!week) throw new DomainError("BAD_REQUEST", "Week not found in this run", "WEEK_NOT_FOUND_RUN");
  return week.id;
}

/**
 * Creates an event of the run in its event space, optionally attached to a week (a recurring series is placed by
 * date). The run's members are invited when it is published, and members who enroll later are invited too.
 */
export async function createRunEvent(ctx: Ctx, input: Omit<Parameters<typeof createEvent>[1], "spaceId"> & { runId: string; weekId?: string | null }) {
  const ra = await loadRun(ctx, input.runId);
  if (!ra.teaches) throw new DomainError("FORBIDDEN", "Only the run's instructors and TAs add its events", "RUNS_INSTRUCTORS_TAS_ADD_EVENTS");
  if (!ra.run.eventSpaceId) throw new DomainError("BAD_REQUEST", "This run has no event space", "RUN_HAS_NO_EVENT_SPACE");
  const weekId = await checkWeek(ctx.db, ra.run.id, input.weekId);
  const { runId: _, weekId: __, ...fields } = input;
  const created = await createEvent(ctx, { ...fields, spaceId: ra.run.eventSpaceId });
  const ids = created.series
    ? (await ctx.db.select({ id: events.postId }).from(events).where(eq(events.seriesId, created.series.id))).map((r) => r.id)
    : [created.id];
  await ctx.db
    .insert(courseRunEvents)
    .values(ids.map((eventId) => ({ eventId, runId: ra.run.id, weekId: created.series ? null : weekId })))
    .onConflictDoNothing();
  return created;
}

/** Attaches one of the run's events to a week (null: placed by its date). */
export async function attachRunEvent(ctx: Ctx, input: { runId: string; eventId: string; weekId: string | null }) {
  const ra = await loadRun(ctx, input.runId);
  if (!ra.teaches || ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only the run's instructors and TAs (people) arrange its events", "RUNS_INSTRUCTORS_TAS_PEOPLE_ARRANGE_EVENTS");
  const [event] = await ctx.db.select({ spaceId: events.spaceId }).from(events).where(eq(events.postId, input.eventId));
  if (!event || event.spaceId !== ra.run.eventSpaceId) throw new DomainError("BAD_REQUEST", "Only events in the run's event space belong to the run", "EVENTS_RUNS_EVENT_SPACE_BELONG_RUN");
  const weekId = await checkWeek(ctx.db, ra.run.id, input.weekId);
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(courseRunEvents)
      .values({ eventId: input.eventId, runId: ra.run.id, weekId })
      .onConflictDoUpdate({ target: courseRunEvents.eventId, set: { weekId } });
    await audit(ctx, tx, "courseRuns.attachEvent", "course_run", ra.run.id, { courseId: ra.run.courseId, eventId: input.eventId, weekId });
  });
  return getRun(ctx, ra.run.id);
}

// --- Enrollment ----------------------------------------------------------------------------------

/**
 * Puts a member in a run, inside a transaction: the run's roster, the course (students get a grant tied to the run;
 * a TA or instructor without a course role gets one), the course space (so a private course shows), and the run's
 * two spaces. The event invitations follow from the event space's membership.
 */
async function admitToRun(tx: Tx, run: Run, actorId: string, role: CourseRole, source: RunMember["source"]) {
  const existing = await enrollmentOf(tx, run.courseId, actorId);
  if (role === "student") {
    if (existing?.runId && existing.runId !== run.id) throw new DomainError("CONFLICT", "Already in another run of this course; leave it first", "ALREADY_ANOTHER_RUN_COURSE_LEAVE");
    if (existing) await tx.update(courseEnrollments).set({ runId: run.id }).where(and(eq(courseEnrollments.courseId, run.courseId), eq(courseEnrollments.actorId, actorId)));
    else await tx.insert(courseEnrollments).values({ courseId: run.courseId, actorId, role: "student", source: "run", runId: run.id });
  } else if (!existing) {
    await tx.insert(courseEnrollments).values({ courseId: run.courseId, actorId, role, source: "run", runId: run.id });
  } else if (existing.role === "student") {
    await tx.update(courseEnrollments).set({ role }).where(and(eq(courseEnrollments.courseId, run.courseId), eq(courseEnrollments.actorId, actorId)));
  }
  await tx.insert(spaceMembers).values({ spaceId: run.courseId, actorId, source: "manual" }).onConflictDoNothing();
  const spaceRole = spaceRoleFor(role);
  for (const spaceId of [run.spaceId, run.eventSpaceId]) {
    if (!spaceId) continue;
    await tx
      .insert(spaceMembers)
      .values({ spaceId, actorId, role: spaceRole, source: "manual" })
      .onConflictDoUpdate({ target: [spaceMembers.spaceId, spaceMembers.actorId], set: { role: spaceRole } });
  }
  const now = new Date();
  await tx
    .insert(courseRunMembers)
    .values({ runId: run.id, actorId, role, status: "enrolled", source, enrolledAt: now, statusAt: now })
    .onConflictDoUpdate({ target: [courseRunMembers.runId, courseRunMembers.actorId], set: { role, status: "enrolled", source, enrolledAt: now, statusAt: now } });
  // A student is in one run of a course: their places on other runs' waitlists go.
  if (role === "student") await leaveOtherWaitlists(tx, run, [actorId]);
}

async function leaveOtherWaitlists(tx: Tx, run: Run, actorIds: string[]) {
  if (actorIds.length === 0) return;
  const otherRuns = tx.select({ id: courseRuns.id }).from(courseRuns).where(and(eq(courseRuns.courseId, run.courseId), ne(courseRuns.id, run.id)));
  await tx
    .update(courseRunMembers)
    .set({ status: "withdrawn", statusAt: new Date() })
    .where(and(inArray(courseRunMembers.actorId, actorIds), eq(courseRunMembers.status, "waitlisted"), inArray(courseRunMembers.runId, otherRuns)));
}

/**
 * Takes a member out of a run: the course grant that came with the run goes (a course they had before stays, just
 * no longer tied to the run), and so do the run's spaces, which withdraws their event invitations and RSVPs.
 */
async function dropFromRun(tx: Tx, run: Run, actorId: string, status: "removed" | "withdrawn") {
  await tx.update(courseRunMembers).set({ status, statusAt: new Date() }).where(and(eq(courseRunMembers.runId, run.id), eq(courseRunMembers.actorId, actorId)));
  const enrollment = await enrollmentOf(tx, run.courseId, actorId);
  if (enrollment?.runId === run.id) {
    const where = and(eq(courseEnrollments.courseId, run.courseId), eq(courseEnrollments.actorId, actorId));
    if (enrollment.source === "run") await tx.delete(courseEnrollments).where(where);
    else await tx.update(courseEnrollments).set({ runId: null }).where(where);
  }
  const ids = [run.spaceId, run.eventSpaceId].filter((id): id is string => !!id);
  if (ids.length) await tx.delete(spaceMembers).where(and(eq(spaceMembers.actorId, actorId), inArray(spaceMembers.spaceId, ids)));
}

/** Students enrolled in a run, with the run row locked so seats are taken one at a time. */
async function lockSeats(tx: Tx, runId: string) {
  const [run] = await tx.select().from(courseRuns).where(eq(courseRuns.id, runId)).for("update");
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(courseRunMembers)
    .where(and(eq(courseRunMembers.runId, runId), eq(courseRunMembers.role, "student"), eq(courseRunMembers.status, "enrolled")));
  const enrolled = row?.n ?? 0;
  return { run: run!, enrolled, free: run!.capacity === null ? Number.MAX_SAFE_INTEGER : Math.max(0, run!.capacity - enrolled) };
}

/** Who a run's notices come from: its first instructor, else the course's voice. */
async function runVoice(conn: Conn, run: Run, fallback: string) {
  const [row] = await conn
    .select({ id: courseRunMembers.actorId })
    .from(courseRunMembers)
    .where(and(eq(courseRunMembers.runId, run.id), eq(courseRunMembers.role, "instructor"), eq(courseRunMembers.status, "enrolled")))
    .orderBy(asc(courseRunMembers.enrolledAt))
    .limit(1);
  return row?.id ?? fallback;
}

/** The people who teach a run (its instructors and TAs, and the course's), for notices about applications and summaries. */
async function runTeacherIds(conn: Conn, run: Run, roles: CourseRole[] = ["instructor"]) {
  const [own, course] = await Promise.all([
    conn.select({ id: courseRunMembers.actorId }).from(courseRunMembers).where(and(eq(courseRunMembers.runId, run.id), eq(courseRunMembers.status, "enrolled"), inArray(courseRunMembers.role, roles))),
    conn.select({ id: courseEnrollments.actorId }).from(courseEnrollments).where(and(eq(courseEnrollments.courseId, run.courseId), inArray(courseEnrollments.role, roles))),
  ]);
  return [...new Set([...own, ...course].map((r) => r.id))];
}

/**
 * Lets students in from the waitlist, oldest first, while seats are free. Someone who got into another run of the
 * course in the meantime keeps their place there and leaves this waitlist; the seat goes to the next in line.
 * Returns who got in.
 */
async function promoteRunWaitlist(ctx: Ctx, tx: Tx, run: Run) {
  const seats = await lockSeats(tx, run.id);
  if (seats.free <= 0) return [];
  const next = await tx
    .select({ actorId: courseRunMembers.actorId })
    .from(courseRunMembers)
    .where(and(eq(courseRunMembers.runId, run.id), eq(courseRunMembers.status, "waitlisted")))
    .orderBy(asc(courseRunMembers.statusAt))
    .limit(1000);
  const ids: string[] = [];
  const elsewhere: string[] = [];
  for (const { actorId } of next) {
    if (ids.length >= seats.free) break;
    const other = await enrollmentOf(tx, run.courseId, actorId);
    if (other?.runId && other.runId !== run.id) {
      elsewhere.push(actorId);
      continue;
    }
    await admitToRun(tx, seats.run, actorId, "student", "waitlist");
    ids.push(actorId);
  }
  if (elsewhere.length) {
    await tx
      .update(courseRunMembers)
      .set({ status: "withdrawn", statusAt: new Date() })
      .where(and(eq(courseRunMembers.runId, run.id), inArray(courseRunMembers.actorId, elsewhere), eq(courseRunMembers.status, "waitlisted")));
  }
  if (ids.length) {
    await notify(tx, { recipientIds: ids, actorId: await runVoice(tx, run, ctx.viewer.id), type: "course_run.promoted", subjectType: "course_run", subjectId: run.id, spaceId: run.courseId, data: await runLabel(tx, run) });
    await audit(ctx, tx, "courseRuns.promote", "course_run", run.id, { courseId: run.courseId, actorIds: ids });
  }
  return ids;
}

async function runLabel(conn: Conn, run: Run) {
  const [course] = await conn
    .select({ name: spaces.name, language: communities.defaultLanguage })
    .from(spaces)
    .innerJoin(communities, eq(communities.id, spaces.communityId))
    .where(eq(spaces.id, run.courseId));
  const courseName = course?.name ?? translate(emailLanguage(course?.language), /* i18n */ { id: "Course", comment: "Stands in for a course whose name is unknown" });
  return { name: `${courseName} · ${run.title}`, courseId: run.courseId, runId: run.id };
}

/**
 * Brings members' event invitations in line right away (the outbox handler does the same later; it is idempotent):
 * people who got in are invited to every upcoming event of the run, people who left lose theirs.
 */
async function syncRunEvents(ctx: Ctx, run: Run, actorIds: string[]) {
  if (!run.eventSpaceId) return;
  for (const actorId of new Set(actorIds)) await syncEventMembership(ctx.db, run.eventSpaceId, actorId);
}

/**
 * Enroll myself in an open run. While seats last I am in (the course is mine for the run, I join its spaces and get
 * every upcoming event's invitation); when it is full I join the waitlist and get in, in order, when a seat frees up.
 */
export async function enrollInRun(ctx: Ctx, runId: string) {
  const ra = await loadRun(ctx, runId, "courseRuns.enroll");
  if (ra.enrolled) return getRun(ctx, runId);
  const gate = enrollGate(ra);
  if (gate) throw gateError(ra, gate);
  if (ra.run.admission === "application") throw new DomainError("BAD_REQUEST", "This run takes applications; apply instead", "RUN_TAKES_APPLICATIONS_APPLY_INSTEAD");
  const got = await ctx.db.transaction(async (tx) => {
    const seats = await lockSeats(tx, ra.run.id);
    const label = await runLabel(tx, ra.run);
    const voice = await runVoice(tx, ra.run, ctx.viewer.id);
    if (seats.free > 0) {
      await admitToRun(tx, seats.run, ctx.viewer.id, "student", "self");
      await notify(tx, { recipientIds: [ctx.viewer.id], actorId: voice, type: "course_run.enrolled", subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: label });
      await audit(ctx, tx, "courseRuns.enroll", "course_run", ra.run.id, { courseId: ra.run.courseId, access: [{ actorId: ctx.viewer.id, gained: [ra.run.spaceId, ra.run.eventSpaceId].filter(Boolean), lost: [] }] });
      return true;
    }
    await waitlist(tx, ra.run.id, ctx.viewer.id, "self");
    await notify(tx, { recipientIds: [ctx.viewer.id], actorId: voice, type: "course_run.waitlisted", subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: label });
    await audit(ctx, tx, "courseRuns.waitlist", "course_run", ra.run.id, { courseId: ra.run.courseId });
    return false;
  });
  if (got) await syncRunEvents(ctx, ra.run, [ctx.viewer.id]);
  return getRun(ctx, runId);
}

async function waitlist(tx: Tx, runId: string, actorId: string, source: RunMember["source"]) {
  const now = new Date();
  await tx
    .insert(courseRunMembers)
    .values({ runId, actorId, role: "student", status: "waitlisted", source, statusAt: now })
    .onConflictDoUpdate({ target: [courseRunMembers.runId, courseRunMembers.actorId], set: { role: "student", status: "waitlisted", source, statusAt: now } });
}

/** Checks answers against the questions: every required one answered, ratings 1–5. Answers keep their prompt. */
function checkAnswers(questions: RunQuestion[], answers: { questionId: string; answer: string }[]) {
  const given = new Map(answers.map((a) => [a.questionId, a.answer.trim()]));
  for (const id of given.keys()) if (!questions.some((q) => q.id === id)) throw new DomainError("BAD_REQUEST", "Unknown question", "UNKNOWN_QUESTION");
  return questions.flatMap((q) => {
    const answer = given.get(q.id) ?? "";
    if (!answer) {
      if (q.required) throw new DomainError("BAD_REQUEST", `Please answer "${q.prompt}"`, "ANSWER_REQUIRED", { question: q.prompt });
      return [];
    }
    if (q.kind === "rating" && !/^[1-5]$/.test(answer)) throw new DomainError("BAD_REQUEST", `"${q.prompt}" takes a rating from 1 to 5`, "RATING_RANGE", { question: q.prompt });
    return [{ questionId: q.id, prompt: q.prompt, answer: answer.slice(0, 5000) }];
  });
}

/** Apply to a run that takes applications. The run's instructors hear about it and decide (agents may suggest). */
export async function applyToRun(ctx: Ctx, input: { runId: string; answers: { questionId: string; answer: string }[] }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.enroll");
  if (ra.enrolled) throw new DomainError("CONFLICT", "Already in this run", "ALREADY_RUN");
  const gate = enrollGate(ra);
  if (gate) throw gateError(ra, gate);
  if (ra.run.admission !== "application") throw new DomainError("BAD_REQUEST", "This run does not take applications", "RUN_DOES_NOT_TAKE_APPLICATIONS");
  const answers = checkAnswers(ra.run.applicationQuestions, input.answers);
  await ctx.db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .insert(courseRunMembers)
      .values({ runId: ra.run.id, actorId: ctx.viewer.id, role: "student", status: "applied", source: "application", answers, statusAt: now })
      .onConflictDoUpdate({
        target: [courseRunMembers.runId, courseRunMembers.actorId],
        set: { role: "student", status: "applied", source: "application", answers, suggestion: null, reviewNote: null, decidedById: null, decidedAt: null, statusAt: now },
      });
    await notify(tx, {
      recipientIds: await runTeacherIds(tx, ra.run),
      actorId: ctx.viewer.id,
      type: "course_run.applied",
      subjectType: "course_run",
      subjectId: ra.run.id,
      spaceId: ra.run.courseId,
      data: await runLabel(tx, ra.run),
    });
    await audit(ctx, tx, "courseRuns.apply", "course_run", ra.run.id, { courseId: ra.run.courseId });
  });
  return getRun(ctx, ra.run.id);
}

/** Leave a run (or withdraw an application, or leave the waitlist). A freed seat goes to the waitlist. */
export async function leaveRun(ctx: Ctx, runId: string) {
  const ra = await loadRun(ctx, runId, "courseRuns.enroll");
  const m = ra.member;
  if (!m || !["enrolled", "applied", "waitlisted"].includes(m.status)) throw new DomainError("BAD_REQUEST", "You are not in this run", "NOT_IN_RUN");
  const promoted = await ctx.db.transaction(async (tx) => {
    if (m.status === "enrolled") await dropFromRun(tx, ra.run, ctx.viewer.id, "withdrawn");
    else await tx.update(courseRunMembers).set({ status: "withdrawn", statusAt: new Date() }).where(and(eq(courseRunMembers.runId, ra.run.id), eq(courseRunMembers.actorId, ctx.viewer.id)));
    await audit(ctx, tx, "courseRuns.leave", "course_run", ra.run.id, { courseId: ra.run.courseId, previous: m.status });
    return m.status === "enrolled" && m.role === "student" ? promoteRunWaitlist(ctx, tx, ra.run) : [];
  });
  await syncRunEvents(ctx, ra.run, [ctx.viewer.id, ...promoted]);
  return getRun(ctx, runId);
}

// --- Managing the roster -------------------------------------------------------------------------

async function presentMembers(ctx: Ctx, rows: RunMember[]) {
  const people = await loadActorSummaries(ctx, rows.flatMap((r) => [r.actorId, r.suggestion?.actorId ?? null, r.decidedById]));
  return rows.flatMap((r) => {
    const actor = people.get(r.actorId);
    if (!actor) return [];
    return [
      {
        actor,
        role: r.role,
        status: r.status,
        source: r.source,
        answers: r.answers,
        suggestion: r.suggestion ? { verdict: r.suggestion.verdict, reason: r.suggestion.reason, by: people.get(r.suggestion.actorId) ?? null, at: new Date(r.suggestion.at) } : null,
        reviewNote: r.reviewNote,
        decidedBy: r.decidedById ? (people.get(r.decidedById) ?? null) : null,
        enrolledAt: r.enrolledAt,
        statusAt: r.statusAt,
      },
    ];
  });
}

/** The roster, the waitlist (in order) and applications, for those who teach the run. */
export async function listRunMembers(ctx: Ctx, input: { runId: string; status?: RunMember["status"] }) {
  const ra = await loadRun(ctx, input.runId);
  if (!ra.teaches) throw new DomainError("FORBIDDEN", "Only the run's instructors and TAs see its roster", "RUNS_INSTRUCTORS_TAS_SEE_ROSTER");
  const rows = await ctx.db
    .select()
    .from(courseRunMembers)
    .where(and(eq(courseRunMembers.runId, ra.run.id), input.status ? eq(courseRunMembers.status, input.status) : undefined))
    .orderBy(asc(courseRunMembers.statusAt));
  return { items: await presentMembers(ctx, rows) };
}

async function loadActive(ctx: Ctx, actorIds: string[]) {
  const unique = [...new Set(actorIds)];
  const rows = unique.length
    ? await ctx.db
        .select({ id: actors.id, kind: actors.kind })
        .from(actors)
        .where(and(inArray(actors.id, unique), eq(actors.communityId, ctx.viewer.communityId), eq(actors.status, "active")))
    : [];
  if (rows.length !== unique.length) throw new DomainError("BAD_REQUEST", "Every member must be an active member of this community", "EVERY_MEMBER_MUST_ACTIVE_MEMBER_COMMUNITY");
  return rows;
}

/**
 * Puts members in the run by hand (instructors and admins, people): students (a grant that bypasses capacity and
 * admission), or instructors and TAs (an agent can be a TA, never an instructor).
 */
export async function addRunMembers(ctx: Ctx, input: { runId: string; actorIds: string[]; role?: CourseRole }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  const role = input.role ?? "student";
  const people = await loadActive(ctx, input.actorIds);
  if (role === "instructor" && people.some((p) => p.kind === "agent")) throw new DomainError("BAD_REQUEST", "An agent can be a TA, not an instructor", "AGENT_TA_NOT_INSTRUCTOR");
  await ctx.db.transaction(async (tx) => {
    const seats = await lockSeats(tx, ra.run.id);
    for (const p of people) await admitToRun(tx, seats.run, p.id, role, "manual");
    await notify(tx, { recipientIds: people.map((p) => p.id), actorId: ctx.viewer.id, type: "course_run.enrolled", subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: { ...(await runLabel(tx, ra.run)), role } });
    await audit(ctx, tx, "courseRuns.addMembers", "course_run", ra.run.id, {
      courseId: ra.run.courseId,
      role,
      actorIds: people.map((p) => p.id),
      access: people.map((p) => ({ actorId: p.id, gained: [ra.run.spaceId, ra.run.eventSpaceId].filter(Boolean), lost: [] })),
    });
  });
  await syncRunEvents(ctx, ra.run, people.map((p) => p.id));
  return { ok: true as const };
}

/**
 * Removes someone from the run (instructors and admins, people): a student loses the course grant that came with
 * the run, the run's spaces, and every invitation and RSVP to its events; an application or waitlist place is
 * cancelled. A freed seat goes to the waitlist.
 */
export async function removeRunMember(ctx: Ctx, input: { runId: string; actorId: string }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  const m = await runMemberOf(ctx.db, ra.run.id, input.actorId);
  if (!m || !["enrolled", "applied", "waitlisted"].includes(m.status)) throw new DomainError("NOT_FOUND", "Not in this run", "NOT_IN_RUN");
  const promoted = await ctx.db.transaction(async (tx) => {
    if (m.status === "enrolled") {
      await dropFromRun(tx, ra.run, input.actorId, "removed");
      await notify(tx, { recipientIds: [input.actorId], actorId: ctx.viewer.id, type: "course_run.removed", subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: await runLabel(tx, ra.run) });
    } else {
      await tx.update(courseRunMembers).set({ status: "removed", statusAt: new Date(), decidedById: ctx.viewer.id, decidedAt: new Date() }).where(and(eq(courseRunMembers.runId, ra.run.id), eq(courseRunMembers.actorId, input.actorId)));
    }
    await audit(ctx, tx, "courseRuns.removeMember", "course_run", ra.run.id, {
      courseId: ra.run.courseId,
      actorId: input.actorId,
      previous: m.status,
      ...(m.status === "enrolled" ? { access: [{ actorId: input.actorId, gained: [], lost: [ra.run.spaceId, ra.run.eventSpaceId].filter(Boolean) }] } : {}),
    });
    return m.status === "enrolled" && m.role === "student" ? promoteRunWaitlist(ctx, tx, ra.run) : [];
  });
  await syncRunEvents(ctx, ra.run, [input.actorId, ...promoted]);
  return { ok: true as const };
}

/** An agent's (or a TA's) recommendation on an application, shown on the approval card. It never decides. */
export async function suggestRunApplication(ctx: Ctx, input: { runId: string; actorId: string; verdict: "approve" | "reject"; reason: string }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.suggest");
  assertAgentTeaches(ctx, ra, "courseRuns.suggest");
  const m = await runMemberOf(ctx.db, ra.run.id, input.actorId);
  if (!m || m.status !== "applied") throw new DomainError("NOT_FOUND", "No pending application", "NO_PENDING_APPLICATION");
  const suggestion = { verdict: input.verdict, reason: input.reason.trim(), actorId: ctx.viewer.id, at: new Date().toISOString() };
  await ctx.db.transaction(async (tx) => {
    await tx.update(courseRunMembers).set({ suggestion }).where(and(eq(courseRunMembers.runId, ra.run.id), eq(courseRunMembers.actorId, input.actorId)));
    await audit(ctx, tx, "courseRuns.suggest", "course_run", ra.run.id, { courseId: ra.run.courseId, applicantId: input.actorId, verdict: input.verdict });
  });
  return { ok: true as const };
}

/**
 * Approve or reject an application (instructors and admins, people; agents only suggest). Approved applicants get
 * in while seats last, else they join the waitlist.
 */
export async function reviewRunApplication(ctx: Ctx, input: { runId: string; actorId: string; decision: "approve" | "reject"; note?: string | null }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  const m = await runMemberOf(ctx.db, ra.run.id, input.actorId);
  if (!m || m.status !== "applied") throw new DomainError("CONFLICT", "This application was already decided", "APPLICATION_WAS_ALREADY_DECIDED");
  const got = await ctx.db.transaction(async (tx) => {
    const seats = await lockSeats(tx, ra.run.id);
    const label = await runLabel(tx, ra.run);
    const decided = { decidedById: ctx.viewer.id, decidedAt: new Date(), reviewNote: input.note?.trim() || null };
    const where = and(eq(courseRunMembers.runId, ra.run.id), eq(courseRunMembers.actorId, input.actorId));
    let type = "course_run.rejected";
    let admitted = false;
    if (input.decision === "reject") {
      await tx.update(courseRunMembers).set({ status: "rejected", statusAt: new Date(), ...decided }).where(where);
    } else if (seats.free > 0) {
      await admitToRun(tx, seats.run, input.actorId, "student", "application");
      await tx.update(courseRunMembers).set(decided).where(where);
      type = "course_run.approved";
      admitted = true;
    } else {
      await waitlist(tx, ra.run.id, input.actorId, "application");
      await tx.update(courseRunMembers).set(decided).where(where);
      type = "course_run.waitlisted";
    }
    await notify(tx, { recipientIds: [input.actorId], actorId: ctx.viewer.id, type, subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: { ...label, note: decided.reviewNote } });
    await audit(ctx, tx, `courseRuns.${input.decision}`, "course_run", ra.run.id, { courseId: ra.run.courseId, applicantId: input.actorId, waitlisted: input.decision === "approve" && !admitted });
    return admitted;
  });
  if (got) await syncRunEvents(ctx, ra.run, [input.actorId]);
  return { ok: true as const, status: got ? ("enrolled" as const) : input.decision === "approve" ? ("waitlisted" as const) : ("rejected" as const) };
}

/**
 * Bulk seats for a private or company run: an admin gives seats to a list of emails. Members with that email are
 * enrolled; new emails become invited (unclaimed) members, already admitted and enrolled, who get an email to claim
 * their profile by signing in with that address. Seats count against the capacity.
 */
export async function addRunSeats(ctx: Ctx, input: { runId: string; invitees: { email: string; name?: string | null }[] }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.manage");
  assertManager(ctx, ra);
  if (input.invitees.length > MAX_RUN_SEATS) throw new DomainError("BAD_REQUEST", `At most ${MAX_RUN_SEATS} seats at a time`, "TOO_MANY_SEATS_AT_ONCE", { max: MAX_RUN_SEATS });
  const skipped: { email: string; reason: "invalid" | "duplicate" | "inactive" | "already_enrolled" | "other_run" }[] = [];
  const wanted = new Map<string, string | null>();
  for (const i of input.invitees) {
    const email = i.email.trim().toLowerCase();
    if (!EMAIL.test(email)) skipped.push({ email: i.email, reason: "invalid" });
    else if (wanted.has(email)) skipped.push({ email, reason: "duplicate" });
    else wanted.set(email, i.name?.trim() || null);
  }
  const existing = wanted.size
    ? await ctx.db
        .select({ id: actors.id, email: actors.email, status: actors.status })
        .from(actors)
        .where(and(eq(actors.communityId, ctx.viewer.communityId), inArray(sql`lower(${actors.email})`, [...wanted.keys()])))
    : [];
  const members: { id: string; email: string }[] = [];
  for (const a of existing) {
    const email = a.email!.toLowerCase();
    wanted.delete(email);
    if (a.status !== "active") {
      skipped.push({ email, reason: "inactive" });
      continue;
    }
    const m = await runMemberOf(ctx.db, ra.run.id, a.id);
    const other = await enrollmentOf(ctx.db, ra.run.courseId, a.id);
    if (m?.status === "enrolled") skipped.push({ email, reason: "already_enrolled" });
    else if (other?.runId && other.runId !== ra.run.id) skipped.push({ email, reason: "other_run" });
    else members.push({ id: a.id, email });
  }
  // Creating members is for community admins (the same rule as inviting by email).
  if (wanted.size && ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only community admins give seats to people who are not members yet", "COMMUNITY_ADMINS_GIVE_SEATS_PEOPLE_WHO");
  const seatsNeeded = members.length + wanted.size;
  const result = await ctx.db.transaction(async (tx) => {
    const seats = await lockSeats(tx, ra.run.id);
    if (seatsNeeded > seats.free) throw new DomainError("BAD_REQUEST", `Only ${seats.free} seats left in this run; raise its capacity first`, "RUN_SEATS_LEFT", { free: seats.free });
    const created: { id: string; email: string }[] = [];
    for (const [email, name] of wanted) {
      const local = email.split("@")[0]!;
      const [actor] = await tx
        .insert(actors)
        .values({ communityId: ctx.viewer.communityId, kind: "human", email, handle: await freeHandle(tx, ctx.viewer.communityId, local), displayName: name ?? local })
        .returning();
      await admitMember(tx, actor!);
      created.push({ id: actor!.id, email });
    }
    for (const p of [...members, ...created]) await admitToRun(tx, seats.run, p.id, "student", "seat");
    const label = await runLabel(tx, ra.run);
    await notify(tx, { recipientIds: members.map((m) => m.id), actorId: ctx.viewer.id, type: "course_run.enrolled", subjectType: "course_run", subjectId: ra.run.id, spaceId: ra.run.courseId, data: label });
    await audit(ctx, tx, "courseRuns.seats", "course_run", ra.run.id, {
      courseId: ra.run.courseId,
      enrolled: members.length,
      invited: created.length,
      access: [...members, ...created].map((p) => ({ actorId: p.id, gained: [ra.run.spaceId, ra.run.eventSpaceId].filter(Boolean), lost: [] })),
    });
    return { created, label };
  });
  await syncRunEvents(ctx, ra.run, [...members, ...result.created].map((p) => p.id));
  // Invited members get an email to claim their profile (and their seat) by signing in with that address.
  const undelivered: string[] = [];
  if (result.created.length) {
    const [community] = await ctx.db.select({ name: communities.name }).from(communities).where(eq(communities.id, ctx.viewer.communityId));
    const send = ctx.sendEmail ?? ((m: EmailMessage) => logTransport.send({ ...m, from: "", html: "", headers: {} }));
    const languages = await actorLanguages(ctx.db, result.created.map((member) => member.id));
    for (const { email, id } of result.created) {
      const url = absoluteWebLink(ctx.webUrl, `/login?mode=otp&email=${encodeURIComponent(email)}`);
      const language = languages.get(id) ?? "en";
      const communityName = community?.name ?? translate(language, /* i18n */ { id: "The community", comment: "Stands in for a community whose name is unknown, at the start of a sentence" });
      try {
        await send({
          to: email,
          language,
          subject: translate(language, /* i18n */ { id: "You have a seat in {course}" }, { course: result.label.name }),
          text: [
            translate(language, /* i18n */ { id: "{community} gave you access to {course}. Your course, discussions, and event invitations are waiting." }, { community: communityName, course: result.label.name }),
            ...(url ? ["", actionLine(language, translate(language, /* i18n */ { id: "Start learning" }), url)] : []),
            "",
            translate(language, /* i18n */ { id: "Get a code using this email address to sign in." }),
          ].join("\n"),
          communityId: ctx.viewer.communityId,
        });
      } catch (e) {
        console.error(`[email] seat invite to ${email} failed`, e);
        undelivered.push(email);
      }
    }
  }
  return { enrolled: members.map((m) => m.email), invited: result.created.map((c) => c.email), skipped, undelivered };
}

// --- Reflections and the survey ------------------------------------------------------------------

/** A student answers a reflection (goals, mid-point, final) or the survey; they can revise it. */
export async function submitRunResponse(ctx: Ctx, input: { runId: string; kind: RunFormKind; answers: { questionId: string; answer: string }[] }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.respond");
  if (!ra.enrolled || ra.member?.role !== "student") throw new DomainError("FORBIDDEN", "Reflections are for the run's students", "REFLECTIONS_RUNS_STUDENTS");
  const opensAt = formOpensAt(ra.run, input.kind);
  if (opensAt && opensAt.getTime() > Date.now()) throw new DomainError("BAD_REQUEST", `This form opens on ${opensAt.toISOString()}`, "FORM_OPENS_AT", { date: opensAt.toISOString() });
  const answers = checkAnswers(formsOf(ra.run)[input.kind], input.answers);
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(courseRunResponses)
      .values({ runId: ra.run.id, actorId: ctx.viewer.id, kind: input.kind, answers })
      .onConflictDoUpdate({ target: [courseRunResponses.runId, courseRunResponses.actorId, courseRunResponses.kind], set: { answers } });
    await audit(ctx, tx, "courseRuns.respond", "course_run", ra.run.id, { courseId: ra.run.courseId, kind: input.kind });
  });
  return getRun(ctx, ra.run.id);
}

/**
 * Reflections and survey results for those who teach (an agent TA included): per form, how many students answered,
 * each rating question's average and spread, and every text answer with its author; plus agent summaries.
 */
export async function runResponses(ctx: Ctx, runId: string) {
  const ra = await loadRun(ctx, runId);
  if (!ra.teaches) throw new DomainError("FORBIDDEN", "Only the run's instructors and TAs read reflections", "RUNS_INSTRUCTORS_TAS_READ_REFLECTIONS");
  const [rows, counts, suggestions] = await Promise.all([
    ctx.db.select().from(courseRunResponses).where(eq(courseRunResponses.runId, ra.run.id)).orderBy(asc(courseRunResponses.submittedAt)),
    runCounts(ctx.db, [ra.run.id]),
    ctx.db.select().from(courseRunSuggestions).where(and(eq(courseRunSuggestions.runId, ra.run.id), ne(courseRunSuggestions.status, "dismissed"))).orderBy(desc(courseRunSuggestions.createdAt)),
  ]);
  const people = await loadActorSummaries(ctx, [...rows.map((r) => r.actorId), ...suggestions.map((s) => s.suggestedById)]);
  const forms = formsOf(ra.run, await viewerLanguage(ctx));
  return {
    students: counts.get(ra.run.id)!.enrolled,
    forms: RUN_FORM_KINDS.map((kind) => {
      const mine = rows.filter((r) => r.kind === kind);
      return {
        kind,
        responses: mine.length,
        questions: forms[kind].map((q) => {
          const answers = mine.flatMap((r) => r.answers.filter((a) => a.questionId === q.id).map((a) => ({ actor: people.get(r.actorId)!, answer: a.answer })));
          const ratings = q.kind === "rating" ? answers.map((a) => Number(a.answer)).filter((n) => n >= 1 && n <= 5) : [];
          return {
            id: q.id,
            prompt: q.prompt,
            kind: q.kind,
            answered: answers.length,
            average: ratings.length ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : null,
            distribution: q.kind === "rating" ? [1, 2, 3, 4, 5].map((v) => ratings.filter((r) => r === v).length) : null,
            answers: q.kind === "text" ? answers : [],
          };
        }),
      };
    }),
    suggestions: suggestions.map((s) => ({ id: s.id, kind: s.kind, body: s.body, status: s.status, suggestedBy: people.get(s.suggestedById)!, createdAt: s.createdAt })),
  };
}

/** An agent TA's summary of the reflections, for instructors only: a suggestion they keep or dismiss. */
export async function suggestReflectionSummary(ctx: Ctx, input: { runId: string; body: string }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.suggest");
  assertAgentTeaches(ctx, ra, "courseRuns.suggest");
  const body = input.body.trim();
  if (!body) throw new DomainError("BAD_REQUEST", "The summary is empty", "SUMMARY_EMPTY");
  const id = await ctx.db.transaction(async (tx) => {
    const [row] = await tx.insert(courseRunSuggestions).values({ runId: ra.run.id, body, suggestedById: ctx.viewer.id }).returning({ id: courseRunSuggestions.id });
    await notify(tx, {
      recipientIds: await runTeacherIds(tx, ra.run),
      actorId: ctx.viewer.id,
      type: "course_run.summary_suggested",
      subjectType: "course_run",
      subjectId: ra.run.id,
      spaceId: ra.run.courseId,
      data: await runLabel(tx, ra.run),
    });
    await audit(ctx, tx, "courseRuns.suggestSummary", "course_run", ra.run.id, { courseId: ra.run.courseId, suggestionId: row!.id });
    return row!.id;
  });
  return { id };
}

/** Keep or dismiss an agent's summary (people who teach the run). */
export async function decideRunSuggestion(ctx: Ctx, input: { runId: string; suggestionId: string; decision: "keep" | "dismiss" }) {
  const ra = await loadRun(ctx, input.runId);
  if (!ra.teaches || ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "People who teach the run decide", "PEOPLE_WHO_TEACH_RUN_DECIDE");
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .update(courseRunSuggestions)
      .set({ status: input.decision === "keep" ? "kept" : "dismissed", decidedById: ctx.viewer.id, decidedAt: new Date() })
      .where(and(eq(courseRunSuggestions.id, input.suggestionId), eq(courseRunSuggestions.runId, ra.run.id)))
      .returning();
    if (!row) throw new DomainError("NOT_FOUND", "Suggestion not found", "SUGGESTION_NOT_FOUND");
    await audit(ctx, tx, `courseRuns.${input.decision}Summary`, "course_run", ra.run.id, { courseId: ra.run.courseId, suggestionId: row.id });
  });
  return { ok: true as const };
}

// --- Recaps --------------------------------------------------------------------------------------

/**
 * After one of the run's events ends, a summarizer agent posts its recap to the run's discussion (for students in
 * other time zones). It is a chat message by the agent, so it carries the agent badge; no model is called here, the
 * agent brings the text. Agents need a key naming `courseRuns.recap` and a TA role; people who teach may post one
 * too. One recap per event.
 */
export async function postRunRecap(ctx: Ctx, input: { runId: string; eventId: string; body: string }) {
  const ra = await loadRun(ctx, input.runId, "courseRuns.recap");
  assertAgentTeaches(ctx, ra, "courseRuns.recap");
  const { run } = ra;
  const [row] = await ctx.db.select({ event: events, title: posts.title }).from(events).innerJoin(posts, eq(posts.id, events.postId)).where(and(eq(events.postId, input.eventId), isNull(posts.deletedAt)));
  if (!row || row.event.spaceId !== run.eventSpaceId) throw new DomainError("NOT_FOUND", "Event not found in this run", "EVENT_NOT_FOUND_RUN");
  if (row.event.endsAt.getTime() > Date.now()) throw new DomainError("BAD_REQUEST", "Recaps are posted after the event ends", "RECAPS_POSTED_AFTER_EVENT_ENDS");
  const space = run.spaceId ? await findSpace(ctx, run.spaceId) : null;
  if (!space) throw new DomainError("BAD_REQUEST", "This run has no discussion space", "RUN_HAS_NO_DISCUSSION_SPACE");
  const [link] = await ctx.db.select().from(courseRunEvents).where(eq(courseRunEvents.eventId, input.eventId));
  if (link?.recapMessageId) throw new DomainError("CONFLICT", "This event already has a recap", "EVENT_ALREADY_HAS_RECAP");
  const text = input.body.trim();
  if (!text) throw new DomainError("BAD_REQUEST", "The recap is empty", "RECAP_EMPTY");
  const room = await spaceRoomFor(ctx, space);
  const language = await communityLanguage(ctx.db, ctx.viewer.communityId);
  const heading = translate(language, /* i18n */ { id: "Event recap | {event}", comment: "Heading of an event recap posted in a cohort's chat" }, { event: row.title ?? translate(language, /* i18n */ { id: "Event", comment: "Title of an event that has none" }) });
  const body = {
    type: "doc" as const,
    content: [
      { type: "paragraph", content: [{ type: "text", text: heading, marks: [{ type: "bold" }] }] },
      ...text.split(/\n+/).map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })),
      { type: "paragraph", content: [{ type: "text", text: `${ctx.webUrl ?? ""}/events/${input.eventId}` }] },
    ],
  };
  const message = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(chatMessages)
      .values({ roomId: room.id, authorId: ctx.viewer.id, viaAgentId: ctx.viewer.viaAgentId, body, bodyText: toPlainText(body) })
      .returning();
    await tx.update(chatRooms).set({ lastMessageAt: created!.createdAt }).where(eq(chatRooms.id, room.id));
    await tx
      .insert(courseRunEvents)
      .values({ eventId: input.eventId, runId: run.id, recapMessageId: created!.id, recapById: ctx.viewer.id })
      .onConflictDoUpdate({ target: courseRunEvents.eventId, set: { recapMessageId: created!.id, recapById: ctx.viewer.id } });
    const members = await tx
      .select({ id: courseRunMembers.actorId })
      .from(courseRunMembers)
      .where(and(eq(courseRunMembers.runId, run.id), eq(courseRunMembers.status, "enrolled")));
    await notify(tx, {
      recipientIds: members.map((m) => m.id),
      actorId: ctx.viewer.id,
      type: "course_run.recap",
      subjectType: "message",
      subjectId: created!.id,
      spaceId: run.spaceId!,
      data: { ...(await runLabel(tx, run)), roomId: room.id, eventTitle: row.title, excerpt: text.slice(0, 140) },
    });
    await audit(ctx, tx, "courseRuns.recap", "course_run", run.id, { courseId: run.courseId, eventId: input.eventId, messageId: created!.id });
    return created!;
  });
  ctx.realtime?.publish(ctx.viewer.communityId, { type: "message.created", roomId: room.id, messageId: message.id, parentId: null, actorId: ctx.viewer.id });
  return { messageId: message.id, roomId: room.id, spaceId: space.id };
}

/** The runs the viewer is in (enrolled, waitlisted or applying), for "My courses". */
export async function myRuns(ctx: Ctx) {
  assertScope(ctx, "courseRuns.read");
  const rows = await ctx.db
    .select({ run: courseRuns, member: courseRunMembers })
    .from(courseRunMembers)
    .innerJoin(courseRuns, eq(courseRuns.id, courseRunMembers.runId))
    .innerJoin(spaces, eq(spaces.id, courseRuns.courseId))
    .where(and(eq(courseRunMembers.actorId, ctx.viewer.id), inArray(courseRunMembers.status, ["enrolled", "waitlisted", "applied"]), isNull(spaces.deletedAt), eq(spaces.communityId, ctx.viewer.communityId)))
    .orderBy(asc(courseRuns.startsAt));
  const counts = await runCounts(ctx.db, rows.map((r) => r.run.id));
  return { items: rows.map((r) => runSummary(r.run, counts.get(r.run.id)!, r.member)) };
}

