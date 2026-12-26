import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { addToAccessGroup, issueApiKey, removeFromAccessGroup, sendCourseUnlockNotices } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/**
 * Courses (#12): sections and block lessons, drafts and bulk publish, free previews, completion (manual, video end,
 * watch rule), sequential and drip unlocks, access modes and grants, course roles (an agent TA), transcripts in
 * search, drip notifications, and what non-members of private and secret courses can learn.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let admin: string;
let n = 0;

async function call(key: string, method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://test/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: res.status, json: (await res.json()) as any };
}

const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string, opts: { role?: "admin" | "moderator" | "member"; joinedDaysAgo?: number } = {}) {
  const handle = `${name}${n++}`;
  const [actor] = await db
    .insert(schema.actors)
    .values({
      communityId: s.communityId,
      kind: "human",
      handle,
      displayName: name,
      role: opts.role ?? "member",
      joinedAt: new Date(Date.now() - (opts.joinedDaysAgo ?? 0) * 86_400_000),
    })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: ["*"] } }) };
}

/** A course with one section and the given lessons (published unless `draft`). */
async function course(settings: Record<string, unknown> = {}, lessons: { title: string; draft?: boolean; isPreview?: boolean; blocks?: unknown[] }[] = []) {
  const created = await call(admin, "POST", "/courses", { name: `Course ${n++}`, visibility: "open", ...settings });
  expect(created.status).toBe(200);
  const courseId = created.json.id as string;
  const section = await call(admin, "POST", `/courses/${courseId}/sections`, { title: "第一章" });
  const ids: string[] = [];
  for (const l of lessons) {
    const res = await call(admin, "POST", `/course-sections/${section.json.id}/lessons`, { title: l.title, isPreview: l.isPreview, blocks: l.blocks ?? [{ type: "text", doc: doc(l.title) }] });
    expect(res.status).toBe(200);
    ids.push(res.json.id);
  }
  const toPublish = ids.filter((_, i) => !lessons[i]!.draft);
  if (toPublish.length) expect((await call(admin, "POST", `/courses/${courseId}/publish`, { lessonIds: toPublish })).status).toBe(200);
  return { courseId, sectionId: section.json.id as string, lessonIds: ids };
}

beforeAll(async () => {
  s = await seed(db, `courses-${Date.now()}`);
  admin = s.keys.admin;
});

// Frees this file's connections for the test files after it.
afterAll(() => db.$client.end());

test("lessons start as drafts; students never see drafts; bulk publish shows them; blocks round-trip", async () => {
  const c = await course({}, [{ title: "欢迎", blocks: [{ type: "text", doc: doc("你好") }, { type: "video", url: "https://example.com/v.mp4", durationSeconds: 90 }, { type: "file", url: "https://example.com/a.pdf", title: "讲义" }] }, { title: "草稿课", draft: true }]);
  const mia = s.keys.member;
  const outline = (await call(mia, "GET", `/courses/${c.courseId}`)).json;
  expect(outline.sections[0].lessons.map((l: any) => l.title)).toEqual(["欢迎"]);
  expect(outline.progress).toEqual({ completed: 0, total: 1, percent: 0 });
  expect((await call(mia, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(404);

  const lesson = (await call(mia, "GET", `/course-lessons/${c.lessonIds[0]}`)).json;
  expect(lesson.blocks.map((b: any) => b.type)).toEqual(["text", "video", "file"]);
  expect(lesson.blocks.every((b: any) => typeof b.id === "string")).toBe(true);
  expect(lesson).toMatchObject({ hasVideo: true, durationSeconds: 90, lock: null, canComplete: true });

  // The instructor (the admin who created it) sees the draft, marked as one.
  const teacher = (await call(admin, "GET", `/courses/${c.courseId}`)).json;
  expect(teacher).toMatchObject({ role: "instructor", teaches: true, canEdit: true });
  expect(teacher.sections[0].lessons.map((l: any) => l.status)).toEqual(["published", "draft"]);
  // Members cannot edit or publish.
  expect((await call(mia, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { title: "x" })).status).toBe(403);
  expect((await call(mia, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [c.lessonIds[1]] })).status).toBe(403);

  expect((await call(admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: c.lessonIds })).json.changed).toBe(1);
  expect((await call(mia, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(200);
  // Unpublishing hides it again.
  await call(admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [c.lessonIds[1]], publish: false });
  expect((await call(mia, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(404);
  // Unknown block types are refused (quizzes will be new types).
  expect((await call(admin, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { blocks: [{ type: "quiz" }] })).status).toBe(400);
});

test("complete and continue, progress percentage, unmarking; the next lesson is returned", async () => {
  const c = await course({}, [{ title: "一" }, { title: "二" }, { title: "三" }, { title: "四" }]);
  const ann = await member("Ann");
  const done = await call(ann.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`);
  expect(done.json).toMatchObject({ completed: true, nextLessonId: c.lessonIds[1], progress: { completed: 1, total: 4, percent: 25 } });
  // Progress enrolls the member.
  const detail = (await call(ann.key, "GET", `/courses/${c.courseId}`)).json;
  expect(detail.enrollment).toMatchObject({ role: "student", source: "self" });
  expect(detail.nextLessonId).toBe(c.lessonIds[1]);
  for (const id of c.lessonIds.slice(1)) await call(ann.key, "POST", `/course-lessons/${id}/complete`);
  const all = (await call(ann.key, "GET", `/courses/${c.courseId}`)).json;
  expect(all.progress.percent).toBe(100);
  expect(all.enrollment.completedAt).not.toBeNull();
  const undone = await call(ann.key, "DELETE", `/course-lessons/${c.lessonIds[2]}/complete`);
  expect(undone.json).toMatchObject({ completed: false, progress: { completed: 3, percent: 75 }, courseCompleted: false });
  expect((await call(ann.key, "GET", `/courses?filter=mine`)).json.items.find((x: any) => x.id === c.courseId).progress.percent).toBe(75);
});

test("sequential: a lesson opens when the previous one is complete", async () => {
  const c = await course({ sequential: true }, [{ title: "一" }, { title: "二" }]);
  const bo = await member("Bo");
  const locked = (await call(bo.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json;
  expect(locked.lock).toEqual({ kind: "sequential", lessonId: c.lessonIds[0], lessonTitle: "一" });
  expect(locked.blocks).toBeNull();
  expect(locked.canComplete).toBe(false);
  expect((await call(bo.key, "POST", `/course-lessons/${c.lessonIds[1]}/complete`)).status).toBe(403);
  await call(bo.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`);
  expect((await call(bo.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.lock).toBeNull();
});

test("drip by days since enrollment or a fixed date; an admin can release everything for one member", async () => {
  const c = await course({}, [{ title: "开篇" }]);
  const later = await call(admin, "POST", `/courses/${c.courseId}/sections`, { title: "第二章", drip: "days", dripDays: 3 });
  expect((await call(admin, "POST", `/courses/${c.courseId}/sections`, { title: "x", drip: "days", dripDays: 1000 })).status).toBe(400);
  const dated = await call(admin, "POST", `/courses/${c.courseId}/sections`, { title: "第三章", drip: "date", dripAt: new Date(Date.now() + 5 * 86_400_000).toISOString() });
  const l2 = (await call(admin, "POST", `/course-sections/${later.json.id}/lessons`, { title: "三天后" })).json.id;
  const l3 = (await call(admin, "POST", `/course-sections/${dated.json.id}/lessons`, { title: "固定日期" })).json.id;
  await call(admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [l2, l3] });

  const cy = await member("Cy");
  // Not started yet: "N days after you start".
  expect((await call(cy.key, "GET", `/course-lessons/${l2}`)).json.lock).toEqual({ kind: "drip", unlockAt: null, days: 3 });
  await call(cy.key, "POST", `/courses/${c.courseId}/enroll`);
  const detail = (await call(cy.key, "GET", `/courses/${c.courseId}`)).json;
  const second = detail.sections.find((x: any) => x.id === later.json.id);
  expect(second.locked).toBe(true);
  expect(new Date(second.unlockAt).getTime()).toBeGreaterThan(Date.now() + 2.9 * 86_400_000);
  expect((await call(cy.key, "GET", `/course-lessons/${l3}`)).json.lock.kind).toBe("drip");
  expect((await call(cy.key, "POST", `/course-lessons/${l2}/complete`)).status).toBe(403);

  // Three days later the second section is open.
  await db.update(schema.courseEnrollments).set({ enrolledAt: new Date(Date.now() - 3.1 * 86_400_000) }).where(eq(schema.courseEnrollments.actorId, cy.id));
  expect((await call(cy.key, "GET", `/course-lessons/${l2}`)).json.lock).toBeNull();

  // Releasing everything for one member (admins and instructors only).
  expect((await call(cy.key, "PATCH", `/courses/${c.courseId}/members/${cy.id}`, { unlockAll: true })).status).toBe(403);
  expect((await call(admin, "PATCH", `/courses/${c.courseId}/members/${cy.id}`, { unlockAll: true })).status).toBe(200);
  expect((await call(cy.key, "GET", `/course-lessons/${l3}`)).json.lock).toBeNull();

  // Drip can count from joining the community instead (Skool).
  await call(admin, "PATCH", `/courses/${c.courseId}`, { dripFrom: "community_join" });
  const old = await member("Old", { joinedDaysAgo: 10 });
  expect((await call(old.key, "GET", `/course-lessons/${l2}`)).json.lock).toBeNull();
});

test("watch rule: completing needs 90% watched; the video ending completes the lesson", async () => {
  const video = [{ type: "video", url: "https://example.com/v.mp4" }];
  const c = await course({ requireWatch: true }, [{ title: "视频一", blocks: video }, { title: "视频二", blocks: video }, { title: "文字", blocks: [{ type: "text", doc: doc("读") }] }]);
  const di = await member("Di");
  expect((await call(di.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).json.watchRequired).toBe(90);
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).status).toBe(403);
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 50 })).json).toMatchObject({ completed: false, watchedPercent: 50 });
  // A lower report never lowers what was watched.
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 20 })).json.watchedPercent).toBe(50);
  // Ending at 60% does not complete it under the rule.
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 60, ended: true })).json.completed).toBe(false);
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 95 })).json.completed).toBe(false);
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).json.completed).toBe(true);
  // Auto-complete on video end.
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[1]}/watch`, { percent: 100, ended: true })).json).toMatchObject({ completed: true, nextLessonId: c.lessonIds[2] });
  // Lessons without a video are completed by hand.
  expect((await call(di.key, "POST", `/course-lessons/${c.lessonIds[2]}/complete`)).json.completed).toBe(true);
});

test("lesson length and thumbnail: set by those who teach; the player fills an empty video duration once", async () => {
  const c = await course({}, [
    { title: "视频", blocks: [{ type: "video", url: "https://example.com/v.mp4" }] },
    { title: "两段视频", blocks: [{ type: "video", url: "https://example.com/a.mp4" }, { type: "video", url: "https://example.com/b.mp4" }] },
  ]);
  const st = await member("Stu");
  const summary = async (id: string) => ((await call(st.key, "GET", `/courses/${c.courseId}`)).json.sections[0].lessons as any[]).find((l) => l.id === id);
  expect(await summary(c.lessonIds[0]!)).toMatchObject({ durationSeconds: null, thumbnailUrl: null });

  // The first report fills the only video's empty duration; later reports never change it.
  await call(st.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 10, durationSeconds: 52.4 });
  expect((await summary(c.lessonIds[0]!)).durationSeconds).toBe(52);
  await call(st.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 20, durationSeconds: 9999 });
  expect((await summary(c.lessonIds[0]!)).durationSeconds).toBe(52);
  // Two videos: no guess about which one the player was showing.
  await call(st.key, "POST", `/course-lessons/${c.lessonIds[1]}/watch`, { percent: 10, durationSeconds: 30 });
  expect((await summary(c.lessonIds[1]!)).durationSeconds).toBeNull();

  // Those who teach set the length and thumbnail; students cannot.
  expect((await call(st.key, "PATCH", `/course-lessons/${c.lessonIds[1]}`, { durationSeconds: 1 })).status).toBe(403);
  const edited = await call(admin, "PATCH", `/course-lessons/${c.lessonIds[1]}`, { durationSeconds: 600, thumbnailUrl: "https://example.com/t.jpg" });
  expect(edited.json).toMatchObject({ durationSeconds: 600, thumbnailUrl: "https://example.com/t.jpg" });
  expect(await summary(c.lessonIds[1]!)).toMatchObject({ durationSeconds: 600, thumbnailUrl: "https://example.com/t.jpg" });
  expect((await call(admin, "PATCH", `/course-lessons/${c.lessonIds[1]}`, { durationSeconds: -5 })).status).toBe(400);
  // A set length is never overwritten by the player; clearing it falls back to the blocks.
  await call(admin, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { durationSeconds: 120 });
  await call(st.key, "POST", `/course-lessons/${c.lessonIds[0]}/watch`, { percent: 30, durationSeconds: 77 });
  expect((await summary(c.lessonIds[0]!)).durationSeconds).toBe(120);
  await call(admin, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { durationSeconds: null });
  expect((await summary(c.lessonIds[0]!)).durationSeconds).toBe(52);

  // 我的课程: only courses I am enrolled in.
  const mine = (await call(st.key, "GET", "/courses?filter=mine")).json.items.map((x: any) => x.id);
  expect(mine).toContain(c.courseId);
  const fresh = await member("Fresh");
  expect((await call(fresh.key, "GET", "/courses?filter=mine")).json.items.map((x: any) => x.id)).not.toContain(c.courseId);
  expect((await call(fresh.key, "GET", "/courses?filter=all")).json.items.map((x: any) => x.id)).toContain(c.courseId);
});

test("private course: free previews for everyone who can see it, the rest after a manual grant", async () => {
  const c = await course({ access: "private" }, [{ title: "试看", isPreview: true }, { title: "正课" }]);
  const ed = await member("Ed");
  const card = (await call(ed.key, "GET", `/courses/${c.courseId}`)).json;
  expect(card).toMatchObject({ canView: true, granted: false, lock: { kind: "private" } });
  expect(card.sections[0].lessons.map((l: any) => l.lock?.kind ?? null)).toEqual([null, "private"]);
  const preview = (await call(ed.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).json;
  expect(preview.blocks).not.toBeNull();
  expect(preview.canComplete).toBe(false);
  const locked = (await call(ed.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json;
  expect(locked).toMatchObject({ blocks: null, resources: null, lock: { kind: "private" } });
  expect((await call(ed.key, "POST", `/courses/${c.courseId}/enroll`)).status).toBe(403);
  expect((await call(ed.key, "POST", `/course-lessons/${c.lessonIds[1]}/complete`)).status).toBe(403);
  // Members cannot grant themselves; agents cannot grant either (people decide).
  expect((await call(ed.key, "POST", `/courses/${c.courseId}/members`, { actorIds: [ed.id] })).status).toBe(403);

  expect((await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [ed.id] })).status).toBe(200);
  expect((await call(ed.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.lock).toBeNull();
  const notes = (await call(ed.key, "GET", "/notifications")).json.items;
  expect(notes.some((x: any) => x.type === "course.granted" && x.subjectId === c.courseId)).toBe(true);
  // The course_owner access condition holds.
  const roster = (await call(admin, "GET", `/courses/${c.courseId}/members`)).json.items;
  expect(roster.find((m: any) => m.actor.id === ed.id)).toMatchObject({ role: "student", source: "manual", progress: { total: 2 } });

  expect((await call(admin, "DELETE", `/courses/${c.courseId}/members/${ed.id}`)).status).toBe(200);
  expect((await call(ed.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.lock).toEqual({ kind: "private" });
});

test("access groups grant private courses while the member is in the group", async () => {
  const c = await course({ access: "private", visibility: "private" }, [{ title: "正课" }]);
  const fay = await member("Fay");
  // A private course space: non-members get the card and a lock, nothing of the outline.
  const card = (await call(fay.key, "GET", `/courses/${c.courseId}`)).json;
  expect(card).toMatchObject({ canView: false, sections: [], lock: { kind: "private" } });
  expect((await call(fay.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).status).toBe(403);

  const group = (await call(admin, "POST", "/access-groups", { name: `Students ${n++}` })).json;
  await call(admin, "PUT", `/access-groups/${group.id}/spaces`, { spaceIds: [c.courseId], spaceGroupIds: [] });
  expect((await call(admin, "POST", `/access-groups/${group.id}/members`, { actorIds: [fay.id] })).status).toBe(200);
  expect((await call(fay.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).json.lock).toBeNull();
  const enrolled = (await call(fay.key, "POST", `/courses/${c.courseId}/enroll`)).json;
  expect(enrolled.enrollment.source).toBe("access_group");

  await call(admin, "DELETE", `/access-groups/${group.id}/members/${fay.id}`);
  expect((await call(fay.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).status).toBe(403);
});

test("an access group's course lapses with the group under every access rule (#44)", async () => {
  // The member reaches the space only through the group, so the enrollment must count as the group's under `open`,
  // `paid`, `level` and `time` too, not just `private`.
  const rules: { settings: Record<string, unknown>; satisfy?: (actor: { id: string }) => Promise<void> }[] = [
    { settings: { access: "open" } },
    { settings: { access: "paid" } },
    { settings: { access: "level", minLevel: 3 }, satisfy: async (actor) => void (await db.insert(schema.memberPoints).values({ actorId: actor.id, communityId: s.communityId, points: 30, level: 3 })) },
    { settings: { access: "time", minDaysSinceJoin: 30 } },
  ];
  for (const [i, rule] of rules.entries()) {
    const c = await course({ visibility: "private", ...rule.settings }, [{ title: "第一课" }, { title: "第二课" }]);
    const actor = await member(`Round${i}`, rule.settings.access === "time" ? { joinedDaysAgo: 31 } : {});
    await rule.satisfy?.(actor);

    const group = (await call(admin, "POST", "/access-groups", { name: `Rule ${n++}` })).json;
    await call(admin, "PUT", `/access-groups/${group.id}/spaces`, { spaceIds: [c.courseId], spaceGroupIds: [] });
    await addToAccessGroup(db, { accessGroupId: group.id, actorId: actor.id, source: "purchase" });
    expect((await call(actor.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).json.lock).toBeNull();

    // First progress records the enrollment; its source is the group, whatever the access rule.
    expect((await call(actor.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).status).toBe(200);
    const [enrolled] = await db.select().from(schema.courseEnrollments).where(and(eq(schema.courseEnrollments.courseId, c.courseId), eq(schema.courseEnrollments.actorId, actor.id)));
    expect(enrolled?.source).toBe("access_group");

    const removed = await removeFromAccessGroup(db, { accessGroupId: group.id, actorId: actor.id, source: "purchase" });
    expect(removed.removedSpaceIds).toContain(c.courseId);
    expect((await call(actor.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(403);
    expect((await call(actor.key, "GET", `/courses/${c.courseId}`)).json.granted).toBe(false);
  }
});

test("an own purchase enrollment keeps the course after the access group goes (#44)", async () => {
  const c = await course({ visibility: "private", access: "paid" }, [{ title: "第一课" }, { title: "第二课" }]);
  const zoe = await member("Zoe");
  await db.insert(schema.courseEnrollments).values({ courseId: c.courseId, actorId: zoe.id, source: "purchase" });

  const group = (await call(admin, "POST", "/access-groups", { name: `Buyers ${n++}` })).json;
  await call(admin, "PUT", `/access-groups/${group.id}/spaces`, { spaceIds: [c.courseId], spaceGroupIds: [] });
  await addToAccessGroup(db, { accessGroupId: group.id, actorId: zoe.id, source: "purchase" });
  expect((await call(zoe.key, "POST", `/course-lessons/${c.lessonIds[0]}/complete`)).status).toBe(200);
  // The purchase is not downgraded to the group.
  const [kept] = await db.select().from(schema.courseEnrollments).where(and(eq(schema.courseEnrollments.courseId, c.courseId), eq(schema.courseEnrollments.actorId, zoe.id)));
  expect(kept?.source).toBe("purchase");

  await removeFromAccessGroup(db, { accessGroupId: group.id, actorId: zoe.id, source: "purchase" });
  expect((await call(zoe.key, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.lock).toBeNull();
  expect((await call(zoe.key, "GET", `/courses/${c.courseId}`)).json.granted).toBe(true);
});

test("secret courses are 404 to non-members everywhere, including the catalog and search", async () => {
  const c = await course({ visibility: "secret" }, [{ title: "秘密课时 needle" }]);
  const gil = await member("Gil");
  expect((await call(gil.key, "GET", `/courses/${c.courseId}`)).status).toBe(404);
  expect((await call(gil.key, "GET", `/course-lessons/${c.lessonIds[0]}`)).status).toBe(404);
  expect((await call(gil.key, "POST", `/courses/${c.courseId}/enroll`)).status).toBe(404);
  expect((await call(gil.key, "GET", "/courses")).json.items.some((x: any) => x.id === c.courseId)).toBe(false);
  expect((await call(gil.key, "GET", "/course-lessons/search?q=needle")).json.items).toEqual([]);
  expect((await call(admin, "GET", "/course-lessons/search?q=needle")).json.items).toHaveLength(1);
});

test("level and time access modes lock the course with the reason", async () => {
  const lv = await course({ access: "level", minLevel: 3 }, [{ title: "L" }]);
  const tm = await course({ access: "time", minDaysSinceJoin: 30 }, [{ title: "T" }]);
  const hal = await member("Hal");
  expect((await call(hal.key, "GET", `/courses/${lv.courseId}`)).json.lock).toEqual({ kind: "level", requiredLevel: 3, level: 1 });
  expect((await call(hal.key, "GET", `/course-lessons/${tm.lessonIds[0]}`)).json.lock).toEqual({ kind: "time", requiredDays: 30, days: 0 });
  await db.insert(schema.memberPoints).values({ actorId: hal.id, communityId: s.communityId, points: 30, level: 3 });
  expect((await call(hal.key, "GET", `/courses/${lv.courseId}`)).json.granted).toBe(true);
  const veteran = await member("Vet", { joinedDaysAgo: 31 });
  expect((await call(veteran.key, "GET", `/course-lessons/${tm.lessonIds[0]}`)).json.lock).toBeNull();
});

test("course roles: an agent TA drafts lessons and sets transcripts but never publishes; agents cannot be instructors", async () => {
  const c = await course({}, [{ title: "视频课", blocks: [{ id: "v1", type: "video", url: "https://example.com/v.mp4" }] }, { title: "草稿", draft: true }]);
  const agent = s.actors.agent.id;
  expect((await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [agent], role: "instructor" })).status).toBe(400);
  const key = await issueApiKey(db, { actorId: agent, name: "ta", scopes: { actions: ["courses.read", "courses.write", "courses.publish"] } });
  // Before the TA role: no drafts, no editing.
  expect((await call(key, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(404);
  expect((await call(key, "POST", `/course-sections/${c.sectionId}/lessons`, { title: "AI 草稿" })).status).toBe(403);

  expect((await call(admin, "POST", `/courses/${c.courseId}/members`, { actorIds: [agent], role: "ta" })).status).toBe(200);
  expect((await call(key, "GET", `/course-lessons/${c.lessonIds[1]}`)).status).toBe(200);
  const drafted = await call(key, "POST", `/course-sections/${c.sectionId}/lessons`, { title: "AI 草稿", blocks: [{ type: "text", doc: doc("要点") }] });
  expect(drafted.json.status).toBe("draft");
  expect((await call(key, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [drafted.json.id] })).status).toBe(403);
  expect((await call(key, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { title: "改标题" })).status).toBe(403);
  const transcript = await call(key, "PUT", `/course-lessons/${c.lessonIds[0]}/blocks/v1/transcript`, { transcript: "今天我们讲分层回复 rotation" });
  expect(transcript.status).toBe(200);
  expect(transcript.json.blocks[0].transcript).toContain("分层回复");
  // A `*` key is not enough for an agent to edit.
  const star = await issueApiKey(db, { actorId: agent, name: "star", scopes: { actions: ["*"] } });
  expect((await call(star, "POST", `/course-sections/${c.sectionId}/lessons`, { title: "x" })).status).toBe(403);
  // The TA sees the roster; students do not.
  expect((await call(key, "GET", `/courses/${c.courseId}/members`)).status).toBe(200);
  expect((await call(s.keys.member, "GET", `/courses/${c.courseId}/members`)).status).toBe(403);
  // Every agent write is audited.
  const audited = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.actorId, agent), eq(schema.auditLog.action, "courses.transcript_set")));
  expect(audited).toHaveLength(1);

  // Transcripts are searchable, by members who can open the lesson.
  const hits = (await call(s.keys.member, "GET", `/course-lessons/search?q=rotation&courseId=${c.courseId}`)).json.items;
  expect(hits.map((h: any) => h.lessonId)).toEqual([c.lessonIds[0]]);
  expect(hits[0].snippet).toContain("rotation");
});

test("a lesson's discussion post is shown only to those who can read its space", async () => {
  const general = await call(admin, "POST", `/spaces/${s.spaces.general.id}/posts`, { title: "讨论", body: doc("聊聊") });
  const secret = await call(admin, "POST", `/spaces/${s.spaces.staff.id}/posts`, { title: "内部", body: doc("内部") });
  const c = await course({}, [{ title: "一" }, { title: "二" }]);
  await call(admin, "PATCH", `/course-lessons/${c.lessonIds[0]}`, { discussionPostId: general.json.id });
  await call(admin, "PATCH", `/course-lessons/${c.lessonIds[1]}`, { discussionPostId: secret.json.id });
  expect((await call(s.keys.member, "GET", `/course-lessons/${c.lessonIds[0]}`)).json.discussionPostId).toBe(general.json.id);
  expect((await call(s.keys.member, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.discussionPostId).toBeNull();
  // Or the instructor opens one in a post space.
  const opened = await call(admin, "POST", `/course-lessons/${c.lessonIds[1]}/discussion`, { spaceId: s.spaces.general.id });
  expect(opened.json.discussionPostId).not.toBe(secret.json.id);
  expect((await call(s.keys.member, "GET", `/course-lessons/${c.lessonIds[1]}`)).json.discussionPostId).toBe(opened.json.discussionPostId);
});

test("sections and lessons: reorder, move between sections, delete only empty sections", async () => {
  const c = await course({}, [{ title: "A" }, { title: "B" }]);
  const other = (await call(admin, "POST", `/courses/${c.courseId}/sections`, { title: "第二章" })).json;
  await call(admin, "PUT", `/courses/${c.courseId}/sections/order`, { sectionIds: [other.id, c.sectionId] });
  await call(admin, "PUT", `/course-sections/${other.id}/lessons/order`, { lessonIds: [c.lessonIds[1]] });
  const detail = (await call(admin, "GET", `/courses/${c.courseId}`)).json;
  expect(detail.sections.map((x: any) => [x.title, x.lessons.map((l: any) => l.title)])).toEqual([
    ["第二章", ["B"]],
    ["第一章", ["A"]],
  ]);
  expect((await call(admin, "DELETE", `/course-sections/${other.id}`)).status).toBe(409);
  await call(admin, "DELETE", `/course-lessons/${c.lessonIds[1]}`);
  expect((await call(admin, "DELETE", `/course-sections/${other.id}`)).status).toBe(200);
  // A space created as a course gets default course settings.
  const space = await call(admin, "POST", "/spaces", { name: "旧课程", type: "course" });
  expect((await call(admin, "GET", `/courses/${space.json.id}`)).json.settings.access).toBe("open");
  expect((await call(admin, "GET", `/courses/${s.spaces.general.id}`)).status).toBe(404);
});

test("the worker tells students once when a dripped section opens", async () => {
  const c = await course({}, [{ title: "开篇" }]);
  const drip = (await call(admin, "POST", `/courses/${c.courseId}/sections`, { title: "第二周", drip: "days", dripDays: 7 })).json;
  const lesson = (await call(admin, "POST", `/course-sections/${drip.id}/lessons`, { title: "第二周课" })).json;
  await call(admin, "POST", `/courses/${c.courseId}/publish`, { lessonIds: [lesson.id] });
  const ivy = await member("Ivy");
  await call(ivy.key, "POST", `/courses/${c.courseId}/enroll`);
  expect(await sendCourseUnlockNotices(db)).toBe(0);
  await db.update(schema.courseEnrollments).set({ enrolledAt: new Date(Date.now() - 7.5 * 86_400_000) }).where(eq(schema.courseEnrollments.actorId, ivy.id));
  expect(await sendCourseUnlockNotices(db)).toBe(1);
  expect(await sendCourseUnlockNotices(db)).toBe(0);
  const notes = (await call(ivy.key, "GET", "/notifications")).json.items;
  expect(notes.find((x: any) => x.type === "course.section_unlocked")).toMatchObject({ subjectId: c.courseId, data: { sectionTitle: "第二周" } });
});
