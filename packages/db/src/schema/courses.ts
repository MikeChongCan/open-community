import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { chatMessages } from "./chat";
import { actors, spaces } from "./community";
import { posts, type RichText } from "./content";
import { events } from "./events";

/**
 * Who may take a course, on top of its space's visibility (a secret course space is 404 to non-members, a private
 * one shows its card and lock):
 * - open: every member who can see the course;
 * - private: only members granted it, by hand (an enrollment an instructor or admin made) or through an access
 *   group that covers the course's space;
 * - level: members at gamification level `minLevel` or above;
 * - time: members of the community for `minDaysSinceJoin` days or more;
 * - paid: members who bought it (a `purchase` enrollment, written by a payment module such as commerce-stripe), or who
 *   were granted it like a private course. Joining the community stays free; only the course is sold.
 */
export const courseAccess = pgEnum("course_access", ["open", "private", "level", "time", "paid"]);
/**
 * Which date "N days" drip counts from: the member's enrollment in the course, their admission to the community
 * (Skool), or the start of the run (cohort) they are in (Maven; members outside a run count from their enrollment).
 */
export const courseDripFrom = pgEnum("course_drip_from", ["enrollment", "community_join", "run_start"]);
/** Course roles are separate from community roles. Instructors build and run the course; TAs see everything and help (an agent can be a TA). */
export const courseRole = pgEnum("course_role", ["instructor", "ta", "student"]);
/**
 * self: enrolled themselves; manual: granted by an instructor or admin; access_group: through an access group covering
 * the course space; run: through a run (cohort) of the course, and only while they are in it; purchase: bought it (a
 * payment module grants it, and takes only these away again on a full refund or a dispute).
 */
export const courseEnrollmentSource = pgEnum("course_enrollment_source", ["self", "manual", "access_group", "import", "run", "purchase"]);
/** Section drip: none (open with the course), `days` after the drip date (enrollment or admission), or a fixed `date`. */
export const sectionDrip = pgEnum("section_drip", ["none", "days", "date"]);
export const lessonStatus = pgEnum("lesson_status", ["draft", "published"]);

/**
 * A quiz question. Single and multiple choice are scored against `correctOptionIds` (multiple: exactly that set);
 * short answers against `acceptedAnswers` (trimmed, case-insensitive). Answers and explanations are only sent to
 * those who teach, and to students after an attempt when the quiz gives instant feedback.
 */
export type QuizQuestion = {
  id: string;
  kind: "single" | "multiple" | "short";
  prompt: string;
  options: { id: string; text: string }[];
  correctOptionIds: string[];
  acceptedAnswers: string[];
  explanation?: string | null;
};

/**
 * A lesson's body: a list of blocks. Text blocks hold ProseMirror JSON; the others are custom blocks. New kinds
 * are new `type`s; clients skip types they do not know. Video and embed blocks carry their transcript (pasted or
 * uploaded text), which goes into the lesson's search text.
 * - quiz: questions, a pass mark (percent), an optional retake limit, instant feedback, and an optional gate (the
 *   lessons after it stay locked until the quiz is passed);
 * - assignment: instructions and an optional due date (ISO 8601); submissions are seen by the course (peer review)
 *   or by instructors and TAs only (`visibility`). No grading: a submission is submitted, then reviewed.
 */
export type LessonBlock =
  | { id: string; type: "text"; doc: RichText }
  | {
      id: string;
      type: "video";
      /** A video file or page (YouTube, Vimeo, Bilibili); empty when the block plays a hosted video (`videoId`). */
      url: string;
      /** A hosted video (see `videos`): clients ask the API for a short-lived address to play it. */
      videoId?: string | null;
      title?: string | null;
      durationSeconds?: number | null;
      transcript?: string | null;
    }
  | { id: string; type: "embed"; url: string; title?: string | null; transcript?: string | null }
  | { id: string; type: "file"; url: string; title: string; sizeBytes?: number | null }
  | {
      id: string;
      type: "quiz";
      title?: string | null;
      questions: QuizQuestion[];
      passPercent: number;
      /** null: unlimited attempts. */
      maxAttempts?: number | null;
      instantFeedback: boolean;
      gate: boolean;
    }
  | { id: string; type: "assignment"; title: string; instructions: RichText; dueAt?: string | null; visibility: "course" | "instructors" };

/** Links and files attached to a lesson (Skool: resource links and resource files). */
export type LessonResource = { id: string; kind: "link" | "file"; title: string; url: string };

/** A question and its answer on a course's public sales page. */
export type CourseFaqItem = { question: string; answer: string };

/** A course is a space of type `course`; this row holds its course settings. Its id is the space's id. */
export const courses = pgTable(
  "courses",
  {
    spaceId: uuid()
      .primaryKey()
      .references(() => spaces.id, { onDelete: "cascade" }),
    coverUrl: text(),
    access: courseAccess().notNull().default("open"),
    /** access = level: the gamification level it takes. */
    minLevel: integer().notNull().default(1),
    /** access = time: days since joining the community. */
    minDaysSinceJoin: integer().notNull().default(0),
    /** Lessons open one after another: a lesson unlocks when the previous published one is complete. */
    sequential: boolean().notNull().default(false),
    /** Completing a lesson with a video needs at least `watchThreshold` percent of it watched (reported by the player). */
    requireWatch: boolean().notNull().default(false),
    watchThreshold: integer().notNull().default(90),
    dripFrom: courseDripFrom().notNull().default("enrollment"),
    /** Tell students when a dripped section opens for them (the worker sends it). */
    notifyOnUnlock: boolean().notNull().default(true),
    /** Issue a certificate when a student completes every published lesson and passes every quiz. */
    issueCertificates: boolean().notNull().default(true),
    // Public sales page (/learn/<slug>): what visitors who are not signed in see. Never lesson bodies or video URLs.
    /** The course's address on the public sales page; unique within its community (checked by the core). */
    slug: text(),
    /** Shown to visitors only when on (and the course space is not secret). */
    publicSalesPage: boolean().notNull().default(false),
    subtitle: text(),
    previewVideoUrl: text(),
    /** "What you will learn": one line each. */
    outcomes: jsonb().$type<string[]>().notNull().default([]),
    instructorBio: text(),
    faq: jsonb().$type<CourseFaqItem[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("courses_watch_threshold", sql`${t.watchThreshold} between 1 and 100`), index().on(t.slug)],
);

export const courseSections = pgTable(
  "course_sections",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    title: text().notNull(),
    position: integer().notNull().default(0),
    drip: sectionDrip().notNull().default("none"),
    /** drip = days: 0–999 days after the drip date. */
    dripDays: integer(),
    /** drip = date: opens for everyone at this time. */
    dripAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.courseId, t.position), check("course_sections_drip_days", sql`${t.dripDays} is null or ${t.dripDays} between 0 and 999`)],
);

export const courseLessons = pgTable(
  "course_lessons",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    sectionId: uuid()
      .notNull()
      .references(() => courseSections.id, { onDelete: "cascade" }),
    title: text().notNull(),
    position: integer().notNull().default(0),
    /** Drafts are seen only by instructors, TAs and community staff. Agents' lessons start as drafts; a person publishes. */
    status: lessonStatus().notNull().default("draft"),
    /** Free preview: members who have not enrolled (or cannot) may read it. */
    isPreview: boolean().notNull().default(false),
    blocks: jsonb().$type<LessonBlock[]>().notNull().default([]),
    resources: jsonb().$type<LessonResource[]>().notNull().default([]),
    /** Plain-text projection of the blocks, transcripts included, for search and for the AI TA to cite. */
    bodyText: text().notNull().default(""),
    /** The community post where the lesson is discussed; it keeps its own space's access. */
    discussionPostId: uuid().references(() => posts.id, { onDelete: "set null" }),
    /** Length shown in the outline, set by those who teach; null: the video blocks' durations (reported by the player when unset). */
    durationSeconds: integer(),
    /** Image shown in the outline and on the lesson card; null: none (clients may fall back to the course cover). */
    thumbnailUrl: text(),
    publishedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("course_lessons_duration_seconds", sql`${t.durationSeconds} is null or ${t.durationSeconds} between 0 and 100000`),
    index().on(t.sectionId, t.position),
    index().on(t.courseId, t.status),
    index("course_lessons_search_idx").using("gin", sql`to_tsvector('simple', ${t.title} || ' ' || ${t.bodyText})`),
  ],
);

/** A member's place in a course: their course role, how they got in, and the date drip counts from. */
export const courseEnrollments = pgTable(
  "course_enrollments",
  {
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    role: courseRole().notNull().default("student"),
    source: courseEnrollmentSource().notNull().default("self"),
    /** An admin or instructor released all content for this member: no drip, no sequence. */
    unlockAll: boolean().notNull().default(false),
    /** The run (cohort) a student takes the course in; run-relative drip counts from its start. */
    runId: uuid().references((): AnyPgColumn => courseRuns.id, { onDelete: "set null" }),
    enrolledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Every published lesson complete (cleared when a lesson is unmarked or a new one is published). */
    completedAt: timestamp({ withTimezone: true }),
    lastLessonId: uuid(),
    lastActivityAt: timestamp({ withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.courseId, t.actorId] }), index().on(t.actorId)],
);

/** Per member and lesson: completion and how much of the lesson's video they watched (the player reports it). */
export const lessonProgress = pgTable(
  "lesson_progress",
  {
    lessonId: uuid()
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    /** Highest percentage of the video watched so far, 0–100. */
    watchedPercent: integer().notNull().default(0),
    completedAt: timestamp({ withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.lessonId, t.actorId] }), index().on(t.actorId, t.courseId)],
);

/** Dripped sections whose opening a member has been told about, so the worker tells each member once. */
export const courseUnlockNotices = pgTable(
  "course_unlock_notices",
  {
    sectionId: uuid()
      .notNull()
      .references(() => courseSections.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.sectionId, t.actorId] })],
);

// --- Course operations (#13): quizzes, assignments, certificates, reminders ------------------------

/** One try at a quiz block: the answers given and the score. Retake limits count these rows. */
export const quizAttempts = pgTable(
  "quiz_attempts",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    lessonId: uuid()
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    blockId: text().notNull(),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    answers: jsonb().$type<{ questionId: string; optionIds?: string[]; text?: string }[]>().notNull(),
    correct: integer().notNull(),
    total: integer().notNull(),
    /** Percentage of questions answered correctly, 0–100. */
    score: integer().notNull(),
    passed: boolean().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.lessonId, t.blockId, t.actorId), index().on(t.courseId, t.actorId)],
);

/** draft: autosaved, seen by its author only; submitted: handed in; reviewed: an instructor or TA has looked at it (no grades). */
export const submissionStatus = pgEnum("submission_status", ["draft", "submitted", "reviewed"]);

/**
 * A student's work for an assignment block, one per student and block. A dedicated table rather than a post: its
 * visibility follows the assignment (the course, or instructors only), drafts autosave, and it has a review status.
 */
export const assignmentSubmissions = pgTable(
  "assignment_submissions",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    lessonId: uuid()
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    blockId: text().notNull(),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    body: jsonb().$type<RichText>().notNull(),
    bodyText: text().notNull().default(""),
    status: submissionStatus().notNull().default("draft"),
    submittedAt: timestamp({ withTimezone: true }),
    reviewedAt: timestamp({ withTimezone: true }),
    reviewedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex().on(t.lessonId, t.blockId, t.actorId), index().on(t.courseId, t.status)],
);

/** feedback: from an instructor or TA; comment: the author's reply or a classmate's (peer review). */
export const submissionCommentKind = pgEnum("submission_comment_kind", ["feedback", "comment"]);
/** draft: an agent TA's feedback waiting for a person (an approval card); published: seen with the submission; discarded. */
export const submissionCommentStatus = pgEnum("submission_comment_status", ["draft", "published", "discarded"]);

export const submissionComments = pgTable(
  "submission_comments",
  {
    id: id(),
    submissionId: uuid()
      .notNull()
      .references(() => assignmentSubmissions.id, { onDelete: "cascade" }),
    /** Who it is from: the agent while it is a draft; the person who sent it once approved. */
    authorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    viaAgentId: uuid().references(() => actors.id, { onDelete: "set null" }),
    /** The agent TA that wrote the draft a person approved. */
    draftedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    kind: submissionCommentKind().notNull(),
    status: submissionCommentStatus().notNull().default("published"),
    body: jsonb().$type<RichText>().notNull(),
    bodyText: text().notNull().default(""),
    decidedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.submissionId, t.createdAt), index().on(t.status)],
);

/** Due-soon reminders already sent, so the worker reminds each student once per assignment. */
export const assignmentReminders = pgTable(
  "assignment_reminders",
  {
    lessonId: uuid()
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    blockId: text().notNull(),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    /** The due date reminded about: moving the due date allows a new reminder. */
    dueAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.lessonId, t.blockId, t.actorId, t.dueAt] })],
);

export const nudgeStatus = pgEnum("nudge_status", ["suggested", "sent", "dismissed"]);
export type NudgeReason = { kind: "overdue" | "inactive" | "quiz_failed"; label: string };

/**
 * A reminder for a student who is behind (an overdue assignment, inactive for a week, out of quiz attempts). The
 * worker and agent TAs suggest them; a person who teaches sends (with their own words) or dismisses.
 */
export const courseNudges = pgTable(
  "course_nudges",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    reasons: jsonb().$type<NudgeReason[]>().notNull().default([]),
    message: text(),
    status: nudgeStatus().notNull().default("suggested"),
    /** Null: suggested by the worker. */
    suggestedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    viaAgentId: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.courseId, t.status),
    uniqueIndex("course_nudges_one_open").on(t.courseId, t.actorId).where(sql`${t.status} = 'suggested'`),
  ],
);

/**
 * A certificate of completion. `code` is its public id: the verification page shows only the names, the course
 * and the date. Names are copied at issue time so the certificate reads the same later.
 */
export const courseCertificates = pgTable(
  "course_certificates",
  {
    id: id(),
    code: text().notNull().unique(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    recipientName: text().notNull(),
    courseName: text().notNull(),
    communityName: text().notNull(),
    issuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.courseId, t.actorId)],
);

// --- Cohorts (#14): runs of a course with dates, weeks, events and their own space ------------------

/**
 * How students get into a run: `open` (enroll themselves while seats last, then the waitlist), `application` (apply
 * with answers, a person who teaches approves), `invite` (a private or company run: seats are given by instructors
 * and admins only).
 */
export const courseRunAdmission = pgEnum("course_run_admission", ["open", "application", "invite"]);
/** applied: waiting for a decision; waitlisted: the run was full; enrolled: in it; rejected / removed / withdrawn: out. */
export const courseRunMemberStatus = pgEnum("course_run_member_status", ["applied", "waitlisted", "enrolled", "rejected", "removed", "withdrawn"]);
/** self: enrolled themselves; manual: added by a person who teaches; application: approved; seat: a bulk seat (company run); waitlist: let in from the waitlist. */
export const courseRunMemberSource = pgEnum("course_run_member_source", ["self", "manual", "application", "seat", "waitlist"]);
/** Reflections (goals, mid-point, final) and the end-of-course survey: one simple form each. */
export const courseRunFormKind = pgEnum("course_run_form_kind", ["goals", "midpoint", "final", "survey"]);
export const courseRunSuggestionStatus = pgEnum("course_run_suggestion_status", ["suggested", "kept", "dismissed"]);

/** A question of an application form or a reflection / survey form. `rating` answers are 1–5. */
export type RunQuestion = { id: string; prompt: string; kind: "text" | "rating"; required: boolean };
export type RunForms = Record<"goals" | "midpoint" | "final" | "survey", RunQuestion[]>;
/** Answers keep the prompt they answered, so editing a form later does not change what was said. */
export type RunAnswer = { questionId: string; prompt: string; answer: string };
/** An agent's (or a TA's) recommendation on an application; only a person who teaches decides. */
export type RunApplicationSuggestion = { verdict: "approve" | "reject"; reason: string; actorId: string; at: string };

/**
 * A run (cohort) of a course: dates, a weekly layout, its events and its own space. Creating one creates two secret
 * spaces whose members are the run's students, instructors and TAs: a chat space for discussion and an event space
 * (invitations mode) for its events, so the event invitation rules (sent on publish, late joiners invited, people
 * who leave withdrawn) apply to the run as they are. Refunds depend on payments, which are not built: the run only
 * records its policy text.
 */
export const courseRuns = pgTable(
  "course_runs",
  {
    id: id(),
    courseId: uuid()
      .notNull()
      .references(() => courses.spaceId, { onDelete: "cascade" }),
    title: text().notNull(),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }).notNull(),
    /** IANA time zone the weeks are laid out in. */
    timezone: text().notNull(),
    /** The run's discussion (a chat space). */
    spaceId: uuid().references(() => spaces.id, { onDelete: "set null" }),
    /** The run's events (an event space in invitations mode). */
    eventSpaceId: uuid().references(() => spaces.id, { onDelete: "set null" }),
    admission: courseRunAdmission().notNull().default("open"),
    /** Students only; null: unlimited. Beyond it students go on the waitlist. */
    capacity: integer(),
    /** Off: nobody can enroll, apply or join the waitlist (seats can still be given). */
    enrollmentOpen: boolean().notNull().default(true),
    /** What applicants answer (admission = application). */
    applicationQuestions: jsonb().$type<RunQuestion[]>().notNull().default([]),
    /** Reflection and survey questions; null: the defaults. */
    forms: jsonb().$type<RunForms>(),
    /** Shown to students; enforcing it needs payments, which do not exist yet. */
    refundPolicy: text(),
    createdById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.courseId, t.startsAt), check("course_runs_ends_after_start", sql`${t.endsAt} > ${t.startsAt}`)],
);

/** One week of a run's layout: a title, a note, and the course sections (modules) studied that week. */
export const courseRunWeeks = pgTable(
  "course_run_weeks",
  {
    id: id(),
    runId: uuid()
      .notNull()
      .references(() => courseRuns.id, { onDelete: "cascade" }),
    /** 1-based; week N starts N-1 weeks after the run starts. */
    number: integer().notNull(),
    title: text(),
    description: text(),
    sectionIds: jsonb().$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.runId, t.number)],
);

/** An event of a run attached to a week (null: shown by its date). Every event in the run's event space belongs to the run. */
export const courseRunEvents = pgTable(
  "course_run_events",
  {
    eventId: uuid()
      .primaryKey()
      .references(() => events.postId, { onDelete: "cascade" }),
    runId: uuid()
      .notNull()
      .references(() => courseRuns.id, { onDelete: "cascade" }),
    weekId: uuid().references(() => courseRunWeeks.id, { onDelete: "set null" }),
    /** The recap a summarizer agent posted to the run's discussion after the event. */
    recapMessageId: uuid().references(() => chatMessages.id, { onDelete: "set null" }),
    recapById: uuid().references(() => actors.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.runId)],
);

/** Who is in a run, or asked to be: students, and the instructors and TAs teaching it. */
export const courseRunMembers = pgTable(
  "course_run_members",
  {
    runId: uuid()
      .notNull()
      .references(() => courseRuns.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    role: courseRole().notNull().default("student"),
    status: courseRunMemberStatus().notNull(),
    source: courseRunMemberSource().notNull().default("self"),
    /** Application answers. */
    answers: jsonb().$type<RunAnswer[]>().notNull().default([]),
    suggestion: jsonb().$type<RunApplicationSuggestion>(),
    reviewNote: text(),
    decidedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    enrolledAt: timestamp({ withTimezone: true }),
    /** When the current status was set: the waitlist and applications are served in this order. */
    statusAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.actorId] }), index().on(t.runId, t.status, t.statusAt), index().on(t.actorId)],
);

/** A student's reflection or survey answers, one per form; seen by the student and by those who teach. */
export const courseRunResponses = pgTable(
  "course_run_responses",
  {
    runId: uuid()
      .notNull()
      .references(() => courseRuns.id, { onDelete: "cascade" }),
    actorId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    kind: courseRunFormKind().notNull(),
    answers: jsonb().$type<RunAnswer[]>().notNull(),
    submittedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.actorId, t.kind] })],
);

/** An agent TA's summary of the reflections, for instructors: a suggestion they keep or dismiss; never shown to students. */
export const courseRunSuggestions = pgTable(
  "course_run_suggestions",
  {
    id: id(),
    runId: uuid()
      .notNull()
      .references(() => courseRuns.id, { onDelete: "cascade" }),
    kind: text().notNull().default("reflection_summary"),
    body: text().notNull(),
    suggestedById: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    status: courseRunSuggestionStatus().notNull().default("suggested"),
    decidedById: uuid().references(() => actors.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.runId, t.status)],
);
