import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { issueApiKey, sendAssignmentDueReminders, suggestBehindScheduleNudges } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/**
 * Course operations (#13): quiz scoring, retakes, instant feedback and gating; assignment drafts, submission
 * visibility (peer review or instructors only) and feedback; agent TA feedback drafts that only a person sends;
 * certificates and their public page; the instructor's progress view, funnel and CSV; due-date reminders and
 * behind-schedule suggestions.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

async function call(key: string | null, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(path.startsWith("/api/") ? `http://test${path}` : `http://test/api/v1${path}`, {
      method,
      headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string) {
  const handle = `${name.toLowerCase()}${n++}`;
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "human", handle, displayName: name, role: "member" }).returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

async function agentTa(scopes: string[]) {
  const [actor] = await db.insert(schema.actors).values({ communityId: s.communityId, kind: "agent", handle: `ta${n++}`, displayName: "AI 助教" }).returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "ta", scopes: { actions: scopes } }) };
}

const quiz = (opts: { gate?: boolean; maxAttempts?: number | null; instantFeedback?: boolean; passPercent?: number } = {}) => ({
  id: "q1",
  type: "quiz",
  title: "小测",
  passPercent: opts.passPercent ?? 60,
  maxAttempts: opts.maxAttempts ?? null,
  instantFeedback: opts.instantFeedback ?? true,
  gate: opts.gate ?? false,
  questions: [
    { id: "a", kind: "single", prompt: "1 + 1 = ?", options: [{ id: "x", text: "2" }, { id: "y", text: "3" }], correctOptionIds: ["x"], explanation: "基本算术" },
    { id: "b", kind: "multiple", prompt: "哪些是偶数？", options: [{ id: "x", text: "2" }, { id: "y", text: "3" }, { id: "z", text: "4" }], correctOptionIds: ["x", "z"] },
    { id: "c", kind: "short", prompt: "中国的首都？", acceptedAnswers: ["北京", "Beijing"] },
  ],
});
const right = [
  { questionId: "a", optionIds: ["x"] },
  { questionId: "b", optionIds: ["z", "x"] },
  { questionId: "c", text: " beijing " },
];
const wrong = [
  { questionId: "a", optionIds: ["y"] },
  { questionId: "b", optionIds: ["x"] },
  { questionId: "c", text: "上海" },
];

const assignment = (visibility: "course" | "instructors", dueAt?: Date) => ({
  id: "as1",
  type: "assignment",
  title: "写一段复盘",
  instructions: doc("用三句话复盘本周"),
  dueAt: dueAt?.toISOString() ?? null,
  visibility,
});

/** A course (the admin is its instructor) with one section and published lessons. */
async function course(lessons: { title: string; blocks?: unknown[] }[], settings: Record<string, unknown> = {}) {
  const created = await call(admin, "POST", "/courses", { name: `Ops ${n++}`, visibility: "open", ...settings });
  expect(created.status).toBe(200);
  const courseId = created.json.id as string;
  const section = await call(admin, "POST", `/courses/${courseId}/sections`, { title: "第一章" });
  const ids: string[] = [];
  for (const l of lessons) {
    const res = await call(admin, "POST", `/course-sections/${section.json.id}/lessons`, { title: l.title, blocks: l.blocks ?? [{ type: "text", doc: doc(l.title) }] });
    expect(res.status).toBe(200);
    ids.push(res.json.id);
  }
  expect((await call(admin, "POST", `/courses/${courseId}/publish`, { lessonIds: ids })).status).toBe(200);
  return { courseId, sectionId: section.json.id as string, lessonIds: ids };
}

const notificationsOf = (actorId: string, type: string) =>
  db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, actorId), eq(schema.notifications.type, type)));

beforeAll(async () => {
  s = await seed(db, `course-ops-${Date.now()}`);
  admin = s.keys.admin;
});

afterAll(() => db.$client.end());

test("quiz: answers hidden from students, scoring, instant feedback, retake limit, instructor told on fail, reset", async () => {
  const c = await course([{ title: "测验课", blocks: [quiz({ maxAttempts: 2 })] }]);
  const ann = await member("Ann");
  const lesson = (await call(ann.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).json;
  const q = lesson.blocks[0];
  expect(q.type).toBe("quiz");
  expect(q.questions.every((x: any) => x.correctOptionIds === undefined && x.acceptedAnswers === undefined && x.explanation === undefined)).toBe(true);
  expect(lesson.quizzes).toEqual([{ blockId: "q1", attempts: 0, attemptsLeft: 2, bestScore: null, passed: false, passPercent: 60, gate: false }]);
  // The instructor sees the answers (to edit them).
  expect((await call(admin, "GET", `/course-lessons/${c.lessonIds[0]}`)).json.blocks[0].questions[0].correctOptionIds).toEqual(["x"]);
  // Right answers never reach search.
  expect((await call(ann.key, "GET", `/course-lessons/search?q=Beijing&courseId=${c.courseId}`)).json.items).toEqual([]);

  const failed = await call(ann.key, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: wrong });
  expect(failed.status).toBe(200);
  expect(failed.json).toMatchObject({ score: 0, attemptPassed: false, passed: false, attempts: 1, attemptsLeft: 1 });
  expect(failed.json.results[0]).toMatchObject({ questionId: "a", correct: false, correctOptionIds: ["x"], explanation: "基本算术" });
  expect((await notificationsOf(s.actors.admin.id, "quiz.failed")).length).toBe(1);

  // Partial: one of three right is 33%, under the 60% pass mark.
  const partial = await call(ann.key, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: [right[0], wrong[1], wrong[2]] });
  expect(partial.json).toMatchObject({ score: 33, passed: false, attemptsLeft: 0, bestScore: 33 });
  expect((await call(ann.key, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: right })).status).toBe(403);
  // Unknown questions are refused.
  expect((await call(admin, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: [{ questionId: "nope" }] })).status).toBe(400);

  // Students cannot reset; the instructor can.
  expect((await call(ann.key, "DELETE", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts/${ann.id}`)).status).toBe(403);
  expect((await call(admin, "DELETE", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts/${ann.id}`)).status).toBe(200);
  const passed = await call(ann.key, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: right });
  expect(passed.json).toMatchObject({ score: 100, attemptPassed: true, passed: true, attempts: 1 });

  // Without instant feedback only the score and which questions were right come back.
  const quiet = await course([{ title: "安静测验", blocks: [quiz({ instantFeedback: false })] }]);
  const r = await call(ann.key, "POST", `/course-lessons/${quiet.lessonIds[0]}/quizzes/q1/attempts`, { answers: wrong });
  expect(r.json.results[0]).toEqual({ questionId: "a", correct: false });

  // Invalid quizzes are refused when saved: a single-choice question needs exactly one right option.
  const bad = { ...quiz(), questions: [{ id: "a", kind: "single", prompt: "?", options: [{ id: "x", text: "1" }, { id: "y", text: "2" }], correctOptionIds: ["x", "y"] }] };
  expect((await call(admin, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { blocks: [bad] })).status).toBe(400);
});

test("quiz gate: the lessons after it stay locked until it is passed, and its lesson completes only then", async () => {
  const c = await course([{ title: "一", blocks: [{ type: "text", doc: doc("读") }, quiz({ gate: true })] }, { title: "二" }, { title: "三" }]);
  const bo = await member("Bo");
  const outline = (await call(bo.key, "GET", `/courses/${c.courseId}`)).json.sections[0].lessons;
  expect(outline[0].lock).toBeNull();
  expect(outline[1].lock).toMatchObject({ kind: "quiz", lessonId: c.lessonIds[0] });
  expect(outline[2].lock).toMatchObject({ kind: "quiz" });
  expect((await call(bo.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.blocks).toBeNull();
  expect((await call(bo.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).status).toBe(403);
  expect((await call(bo.key, "POST", `/course-lessons/${c.lessonIds[1]}/complete`)).status).toBe(403);

  await call(bo.key, "POST", `/course-lessons/${c.lessonIds[0]}/quizzes/q1/attempts`, { answers: right });
  const after = (await call(bo.key, "GET", `/courses/${c.courseId}`)).json.sections[0].lessons;
  expect(after.map((l: any) => l.lock)).toEqual([null, null, null]);
  expect((await call(bo.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).status).toBe(200);
  // Teachers are never gated.
  expect((await call(admin, "GET", `/course-lessons/${c.lessonIds[2]}`)).json.lock).toBeNull();
});

test("assignments: drafts autosave and stay private; instructors-only submissions are hidden from classmates", async () => {
  const c = await course([{ title: "作业课", blocks: [assignment("instructors")] }]);
  const [cy, di] = [await member("Cy"), await member("Di")];
  const base = `/course-lessons/${c.lessonIds[0]}/assignments/as1`;

  const draft = await call(cy.key, "PUT", `${base}/submission`, { body: doc("草稿一") });
  expect(draft.json).toMatchObject({ status: "draft", submittedAt: null, assignmentTitle: "写一段复盘" });
  expect((await call(cy.key, "PUT", `${base}/submission`, { body: doc("草稿二") })).json.body).toEqual(doc("草稿二"));
  // Nobody else sees a draft, not even the instructor.
  expect((await call(admin, "GET", `/assignment-submissions/${draft.json.id}`)).status).toBe(404);
  expect((await call(admin, "GET", base)).json.submissions).toEqual([]);
  // Empty work cannot be submitted.
  expect((await call(cy.key, "PUT", `${base}/submission`, { body: doc("  "), submit: true })).status).toBe(400);

  const submitted = await call(cy.key, "PUT", `${base}/submission`, { body: doc("我的复盘"), submit: true });
  expect(submitted.json).toMatchObject({ status: "submitted", late: false });
  expect((await notificationsOf(s.actors.admin.id, "assignment.submitted")).length).toBeGreaterThan(0);
  // Once submitted, autosave no longer overwrites it; submitting again does.
  expect((await call(cy.key, "PUT", `${base}/submission`, { body: doc("x") })).status).toBe(409);

  // A classmate sees neither the submission nor the list.
  expect((await call(di.key, "GET", `/assignment-submissions/${submitted.json.id}`)).status).toBe(404);
  const diView = (await call(di.key, "GET", base)).json;
  expect(diView).toMatchObject({ visibility: "instructors", mine: null, submissions: [], canSubmit: true });
  expect((await call(di.key, "POST", `/assignment-submissions/${submitted.json.id}/comments`, { body: doc("偷看") })).status).toBe(404);

  // The instructor sees it and replies with feedback: it becomes reviewed and the student hears about it.
  expect((await call(admin, "GET", base)).json.submissions.map((x: any) => x.id)).toEqual([submitted.json.id]);
  const fb = await call(admin, "POST", `/assignment-submissions/${submitted.json.id}/comments`, { body: doc("写得很好") });
  expect(fb.json).toMatchObject({ status: "reviewed" });
  expect(fb.json.comments[0]).toMatchObject({ kind: "feedback", status: "published" });
  expect((await notificationsOf(cy.id, "assignment.feedback")).length).toBe(1);
  const reviewedStudentView = await call(cy.key, "GET", `/assignment-submissions/${submitted.json.id}`);
  expect(reviewedStudentView.json).toMatchObject({ status: "reviewed", comments: [{ body: doc("写得很好"), kind: "feedback", status: "published" }] });
  expect(reviewedStudentView.json.reviewedBy).toMatchObject({ id: s.actors.admin.id });
  expect(reviewedStudentView.json.reviewedAt).not.toBeNull();

  const returned = await call(admin, "PATCH", `/assignment-submissions/${submitted.json.id}`, { status: "submitted" });
  expect(returned.json).toMatchObject({ status: "submitted", reviewedAt: null, reviewedBy: null });
  expect((await call(cy.key, "GET", `/assignment-submissions/${submitted.json.id}`)).json).toMatchObject({
    status: "submitted",
    reviewedAt: null,
    reviewedBy: null,
    comments: [{ body: doc("写得很好"), kind: "feedback", status: "published" }],
  });

  await call(admin, "PATCH", `/assignment-submissions/${submitted.json.id}`, { status: "reviewed" });
  const resubmitted = await call(cy.key, "PUT", `${base}/submission`, { body: doc("根据意见修改后的复盘"), submit: true });
  expect(resubmitted.json).toMatchObject({ status: "submitted", reviewedAt: null, reviewedBy: null, body: doc("根据意见修改后的复盘") });
  expect((await call(cy.key, "GET", `/assignment-submissions/${submitted.json.id}`)).json).toMatchObject({
    status: "submitted",
    reviewedAt: null,
    reviewedBy: null,
    comments: [{ body: doc("写得很好"), kind: "feedback", status: "published" }],
  });
  // Instructors do not submit.
  expect((await call(admin, "PUT", `${base}/submission`, { body: doc("x"), submit: true })).status).toBe(403);
  // The author replies.
  const reply = await call(cy.key, "POST", `/assignment-submissions/${submitted.json.id}/comments`, { body: doc("谢谢") });
  expect(reply.json.comments.map((x: any) => x.kind)).toEqual(["feedback", "comment"]);
});

test("assignments shared with the course: classmates see submitted work (never drafts) and comment; locked lessons hide it", async () => {
  const c = await course([{ title: "互评课", blocks: [assignment("course")] }], { access: "private" });
  const [ed, fy, outsider] = [await member("Ed"), await member("Fy"), await member("Gu")];
  await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [ed.id, fy.id] });
  const base = `/course-lessons/${c.lessonIds[0]}/assignments/as1`;
  const edDraft = await call(ed.key, "PUT", `${base}/submission`, { body: doc("还没写完") });
  expect((await call(fy.key, "GET", base)).json.submissions).toEqual([]);
  expect((await call(fy.key, "GET", `/assignment-submissions/${edDraft.json.id}`)).status).toBe(404);

  await call(ed.key, "PUT", `${base}/submission`, { body: doc("完成了"), submit: true });
  const seen = (await call(fy.key, "GET", base)).json.submissions;
  expect(seen.map((x: any) => x.author.id)).toEqual([ed.id]);
  const peer = await call(fy.key, "POST", `/assignment-submissions/${edDraft.json.id}/comments`, { body: doc("很有启发") });
  expect(peer.json.comments[0]).toMatchObject({ kind: "comment", status: "published" });
  // A peer comment is not a review.
  expect(peer.json.status).toBe("submitted");
  // Classmates cannot change the status.
  expect((await call(fy.key, "PATCH", `/assignment-submissions/${edDraft.json.id}`, { status: "reviewed" })).status).toBe(403);

  // Members without the course grant see nothing.
  expect((await call(outsider.key, "GET", base)).status).toBe(403);
  expect((await call(outsider.key, "GET", `/assignment-submissions/${edDraft.json.id}`)).status).toBe(404);
});

test("agent TA: feedback drafts land as approval cards; only a person sends (edited) or discards them", async () => {
  const c = await course([{ title: "作业", blocks: [assignment("instructors")] }]);
  const stu = await member("Han");
  const base = `/course-lessons/${c.lessonIds[0]}/assignments/as1`;
  const sub = (await call(stu.key, "PUT", `${base}/submission`, { body: doc("我的作业"), submit: true })).json;

  const ta = await agentTa(["courses.read", "courses.review"]);
  // Not a TA yet: no access to the submission or the review queue.
  expect((await call(ta.key, "POST", `/assignment-submissions/${sub.id}/comments`, { body: doc("草稿") })).status).toBe(404);
  expect((await call(ta.key, "GET", `/courses/${c.courseId}/submissions`)).status).toBe(403);
  await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [ta.id], role: "ta" });

  const drafted = await call(ta.key, "POST", `/assignment-submissions/${sub.id}/comments`, { body: doc("结构清楚，建议补充数据") });
  expect(drafted.status).toBe(200);
  expect(drafted.json).toMatchObject({ status: "submitted", pendingDrafts: 1 });
  expect(drafted.json.comments[0]).toMatchObject({ kind: "feedback", status: "draft" });
  expect((await notificationsOf(s.actors.admin.id, "assignment.feedback_drafted")).length).toBeGreaterThan(0);
  // The student never sees the draft and hears nothing yet.
  expect((await call(stu.key, "GET", `/assignment-submissions/${sub.id}`)).json.comments).toEqual([]);
  expect((await notificationsOf(stu.id, "assignment.feedback")).length).toBe(0);
  // The queue shows it under "drafts".
  expect((await call(admin, "GET", `/courses/${c.courseId}/submissions?status=drafts`)).json.items.map((x: any) => x.id)).toEqual([sub.id]);

  const draftId = drafted.json.comments[0].id;
  // The agent cannot send its own draft, mark reviewed, or post published feedback; a `*` key is not enough.
  expect((await call(ta.key, "POST", `/submission-comments/${draftId}/approve`, {})).status).toBe(403);
  expect((await call(ta.key, "PATCH", `/assignment-submissions/${sub.id}`, { status: "reviewed" })).status).toBe(403);
  const star = await issueApiKey(db, { actorId: ta.id, name: "star", scopes: { actions: ["*"] } });
  expect((await call(star, "POST", `/assignment-submissions/${sub.id}/comments`, { body: doc("x") })).status).toBe(403);
  // A student cannot approve.
  expect((await call(stu.key, "POST", `/submission-comments/${draftId}/approve`, {})).status).toBe(404);

  const approved = await call(admin, "POST", `/submission-comments/${draftId}/approve`, { body: doc("结构清楚，建议补充一组数据（讲师改）") });
  expect(approved.json.status).toBe("reviewed");
  expect(approved.json.comments[0]).toMatchObject({ status: "published", author: { id: s.actors.admin.id }, draftedBy: { id: ta.id } });
  expect((await call(stu.key, "GET", `/assignment-submissions/${sub.id}`)).json.comments[0].body).toEqual(doc("结构清楚，建议补充一组数据（讲师改）"));
  expect((await notificationsOf(stu.id, "assignment.feedback")).length).toBe(1);
  expect((await call(admin, "POST", `/submission-comments/${draftId}/approve`, {})).status).toBe(409);

  // Discarded drafts disappear.
  const second = (await call(ta.key, "POST", `/assignment-submissions/${sub.id}/comments`, { body: doc("再看一遍") })).json.comments.find((x: any) => x.status === "draft");
  const discarded = await call(admin, "POST", `/submission-comments/${second.id}/discard`);
  expect(discarded.json.comments.map((x: any) => x.status)).toEqual(["published"]);
  const log = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.actorId, ta.id), eq(schema.auditLog.action, "courses.feedback_drafted")));
  expect(log).toHaveLength(2);
});

test("agent TA drafts quiz blocks in draft lessons but cannot publish them or add them to published lessons", async () => {
  const c = await course([{ title: "已发布" }]);
  const ta = await agentTa(["courses.read", "courses.write"]);
  await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [ta.id], role: "ta" });
  const drafted = await call(ta.key, "POST", `/course-sections/${c.sectionId}/lessons`, { title: "AI 出题", blocks: [quiz()] });
  expect(drafted.status).toBe(200);
  expect(drafted.json).toMatchObject({ status: "draft" });
  expect(drafted.json.blocks[0].questions).toHaveLength(3);
  expect((await call(ta.key, "PATCH", `/course-lessons/${drafted.json.id}`, { blocks: [quiz({ passPercent: 80 })] })).status).toBe(200);
  expect((await call(ta.key, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [drafted.json.id] })).status).toBe(403);
  expect((await call(ta.key, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { blocks: [quiz()] })).status).toBe(403);
  // Students do not see the draft quiz.
  expect((await call(s.keys.member, "GET", `/course-lessons/${drafted.json.id}`)).status).toBe(404);
});

test("certificates: issued on completion with every quiz passed; the public page shows only names, course and date", async () => {
  const c = await course([{ title: "一" }, { title: "二", blocks: [quiz()] }]);
  const iv = await member("Iv");
  await call(iv.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`);
  await call(iv.key, "POST", `/course-lessons/${c.lessonIds[1]}/complete`);
  // Every lesson is complete but the quiz is not passed: no certificate yet.
  const done = (await call(iv.key, "GET", `/courses/${c.courseId}`)).json;
  expect(done.enrollment.completedAt).not.toBeNull();
  expect(done.certificate).toBeNull();
  await call(iv.key, "POST", `/course-lessons/${c.lessonIds[1]}/quizzes/q1/attempts`, { answers: wrong });
  expect((await call(iv.key, "GET", `/courses/${c.courseId}`)).json.certificate).toBeNull();
  const pass = await call(iv.key, "POST", `/course-lessons/${c.lessonIds[1]}/quizzes/q1/attempts`, { answers: right });
  expect(pass.json.certificate?.code).toMatch(/^[a-z0-9]{12}$/);
  const code = pass.json.certificate.code;
  expect((await call(iv.key, "GET", `/courses/${c.courseId}`)).json.certificate.code).toBe(code);
  expect((await notificationsOf(iv.id, "course.certificate_issued")).length).toBe(1);

  // Public, without signing in: minimal data only.
  const pub = await call(null, "GET", `/api/public/certificates/${code}`);
  expect(pub.status).toBe(200);
  expect(Object.keys(pub.json).sort()).toEqual(["code", "communityName", "courseName", "issuedAt", "recipientName"]);
  expect(pub.json).toMatchObject({ code, recipientName: "Iv" });
  expect((await call(null, "GET", `/api/public/certificates/nope`)).status).toBe(404);
  expect((await call(s.keys.member, "GET", `/certificates/${code}`)).json.code).toBe(code);

  // Completing a course with no quizzes issues it with the last lesson; turning certificates off issues none.
  const plain = await course([{ title: "唯一" }]);
  expect((await call(iv.key, "POST", `/course-lessons/${plain.lessonIds[0]}/complete`)).json.courseCompleted).toBe(true);
  expect((await call(iv.key, "GET", `/courses/${plain.courseId}`)).json.certificate).not.toBeNull();
  const off = await course([{ title: "无证书" }], { issueCertificates: false });
  await call(iv.key, "POST", `/course-lessons/${off.lessonIds[0]}/complete`);
  expect((await call(iv.key, "GET", `/courses/${off.courseId}`)).json.certificate).toBeNull();
});

test("progress view: students × lessons, quiz scores, assignment status, funnel, completion rate and CSV; teachers only", async () => {
  const c = await course([{ title: "开篇" }, { title: "测验", blocks: [quiz()] }, { title: "作业", blocks: [assignment("instructors")] }]);
  const [jo, ki, li] = [await member("Jo"), await member("Ki"), await member("Li")];
  for (const id of c.lessonIds.slice(0, 2)) await call(jo.key, "POST", `/course-lessons/${id}/complete`);
  await call(jo.key, "POST", `/course-lessons/${c.lessonIds[1]}/quizzes/q1/attempts`, { answers: right });
  await call(jo.key, "PUT", `/course-lessons/${c.lessonIds[2]}/assignments/as1/submission`, { body: doc("交了"), submit: true });
  await call(jo.key, "POST", `/course-lessons/${c.lessonIds[2]}/complete`);
  await call(ki.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`);
  await call(ki.key, "POST", `/course-lessons/${c.lessonIds[1]}/quizzes/q1/attempts`, { answers: wrong });
  await call(li.key, "POST", `/courses/${c.courseId}/enroll`);

  expect((await call(jo.key, "GET", `/courses/${c.courseId}/progress`)).status).toBe(403);
  expect((await call(jo.key, "GET", `/courses/${c.courseId}/progress/export`)).status).toBe(403);
  const r = (await call(admin, "GET", `/courses/${c.courseId}/progress`)).json;
  expect(r.lessons.map((l: any) => l.title)).toEqual(["开篇", "测验", "作业"]);
  expect(r.completion).toEqual({ students: 3, completed: 1, percent: 33, certificates: 1 });
  expect(r.funnel.map((f: any) => [f.completed, f.stuck])).toEqual([
    [2, 1],
    [1, 1],
    [1, 0],
  ]);
  const ki2 = r.students.find((x: any) => x.actor.id === ki.id);
  expect(ki2.progress.percent).toBe(33);
  expect(ki2.quizzes[0]).toMatchObject({ attempts: 1, bestScore: 0, passed: false });
  expect(ki2.assignments[0]).toMatchObject({ status: "missing" });
  expect(r.students.find((x: any) => x.actor.id === jo.id).assignments[0].status).toBe("submitted");

  const csv = (await call(admin, "GET", `/courses/${c.courseId}/progress/export`)).json;
  expect(csv.filename).toEndWith(".csv");
  const lines = csv.csv.replace(/^﻿/, "").trim().split("\r\n");
  expect(lines).toHaveLength(4);
  expect(lines[0]).toContain(zh("Quiz: {lesson} / {quiz}", { lesson: "测验", quiz: "小测" }));
  expect(lines.find((l: string) => l.startsWith("Jo,"))).toContain(zh("{score} (passed)", { score: 100 }));
  // Readable local times (the exporter has no time zone on file: Asia/Shanghai), the start also as ISO for scripts.
  expect(lines[0]).toContain(zh("Started ({tz})", { tz: "Asia/Shanghai" }));
  const jo2 = lines.find((l: string) => l.startsWith("Jo,"))!.split(",");
  expect(jo2[2]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  expect(new Date(jo2[7]!).getTime() - new Date(`${jo2[2]}:00+08:00`).getTime()).toBeLessThan(60_000);
});

test("reminders: due within 24 hours once per student; behind-schedule suggestions an agent can add and a person sends", async () => {
  const soon = new Date(Date.now() + 12 * 3_600_000);
  const past = new Date(Date.now() - 3_600_000);
  const c = await course([
    { title: "即将截止", blocks: [{ ...assignment("instructors", soon), id: "soon" }] },
    { title: "已截止", blocks: [{ ...assignment("instructors", past), id: "past" }] },
  ]);
  const [mo, ni] = [await member("Mo"), await member("Ni")];
  await call(mo.key, "POST", `/courses/${c.courseId}/enroll`);
  await call(ni.key, "POST", `/courses/${c.courseId}/enroll`);
  await call(ni.key, "PUT", `/course-lessons/${c.lessonIds[0]}/assignments/soon/submission`, { body: doc("早交了"), submit: true });
  // The worker passes look at this course only: the shared test database holds every earlier run's courses.
  const mine = { courseIds: [c.courseId] };

  await sendAssignmentDueReminders(db, mine);
  await sendAssignmentDueReminders(db, mine);
  expect((await notificationsOf(mo.id, "assignment.due_soon")).length).toBe(1);
  expect((await notificationsOf(ni.id, "assignment.due_soon")).length).toBe(0);

  // Both are behind on the past-due assignment; the worker suggests reminders once.
  const behind = (await call(admin, "GET", `/courses/${c.courseId}/behind`)).json.items;
  expect(behind.map((b: any) => b.actor.id).sort()).toEqual([mo.id, ni.id].sort());
  expect(behind[0].reasons[0]).toMatchObject({ kind: "overdue", label: "写一段复盘" });
  await suggestBehindScheduleNudges(db, mine);
  await suggestBehindScheduleNudges(db, mine);
  const suggested = (await call(admin, "GET", `/courses/${c.courseId}/nudges`)).json.items;
  expect(suggested.map((x: any) => x.student.id).sort()).toEqual([mo.id, ni.id].sort());
  expect(suggested[0].suggestedBy).toBeNull();

  // An agent TA's reminder is a suggestion too (it does not reach the student).
  const ta = await agentTa(["courses.read", "courses.review"]);
  await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [ta.id], role: "ta" });
  const byAgent = await call(ta.key, "POST", `/courses/${c.courseId}/nudges`, { actorIds: [mo.id], message: "你还差一份作业" });
  expect(byAgent.json.items[0]).toMatchObject({ status: "suggested" });
  expect((await notificationsOf(mo.id, "course.nudge")).length).toBe(0);
  expect((await call(ta.key, "POST", `/course-nudges/${byAgent.json.items[0].id}/send`, {})).status).toBe(403);
  expect((await call(mo.key, "GET", `/courses/${c.courseId}/nudges`)).status).toBe(403);

  // A person sends one (reworded) and dismisses the other.
  const moNudge = suggested.find((x: any) => x.student.id === mo.id);
  const sent = await call(admin, "POST", `/course-nudges/${moNudge.id}/send`, { message: "周五前交上来吧" });
  expect(sent.json).toMatchObject({ status: "sent", message: "周五前交上来吧", decidedBy: { id: s.actors.admin.id } });
  expect((await notificationsOf(mo.id, "course.nudge")).length).toBe(1);
  const niNudge = suggested.find((x: any) => x.student.id === ni.id);
  expect((await call(admin, "POST", `/course-nudges/${niNudge.id}/dismiss`)).json.status).toBe("dismissed");
  // Decided recently: no new suggestion right away.
  await suggestBehindScheduleNudges(db, mine);
  expect((await call(admin, "GET", `/courses/${c.courseId}/nudges`)).json.items).toEqual([]);
  // A person can remind directly.
  const direct = await call(admin, "POST", `/courses/${c.courseId}/nudges`, { actorIds: [ni.id], message: "加油" });
  expect(direct.json.items[0].status).toBe("sent");
  expect((await notificationsOf(ni.id, "course.nudge")).length).toBe(1);
});
