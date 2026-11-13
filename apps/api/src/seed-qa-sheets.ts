import { createAuth } from "@terminus/auth";
import {
  addCourseMembers,
  admitMember,
  applyToJoin,
  createCourse,
  createLesson,
  createSection,
  ensureMember,
  publishLessons,
  saveSubmission,
  updateJoinSettings,
  type Ctx,
} from "@terminus/core";
import { createDb, schema, type Db } from "@terminus/db";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";

// Run after the base seed: DATABASE_URL=... bun apps/api/src/seed-qa-sheets.ts [communitySlug]
const PASSWORD = "password123";
const COURSE_SLUG = "qa-sheets";
const SECTION_TITLE = "QA sheet exercises";
const ASSIGNMENT_ID = "qa-sheets-assignment";
type Actor = typeof schema.actors.$inferSelect;

/** Require a direct local connection; never fall back to a PGHOST/PGDATABASE environment setting. */
function localDatabaseUrl() {
  if (process.env.NODE_ENV?.toLowerCase() === "production") throw new Error("QA seeding is disabled in production");
  let url: URL;
  try {
    url = new URL(process.env.DATABASE_URL ?? "");
  } catch {
    throw new Error("Set DATABASE_URL to an explicit local PostgreSQL URL");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("QA seeding requires PostgreSQL on localhost or 127.0.0.1");
  }
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!url.username || !database || database.includes("/") || /prod|live/i.test(`${database} ${decodeURIComponent(url.username)}`)) {
    throw new Error("QA seeding requires an explicit, non-production database name and username");
  }
  // Keep connection overrides and debug logging out of an otherwise local URL.
  for (const key of url.searchParams.keys()) {
    if (!["sslmode", "connect_timeout", "application_name"].includes(key)) throw new Error(`Unsupported QA database URL parameter: ${key}`);
  }
  if (url.hash) throw new Error("QA database URLs must not contain a fragment");
  return url.href;
}

function context(db: Db, actor: Actor): Ctx {
  if (actor.kind !== "human" || (actor.status !== "active" && actor.status !== "pending")) {
    throw new Error(`Preserved unavailable actor @${actor.handle}; use an active QA member`);
  }
  return { db, viewer: { id: actor.id, communityId: actor.communityId, kind: actor.kind, role: actor.role, status: actor.status } };
}

const doc = (text: string): schema.RichText => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function seedQaSheets(db: Db, slug: string) {
  const [community] = await db.select().from(schema.communities).where(eq(schema.communities.slug, slug));
  if (!community) throw new Error(`Community "${slug}" does not exist. Run the base seed for this community first.`);
  const humans = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, community.id), eq(schema.actors.kind, "human"))).orderBy(asc(schema.actors.createdAt), asc(schema.actors.id));
  const admin = humans.find((a) => a.handle === "admin");
  const mia = humans.find((a) => a.handle === "mia");
  if (!admin || admin.role !== "admin" || admin.status !== "active" || !mia || mia.role !== "member" || mia.status !== "active") {
    throw new Error("The base seed must provide an active human admin and Mia member; existing roles/statuses were preserved");
  }
  const adminCtx = context(db, admin);
  const auth = createAuth({ db, baseURL: "http://localhost:3000", secret: crypto.randomUUID() + crypto.randomUUID(), trustedOrigins: [], communitySlug: slug, rateLimit: { enabled: false } });
  const logins: { actorId: string; handle: string; email: string; password: string; status: string; credentials: string }[] = [];
  async function account(email: string, name: string, expectedActor?: Actor) {
    email = email.toLowerCase();
    let [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
    const created = !user;
    if (!user) {
      await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
      [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
    }
    if (!user) throw new Error(`Could not create a login for ${email}`);
    const actor = await ensureMember(db, { ...user, image: user.image ?? null }, community!);
    if (expectedActor && actor.id !== expectedActor.id) throw new Error(`Login ${email} does not belong to @${expectedActor.handle}`);
    logins.push({ actorId: actor.id, handle: actor.handle, email, password: PASSWORD, status: actor.status, credentials: created ? "created" : "existing password preserved; password shown is seed default" });
    return actor;
  }
  if (!admin.email || !mia.email) throw new Error("The base admin and Mia must have seeded email addresses");
  await account(admin.email, admin.displayName, admin);
  await account(mia.email, mia.displayName, mia);

  const matches = await db.select().from(schema.spaces).where(and(eq(schema.spaces.communityId, community.id), or(eq(schema.spaces.slug, COURSE_SLUG), sql`${schema.spaces.settings}->>'qaSheetsSeed' = 'true'`)));
  if (matches.length > 1) throw new Error("Multiple QA course candidates exist; resolve them before seeding");
  let space = matches[0];
  if (!space) {
    const course = await createCourse(adminCtx, { name: "QA Sheets", description: "Local fixtures for assignment, peer feedback, instructor review and join sheets.", visibility: "open", access: "open" });
    [space] = await db.select().from(schema.spaces).where(eq(schema.spaces.id, course.id));
  }
  if (!space || space.type !== "course" || space.deletedAt) throw new Error("The QA course slug is occupied by an unavailable or non-course space; preserved it");
  const courseId = space.id;
  const settings = { ...space.settings };
  async function remember(values: Record<string, unknown>) {
    if (Object.entries(values).every(([key, value]) => settings[key] === value)) return;
    Object.assign(settings, values);
    await db.update(schema.spaces).set({ settings }).where(eq(schema.spaces.id, courseId));
  }
  await remember({ qaSheetsSeed: true });
  const lessons = await db.select().from(schema.courseLessons).where(eq(schema.courseLessons.courseId, courseId));
  let lesson = lessons.find((l) => l.id === settings.qaSheetsLessonId) ?? lessons.find((l) => l.blocks.some((b) => b.id === ASSIGNMENT_ID));
  const sections = await db.select().from(schema.courseSections).where(eq(schema.courseSections.courseId, courseId));
  let sectionId = lesson?.sectionId ?? sections.find((s) => s.id === settings.qaSheetsSectionId)?.id ?? sections.find((s) => s.title === SECTION_TITLE)?.id;
  if (!sectionId) sectionId = (await createSection(adminCtx, { courseId, title: SECTION_TITLE })).id;
  await remember({ qaSheetsSectionId: sectionId });
  if (!lesson) {
    const created = await createLesson(adminCtx, {
      sectionId,
      title: "QA assignment and peer feedback",
      blocks: [
        { type: "text", doc: doc("Mia can draft and submit work, reply to a classmate, and read instructor feedback here.") },
        { id: ASSIGNMENT_ID, type: "assignment", title: "Share your QA learning plan", instructions: doc("Describe one learning goal and how you will practise it. Then leave feedback on a classmate's submission."), visibility: "course", dueAt: null },
      ],
    });
    await publishLessons(adminCtx, { courseId, lessonIds: [created.id] });
    [lesson] = await db.select().from(schema.courseLessons).where(eq(schema.courseLessons.id, created.id));
  }
  if (!lesson || !lesson.blocks.some((b) => b.id === ASSIGNMENT_ID && b.type === "assignment")) {
    throw new Error("The QA assignment was changed or removed; existing lesson content was preserved");
  }
  await remember({ qaSheetsLessonId: lesson.id });

  const enrollments = await db.select().from(schema.courseEnrollments).where(eq(schema.courseEnrollments.courseId, courseId));
  const applicantEmails = [1, 2].map((n) => `applicant${n}@${slug}.test`);
  const submissions = await db.select().from(schema.assignmentSubmissions).where(and(eq(schema.assignmentSubmissions.lessonId, lesson.id), eq(schema.assignmentSubmissions.blockId, ASSIGNMENT_ID)));
  const peers = humans.filter((a) => a.id !== mia.id && a.role === "member" && a.status === "active" && a.email && !applicantEmails.includes(a.email) && !enrollments.some((e) => e.actorId === a.id && e.role !== "student"));
  let peer = peers.find((a) => submissions.some((s) => s.actorId === a.id)) ?? peers[0];
  if (!peer) {
    const email = `qa-peer@${slug}.test`;
    [peer] = await db.insert(schema.actors).values({ communityId: community.id, kind: "human", handle: "qa_peer", displayName: "QA Peer", email, role: "member", status: "active" }).onConflictDoNothing().returning();
    if (!peer) throw new Error(`Could not create QA Peer: its handle or ${email} is already in use; preserved that actor`);
    await admitMember(db, peer);
  }
  peer = await account(peer.email!, peer.displayName, peer);
  for (const [actor, role] of [[admin, "instructor"], [mia, "student"], [peer, "student"]] as const) {
    const existing = enrollments.find((e) => e.actorId === actor.id);
    if (!existing) await addCourseMembers(adminCtx, { courseId, actorIds: [actor.id], role });
    else if (existing.role !== role) console.log(`Preserved @${actor.handle}'s existing course role: ${existing.role}`);
  }
  // Never resubmit a draft or reset a review performed during QA.
  let submission = submissions.find((s) => s.actorId === peer.id);
  if (!submission) {
    const created = await saveSubmission(context(db, peer), { lessonId: lesson.id, blockId: ASSIGNMENT_ID, body: doc("My goal is to practise giving useful peer feedback. I will describe what worked and suggest one clear next step."), submit: true });
    [submission] = await db.select().from(schema.assignmentSubmissions).where(eq(schema.assignmentSubmissions.id, created.id));
  }

  let questions = await db.select().from(schema.joinQuestions).where(eq(schema.joinQuestions.communityId, community.id)).orderBy(asc(schema.joinQuestions.position));
  if (!settings.qaSheetsJoinConfigured) {
    const defaults: Parameters<typeof updateJoinSettings>[1]["questions"] = [
      { kind: "text", prompt: "What would you like to learn in this community?", required: true },
      { kind: "choice", prompt: "How much experience do you have?", options: ["Getting started", "Some experience", "Experienced"], required: true },
      { kind: "email", prompt: "Which email should we use to contact you?", required: true },
    ];
    if (!questions.length) await updateJoinSettings(adminCtx, { policy: "approval", questions: defaults });
    else {
      // Preserve existing question IDs and their answers instead of replacing them via updateJoinSettings.
      if (questions.length < 2) await db.insert(schema.joinQuestions).values(defaults.slice(1).map((q, i) => ({ ...q, communityId: community.id, position: Math.max(...questions.map((q) => q.position)) + i + 1 })));
      await db.update(schema.communities).set({ joinPolicy: "approval" }).where(eq(schema.communities.id, community.id));
    }
    questions = await db.select().from(schema.joinQuestions).where(eq(schema.joinQuestions.communityId, community.id)).orderBy(asc(schema.joinQuestions.position));
    await remember({ qaSheetsJoinConfigured: true });
  }
  const requests: { actorId: string; email: string; requestId: string | null; status: string }[] = [];
  for (const [index, email] of applicantEmails.entries()) {
    const applicant = await account(email, `QA Applicant ${index + 1}`);
    let [request] = await db.select().from(schema.joinRequests).where(and(eq(schema.joinRequests.communityId, community.id), eq(schema.joinRequests.actorId, applicant.id))).orderBy(desc(schema.joinRequests.createdAt), desc(schema.joinRequests.id)).limit(1);
    if (!request && applicant.status === "pending") {
      const created = await applyToJoin(context(db, applicant), {
        answers: questions.map((q) => ({ questionId: q.id, answer: q.kind === "email" ? email : q.kind === "choice" ? (q.options[index % q.options.length] ?? "") : index === 0 ? "I want to practise peer feedback and share what I learn." : "I want to improve my learning plan and learn with other members." })),
      });
      [request] = await db.select().from(schema.joinRequests).where(eq(schema.joinRequests.id, created.id));
    }
    requests.push({ actorId: applicant.id, email, requestId: request?.id ?? null, status: request?.status ?? applicant.status });
  }

  console.log(`QA sheets ready for community "${slug}" (${community.id}). Existing work and credentials were preserved.`);
  console.table({ courseId, sectionId, lessonId: lesson.id, assignmentBlockId: ASSIGNMENT_ID, peerActorId: peer.id, peerSubmissionId: submission?.id, peerSubmissionStatus: submission?.status, lessonStatus: lesson.status });
  console.log("Web routes (use the API/web deployment configured for this community):");
  console.table({ login: "/login", course: `/courses/${courseId}`, lesson: `/lessons/${lesson.id}`, submissions: `/courses/${courseId}/submissions`, progress: `/courses/${courseId}/progress`, joinQueue: "/admin/join", joinSettings: "/admin/join?tab=settings" });
  console.log("Mobile routes:");
  console.table({ course: `/courses/${courseId}`, lesson: `/lessons/${lesson.id}`, joinQueue: "/admin/moderation?tab=join" });
  console.log("Logins (existing passwords are never reset):");
  console.table(logins);
  console.log("Join requests (existing decisions and answers are never reset):");
  console.table(requests);
}

if (import.meta.main) {
  try {
    const slug = process.argv[2] ?? "demo";
    if (process.argv.length > 3 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error("Usage: DATABASE_URL=... bun apps/api/src/seed-qa-sheets.ts [communitySlug]; use a lowercase DNS slug");
    const db = createDb(localDatabaseUrl());
    try {
      await seedQaSheets(db, slug);
    } finally {
      await db.$client.end({ timeout: 5 });
    }
  } catch (error) {
    console.error("QA sheets seed failed:", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  }
}
