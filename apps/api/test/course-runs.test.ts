import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { issueApiKey, syncEventMembership } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";
import { translate } from "@terminus/i18n/server";

/** Server text as members of the test community read it (its default language, zh-CN), whatever the catalogs hold. */
const zh = (id: string, values?: Record<string, unknown>) => translate("zh-CN", { id }, values);

/**
 * Cohorts (#14): runs of a course with weeks, events and their own spaces. Enrolling grants the course, adds the
 * student to the run's spaces and invites them to every event (late enrollees included); removal takes it all back.
 * Run-relative drip, capacity with a waitlist, applications (agents suggest, people decide), bulk seats, the run's
 * calendar feed, replays, recaps by a summarizer agent, and reflections.
 */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db, [], { webUrl: "https://example.test" });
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
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const doc = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

async function member(name: string, opts: { email?: string; kind?: "human" | "agent"; scopes?: string[] } = {}) {
  const [actor] = await db
    .insert(schema.actors)
    .values({ communityId: s.communityId, kind: opts.kind ?? "human", handle: `${name.toLowerCase()}${n++}`, displayName: name, role: "member", email: opts.email })
    .returning();
  return { id: actor!.id, key: await issueApiKey(db, { actorId: actor!.id, name: "test", scopes: { actions: opts.scopes ?? ["*"] } }) };
}

/** A private course with two sections (one dripped 7 days) and a published lesson in each. */
async function course(settings: Record<string, unknown> = {}) {
  const created = await call(admin, "POST", "/courses", { name: `Cohort course ${n++}`, visibility: "open", access: "private", ...settings });
  expect(created.status).toBe(200);
  const courseId = created.json.id as string;
  const first = await call(admin, "POST", `/courses/${courseId}/sections`, { title: "第一周：起步" });
  const second = await call(admin, "POST", `/courses/${courseId}/sections`, { title: "第二周：深入", drip: "days", dripDays: 7 });
  const lessons = [];
  for (const sectionId of [first.json.id, second.json.id]) {
    const l = await call(admin, "POST", `/course-sections/${sectionId}/lessons`, { title: `课时 ${n++}`, blocks: [{ type: "text", doc: doc("内容") }] });
    lessons.push(l.json.id as string);
  }
  await call(admin, "POST", `/courses/${courseId}/publish`, { lessonIds: lessons });
  return { courseId, sectionIds: [first.json.id as string, second.json.id as string], lessonIds: lessons };
}

async function run(courseId: string, extra: Record<string, unknown> = {}) {
  // Exactly 4 weeks from one clock reading: two `at()` calls a millisecond apart made it 4 weeks and 1 ms (5 weeks).
  const startsAt = at(-3);
  const endsAt = new Date(Date.parse(startsAt) + 28 * DAY).toISOString();
  const r = await call(admin, "POST", `/courses/${courseId}/runs`, { title: `第 ${n++} 期`, startsAt, endsAt, timezone: "Asia/Shanghai", ...extra });
  if (r.status !== 200) console.log(r.json);
  expect(r.status).toBe(200);
  return r.json;
}

async function runEvent(runId: string, extra: Record<string, unknown> = {}) {
  const r = await call(admin, "POST", `/course-runs/${runId}/events`, {
    title: `直播课 ${n++}`,
    body: doc("本周直播"),
    startsAt: at(2),
    endsAt: at(2.05),
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://zoom.example/j/9" },
    ...extra,
  });
  if (r.status !== 200) console.log(r.json);
  expect(r.status).toBe(200);
  return r.json;
}

const invitationsOf = (actorId: string, eventId: string) =>
  db.select().from(schema.eventInvitations).where(and(eq(schema.eventInvitations.eventId, eventId), eq(schema.eventInvitations.actorId, actorId)));
const notificationsOf = (actorId: string, type: string) =>
  db.select().from(schema.notifications).where(and(eq(schema.notifications.recipientId, actorId), eq(schema.notifications.type, type)));
const isMember = async (spaceId: string, actorId: string) =>
  (await db.select().from(schema.spaceMembers).where(and(eq(schema.spaceMembers.spaceId, spaceId), eq(schema.spaceMembers.actorId, actorId)))).length > 0;

beforeAll(async () => {
  s = await seed(db, `runs-${Date.now()}`);
  admin = s.keys.admin;
});

afterAll(() => db.$client.end());

test("creating a run: weeks mapped to sections, secret discussion and event spaces, only instructors and admins", async () => {
  const c = await course();
  const someone = await member("Someone");
  expect((await call(someone.key, "POST", `/courses/${c.courseId}/runs`, { title: "x", startsAt: at(1), endsAt: at(10), timezone: "Asia/Shanghai" })).status).toBe(403);
  const r = await run(c.courseId, { capacity: 30, refundPolicy: "开课后两周内全额退款（需付费模块，暂只展示）" });
  expect(r.weekCount).toBe(4);
  expect(r.weeks.map((w: any) => w.sections.map((x: any) => x.id))).toEqual([[c.sectionIds[0]], [c.sectionIds[1]], [], []]);
  expect(r.refundPolicy).toContain("全额退款");
  expect(r.canManage).toBe(true);
  const spaces = await db.select().from(schema.spaces).where(eq(schema.spaces.id, r.spaceId));
  expect(spaces[0]).toMatchObject({ type: "chat", visibility: "secret" });
  const [eventSpace] = await db.select().from(schema.spaces).where(eq(schema.spaces.id, r.eventSpaceId));
  expect(eventSpace).toMatchObject({ type: "events", visibility: "secret", eventRsvpMode: "invited", membersCanPost: false });
  // Outsiders see the run's card on the course page, never its spaces.
  const seen = await call(someone.key, "GET", `/course-runs/${r.id}`);
  expect(seen.status).toBe(200);
  expect(seen.json.spaceId).toBeNull();
  expect(seen.json.calendarFeedPath).toBeNull();
  expect((await call(someone.key, "GET", `/spaces/${r.spaceId}`)).status).toBe(404);

  // Weeks can be rearranged; a section of another course is refused.
  const other = await course();
  expect((await call(admin, "PUT", `/course-runs/${r.id}/weeks`, { weeks: [{ number: 1, sectionIds: [other.sectionIds[0]] }] })).status).toBe(400);
  const arranged = await call(admin, "PUT", `/course-runs/${r.id}/weeks`, { weeks: [{ number: 1, title: "热身", sectionIds: c.sectionIds }] });
  expect(arranged.json.weeks[0]).toMatchObject({ title: "热身", sections: [{ id: c.sectionIds[0] }, { id: c.sectionIds[1] }] });
  expect(arranged.json.weeks[1].sections).toEqual([]);
});

test("enrolling grants the course, adds to the run's spaces and invites to every event; removal takes it all back", async () => {
  const c = await course();
  const r = await run(c.courseId);
  const before = await runEvent(r.id, { weekId: r.weeks[1].id });
  const student = await member("Student");
  // A private course: no access before enrolling.
  expect((await call(student.key, "GET", `/courses/${c.courseId}`)).json.granted).toBe(false);

  const enrolled = await call(student.key, "POST", `/course-runs/${r.id}/enroll`);
  expect(enrolled.status).toBe(200);
  expect(enrolled.json.viewer).toEqual({ status: "enrolled", role: "student" });
  expect(enrolled.json.spaceId).toBe(r.spaceId);
  expect(enrolled.json.weeks[1].events.map((e: any) => e.id)).toEqual([before.id]);
  const courseView = (await call(student.key, "GET", `/courses/${c.courseId}`)).json;
  expect(courseView.granted).toBe(true);
  expect(courseView.enrollment).toMatchObject({ source: "run", runId: r.id });
  expect(await isMember(r.spaceId, student.id)).toBe(true);
  expect(await isMember(r.eventSpaceId, student.id)).toBe(true);
  // Late enrollee: invited to the event published before they enrolled.
  expect((await invitationsOf(student.id, before.id))[0]?.notifiedAt).toBeTruthy();
  expect(await notificationsOf(student.id, "course_run.enrolled")).toHaveLength(1);
  // An event published after enrolling invites them on publish.
  const after = await runEvent(r.id);
  expect(await invitationsOf(student.id, after.id)).toHaveLength(1);
  expect((await call(student.key, "POST", `/events/${after.id}/rsvp`, { status: "going" })).json.status).toBe("going");
  // The discussion space is theirs to write in.
  const room = await call(student.key, "GET", `/spaces/${r.spaceId}/chat`);
  expect(room.status).toBe(200);
  expect((await call(student.key, "POST", `/conversations/${room.json.id}/messages`, { body: doc("大家好") })).status).toBe(200);
  // Students do not post events in the run.
  expect((await call(student.key, "POST", `/course-runs/${r.id}/events`, { title: "x", body: doc("x"), startsAt: at(3), endsAt: at(3.1), timezone: "Asia/Shanghai", location: { type: "tbd" } })).status).toBe(403);
  // Only one run of a course at a time.
  const r2 = await run(c.courseId);
  expect((await call(student.key, "POST", `/course-runs/${r2.id}/enroll`)).status).toBe(409);

  // Removed: course grant, spaces, invitations and RSVPs all go.
  const member2 = await member("Other");
  expect((await call(member2.key, "DELETE", `/course-runs/${r.id}/members/${student.id}`)).status).toBe(403);
  expect((await call(admin, "DELETE", `/course-runs/${r.id}/members/${student.id}`)).status).toBe(200);
  expect((await call(student.key, "GET", `/courses/${c.courseId}`)).json.granted).toBe(false);
  expect(await isMember(r.spaceId, student.id)).toBe(false);
  expect(await invitationsOf(student.id, before.id)).toHaveLength(0);
  expect(await invitationsOf(student.id, after.id)).toHaveLength(0);
  expect(await db.select().from(schema.eventRsvps).where(and(eq(schema.eventRsvps.eventId, after.id), eq(schema.eventRsvps.actorId, student.id)))).toHaveLength(0);
  expect(await notificationsOf(student.id, "course_run.removed")).toHaveLength(1);
  expect((await call(student.key, "GET", `/spaces/${r.spaceId}`)).status).toBe(404);
  expect((await call(student.key, "GET", `/conversations/${room.json.id}/messages`)).status).toBe(404);
  // The outbox handler arriving later changes nothing.
  expect(await syncEventMembership(db, r.eventSpaceId, student.id)).toEqual({ invited: 0, withdrawn: 0 });

  // Removing them from the course itself goes through the run too.
  const again = await member("Again");
  await call(again.key, "POST", `/course-runs/${r.id}/enroll`);
  expect((await call(admin, "DELETE", `/courses/${c.courseId}/members/${again.id}`)).status).toBe(200);
  expect(await isMember(r.eventSpaceId, again.id)).toBe(false);
  const [row] = await db.select().from(schema.courseRunMembers).where(and(eq(schema.courseRunMembers.runId, r.id), eq(schema.courseRunMembers.actorId, again.id)));
  expect(row!.status).toBe("removed");
});

test("drip relative to the run's start", async () => {
  const c = await course({ dripFrom: "run_start" });
  const started = await run(c.courseId, { startsAt: at(-10), endsAt: at(20) });
  const upcoming = await run(c.courseId, { startsAt: at(1), endsAt: at(30) });
  const [early, late] = [await member("Early"), await member("Late")];
  await call(early.key, "POST", `/course-runs/${started.id}/enroll`);
  await call(late.key, "POST", `/course-runs/${upcoming.id}/enroll`);
  // Started 10 days ago: the section dripped 7 days after the start is open, though Early enrolled today.
  const a = (await call(early.key, "GET", `/courses/${c.courseId}`)).json;
  expect(a.sections[1].locked).toBe(false);
  // Starts tomorrow: it opens 7 days after the start.
  const b = (await call(late.key, "GET", `/courses/${c.courseId}`)).json;
  expect(b.sections[1].locked).toBe(true);
  expect(new Date(b.sections[1].unlockAt).getTime()).toBe(new Date(upcoming.startsAt).getTime() + 7 * DAY);
  expect(b.sections[1].lessons[0].lock.kind).toBe("drip");
});

test("capacity and the waitlist: a full run waitlists, a freed seat lets the next student in with their invitations", async () => {
  const c = await course();
  const r = await run(c.courseId, { capacity: 1 });
  const ev = await runEvent(r.id);
  const [a, b, d] = [await member("Ann"), await member("Ben"), await member("Dan")];
  expect((await call(a.key, "POST", `/course-runs/${r.id}/enroll`)).json.viewer.status).toBe("enrolled");
  const waiting = await call(b.key, "POST", `/course-runs/${r.id}/enroll`);
  expect(waiting.json.viewer.status).toBe("waitlisted");
  expect(waiting.json.full).toBe(true);
  expect(waiting.json.enrollGate.code).toBe("waitlisted");
  expect(await notificationsOf(b.id, "course_run.waitlisted")).toHaveLength(1);
  expect(await isMember(r.spaceId, b.id)).toBe(false);
  await call(d.key, "POST", `/course-runs/${r.id}/enroll`);
  // Ann leaves: Ben (first in line) gets the seat, the course, the spaces and the event invitation.
  expect((await call(a.key, "POST", `/course-runs/${r.id}/leave`)).json.viewer.status).toBe("withdrawn");
  expect((await call(b.key, "GET", `/course-runs/${r.id}`)).json.viewer.status).toBe("enrolled");
  expect(await notificationsOf(b.id, "course_run.promoted")).toHaveLength(1);
  expect(await invitationsOf(b.id, ev.id)).toHaveLength(1);
  expect(await invitationsOf(a.id, ev.id)).toHaveLength(0);
  expect((await call(d.key, "GET", `/course-runs/${r.id}`)).json.viewer.status).toBe("waitlisted");
  // More seats let the rest in.
  await call(admin, "PATCH", `/course-runs/${r.id}`, { capacity: 5 });
  expect((await call(d.key, "GET", `/course-runs/${r.id}`)).json.viewer.status).toBe("enrolled");
  // Closed enrollment.
  await call(admin, "PATCH", `/course-runs/${r.id}`, { enrollmentOpen: false });
  const shut = await call((await member("Shut")).key, "POST", `/course-runs/${r.id}/enroll`);
  expect(shut.status).toBe(403);
});

test("a waitlisted student who gets into another run leaves this waitlist and holds no seat here", async () => {
  const c = await course();
  const [ra, rb] = [await run(c.courseId, { capacity: 1 }), await run(c.courseId)];
  const [a, b, d] = [await member("Ann"), await member("Ben"), await member("Dan")];
  await call(a.key, "POST", `/course-runs/${ra.id}/enroll`);
  expect((await call(b.key, "POST", `/course-runs/${ra.id}/enroll`)).json.viewer.status).toBe("waitlisted");
  expect((await call(d.key, "POST", `/course-runs/${ra.id}/enroll`)).json.viewer.status).toBe("waitlisted");
  // Ben is admitted to run B (by an admin): his place in A's line goes.
  const added = await call(admin, "POST", `/course-runs/${rb.id}/members`, { actorIds: [b.id] });
  if (added.status !== 200) console.log(added.json);
  expect((await call(b.key, "GET", `/course-runs/${rb.id}`)).json.viewer.status).toBe("enrolled");
  expect((await call(b.key, "GET", `/course-runs/${ra.id}`)).json.viewer.status).toBe("withdrawn");
  // A stale entry from before this rule (Ben still first in A's line) does not take the freed seat from Dan.
  await db
    .update(schema.courseRunMembers)
    .set({ status: "waitlisted", statusAt: new Date(Date.now() - DAY) })
    .where(and(eq(schema.courseRunMembers.runId, ra.id), eq(schema.courseRunMembers.actorId, b.id)));
  await call(a.key, "POST", `/course-runs/${ra.id}/leave`);
  expect((await call(d.key, "GET", `/course-runs/${ra.id}`)).json.viewer.status).toBe("enrolled");
  expect((await call(b.key, "GET", `/course-runs/${ra.id}`)).json.viewer.status).toBe("withdrawn");
  expect((await call(b.key, "GET", `/course-runs/${rb.id}`)).json.viewer.status).toBe("enrolled");
});

test("applications: answers required, agents suggest with an explicit key, instructors decide", async () => {
  const c = await course();
  const r = await run(c.courseId, { admission: "application", capacity: 1, applicationQuestions: [{ prompt: "你现在做什么工作？" }, { prompt: "作品链接", required: false }] });
  const qid = r.applicationQuestions[0].id;
  const [ann, ben, cai] = [await member("Ann"), await member("Ben"), await member("Cai")];
  expect((await call(ann.key, "POST", `/course-runs/${r.id}/enroll`)).status).toBe(400);
  expect((await call(ann.key, "POST", `/course-runs/${r.id}/applications`, { answers: [] })).status).toBe(400);
  const applied = await call(ann.key, "POST", `/course-runs/${r.id}/applications`, { answers: [{ questionId: qid, answer: "产品经理" }] });
  expect(applied.json.application).toMatchObject({ status: "applied", answers: [{ prompt: "你现在做什么工作？", answer: "产品经理" }] });
  expect(applied.json.enrollGate.code).toBe("applied");
  expect(await notificationsOf(s.actors.admin.id, "course_run.applied")).toHaveLength(1);
  await call(ben.key, "POST", `/course-runs/${r.id}/applications`, { answers: [{ questionId: qid, answer: "设计师" }] });
  await call(cai.key, "POST", `/course-runs/${r.id}/applications`, { answers: [{ questionId: qid, answer: "学生" }] });

  // An agent TA: a `*` key is not enough to suggest; a key naming courseRuns.suggest is.
  const wild = await member("WildAgent", { kind: "agent" });
  const ta = await member("ReviewAgent", { kind: "agent", scopes: ["courseRuns.suggest", "courseRuns.read"] });
  await call(admin, "POST", `/course-runs/${r.id}/members`, { actorIds: [wild.id, ta.id], role: "ta" });
  expect((await call(wild.key, "POST", `/course-runs/${r.id}/applications/${ann.id}/suggestion`, { verdict: "approve", reason: "合适" })).status).toBe(403);
  expect((await call(ta.key, "POST", `/course-runs/${r.id}/applications/${ann.id}/suggestion`, { verdict: "approve", reason: "背景契合" })).status).toBe(200);
  // Agents never decide; members cannot see applications.
  expect((await call(ta.key, "POST", `/course-runs/${r.id}/applications/${ann.id}/review`, { decision: "approve" })).status).toBe(403);
  expect((await call(ben.key, "GET", `/course-runs/${r.id}/members?status=applied`)).status).toBe(403);
  const pending = await call(admin, "GET", `/course-runs/${r.id}/members?status=applied`);
  expect(pending.json.items).toHaveLength(3);
  expect(pending.json.items[0].suggestion).toMatchObject({ verdict: "approve", reason: "背景契合", by: { id: ta.id, kind: "agent" } });

  expect((await call(admin, "POST", `/course-runs/${r.id}/applications/${ann.id}/review`, { decision: "approve" })).json.status).toBe("enrolled");
  expect(await notificationsOf(ann.id, "course_run.approved")).toHaveLength(1);
  expect(await isMember(r.spaceId, ann.id)).toBe(true);
  // Full: the next approval goes to the waitlist.
  expect((await call(admin, "POST", `/course-runs/${r.id}/applications/${ben.id}/review`, { decision: "approve" })).json.status).toBe("waitlisted");
  expect((await call(admin, "POST", `/course-runs/${r.id}/applications/${cai.id}/review`, { decision: "reject", note: "下期见" })).json.status).toBe("rejected");
  expect((await call(cai.key, "GET", `/course-runs/${r.id}`)).json.application).toMatchObject({ status: "rejected", reviewNote: "下期见" });
  expect((await call(admin, "POST", `/course-runs/${r.id}/applications/${cai.id}/review`, { decision: "approve" })).status).toBe(409);
});

test("bulk seats for a company run: members enrolled, new emails become invited members, capacity holds", async () => {
  const c = await course();
  const r = await run(c.courseId, { admission: "invite", capacity: 3 });
  const outsider = await member("Outsider");
  const self = await call(outsider.key, "POST", `/course-runs/${r.id}/enroll`);
  expect(self.status).toBe(403);
  expect((await call(outsider.key, "GET", `/course-runs/${r.id}`)).json.enrollGate.code).toBe("invite_only");

  const known = `known-${Date.now()}@acme.example`;
  const employee = await member("Employee", { email: known });
  const fresh = `new-${Date.now()}@acme.example`;
  // Instructors who are not community admins cannot create members.
  const teacher = await member("Teacher");
  await call(admin, "POST", `/course-runs/${r.id}/members`, { actorIds: [teacher.id], role: "instructor" });
  expect((await call(teacher.key, "POST", `/course-runs/${r.id}/seats`, { invitees: [{ email: fresh }] })).status).toBe(403);

  const seated = await call(admin, "POST", `/course-runs/${r.id}/seats`, { invitees: [{ email: known.toUpperCase() }, { email: fresh, name: "新同事" }, { email: "not-an-email" }, { email: fresh }] });
  expect(seated.status).toBe(200);
  expect(seated.json.enrolled).toEqual([known]);
  expect(seated.json.invited).toEqual([fresh]);
  expect(seated.json.skipped.map((x: any) => x.reason).sort()).toEqual(["duplicate", "invalid"]);
  const [invited] = await db.select().from(schema.actors).where(and(eq(schema.actors.communityId, s.communityId), eq(schema.actors.email, fresh)));
  expect(invited).toMatchObject({ displayName: "新同事", status: "active", userId: null });
  expect(await isMember(r.spaceId, invited!.id)).toBe(true);
  expect(await isMember(r.spaceId, employee.id)).toBe(true);
  const roster = await call(admin, "GET", `/course-runs/${r.id}/members?status=enrolled`);
  expect(roster.json.items.filter((m: any) => m.source === "seat")).toHaveLength(2);
  // Three seats, two taken: two more do not fit.
  const over = await call(admin, "POST", `/course-runs/${r.id}/seats`, { invitees: [{ email: `a-${Date.now()}@acme.example` }, { email: `b-${Date.now()}@acme.example` }] });
  expect(over.status).toBe(400);
});

test("the run's calendar feed lists its events for members and stops for removed students", async () => {
  const c = await course();
  const r = await run(c.courseId);
  const ev = await runEvent(r.id, { title: "开营直播" });
  const student = await member("Feed");
  const detail = (await call(student.key, "POST", `/course-runs/${r.id}/enroll`)).json;
  expect(detail.calendarFeedPath).toContain(`space=${r.eventSpaceId}`);
  const feed = await call(null, "GET", detail.calendarFeedPath);
  expect(feed.status).toBe(200);
  expect(feed.text).toContain("BEGIN:VCALENDAR");
  expect(feed.text).toContain("开营直播");
  expect(feed.text).toContain(ev.id);
  await call(admin, "DELETE", `/course-runs/${r.id}/members/${student.id}`);
  expect((await call(null, "GET", detail.calendarFeedPath)).status).toBe(404);
});

test("replays and recaps: an ended event shows its recording; a summarizer agent posts the recap to the run space", async () => {
  const c = await course();
  const r = await run(c.courseId);
  const past = await runEvent(r.id, { title: "第一次直播", startsAt: at(-1), endsAt: at(-0.95) });
  const soon = await runEvent(r.id);
  const student = await member("Viewer");
  await call(student.key, "POST", `/course-runs/${r.id}/enroll`);
  expect((await call(admin, "PATCH", `/events/${past.id}`, { recordingUrl: "ftp://nope" })).status).toBe(400);
  await call(admin, "PATCH", `/events/${past.id}`, { recordingUrl: "https://video.example/replay/1" });
  const view = (await call(student.key, "GET", `/course-runs/${r.id}`)).json;
  const events = view.weeks.flatMap((w: any) => w.events);
  expect(events.find((e: any) => e.id === past.id)).toMatchObject({ ended: true, recordingUrl: "https://video.example/replay/1" });
  expect(events.find((e: any) => e.id === soon.id)).toMatchObject({ ended: false, recordingUrl: null });

  const wild = await member("Wild", { kind: "agent" });
  const summarizer = await member("Summarizer", { kind: "agent", scopes: ["courseRuns.recap"] });
  // Not teaching the run yet.
  expect((await call(summarizer.key, "POST", `/course-runs/${r.id}/events/${past.id}/recap`, { body: "要点" })).status).toBe(403);
  await call(admin, "POST", `/course-runs/${r.id}/members`, { actorIds: [wild.id, summarizer.id], role: "ta" });
  expect((await call(wild.key, "POST", `/course-runs/${r.id}/events/${past.id}/recap`, { body: "要点" })).status).toBe(403);
  expect((await call(summarizer.key, "POST", `/course-runs/${r.id}/events/${soon.id}/recap`, { body: "要点" })).status).toBe(400);
  const recap = await call(summarizer.key, "POST", `/course-runs/${r.id}/events/${past.id}/recap`, { body: "1. 讲了开营安排\n2. 第一周作业" });
  expect(recap.status).toBe(200);
  expect(recap.json.spaceId).toBe(r.spaceId);
  const [message] = await db.select().from(schema.chatMessages).where(eq(schema.chatMessages.id, recap.json.messageId));
  expect(message!.authorId).toBe(summarizer.id);
  expect(message!.bodyText).toContain(zh("Event recap | {event}", { event: "第一次直播" }));
  expect(await notificationsOf(student.id, "course_run.recap")).toHaveLength(1);
  expect((await call(summarizer.key, "POST", `/course-runs/${r.id}/events/${past.id}/recap`, { body: "again" })).status).toBe(409);
  const after = (await call(student.key, "GET", `/course-runs/${r.id}`)).json;
  expect(after.weeks.flatMap((w: any) => w.events).find((e: any) => e.id === past.id).recap).toEqual({ messageId: recap.json.messageId, spaceId: r.spaceId });
  // Audited as the agent.
  const [logged] = await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "courseRuns.recap"), eq(schema.auditLog.subjectId, r.id)));
  expect(logged!.actorId).toBe(summarizer.id);
});

test("reflections and the survey: students answer when a form opens; instructors read the summary; an agent's summary is a suggestion", async () => {
  const c = await course();
  const r = await run(c.courseId, { startsAt: at(-1), endsAt: at(27) });
  const [a, b] = [await member("Ref1"), await member("Ref2")];
  for (const m of [a, b]) await call(m.key, "POST", `/course-runs/${r.id}/enroll`);
  const goals = r.forms.find((f: any) => f.kind === "goals");
  expect(goals.open).toBe(true);
  expect((await call(a.key, "PUT", `/course-runs/${r.id}/responses/goals`, { answers: [] })).status).toBe(400);
  const done = await call(a.key, "PUT", `/course-runs/${r.id}/responses/goals`, { answers: [{ questionId: "goal", answer: "能独立做出一个产品原型" }] });
  expect(done.json.forms.find((f: any) => f.kind === "goals").response.answers[0].answer).toBe("能独立做出一个产品原型");
  await call(b.key, "PUT", `/course-runs/${r.id}/responses/goals`, { answers: [{ questionId: "goal", answer: "学会用户访谈" }] });
  // The mid-point check-in opens halfway through.
  expect((await call(a.key, "PUT", `/course-runs/${r.id}/responses/midpoint`, { answers: [{ questionId: "progress", answer: "3" }] })).status).toBe(400);
  // The survey's ratings are 1–5 once the last week comes (moved here by shortening the run).
  await call(admin, "PATCH", `/course-runs/${r.id}`, { endsAt: at(3) });
  expect((await call(a.key, "PUT", `/course-runs/${r.id}/responses/survey`, { answers: [{ questionId: "overall", answer: "9" }, { questionId: "recommend", answer: "5" }] })).status).toBe(400);
  await call(a.key, "PUT", `/course-runs/${r.id}/responses/survey`, { answers: [{ questionId: "overall", answer: "4" }, { questionId: "recommend", answer: "5" }] });
  await call(b.key, "PUT", `/course-runs/${r.id}/responses/survey`, { answers: [{ questionId: "overall", answer: "5" }, { questionId: "recommend", answer: "4" }, { questionId: "improve", answer: "多一些案例" }] });

  expect((await call(a.key, "GET", `/course-runs/${r.id}/responses`)).status).toBe(403);
  const results = (await call(admin, "GET", `/course-runs/${r.id}/responses`)).json;
  expect(results.students).toBe(2);
  const survey = results.forms.find((f: any) => f.kind === "survey");
  expect(survey.responses).toBe(2);
  expect(survey.questions[0]).toMatchObject({ average: 4.5, distribution: [0, 0, 0, 1, 1] });
  expect(survey.questions[2].answers).toEqual([{ actor: expect.objectContaining({ id: b.id }), answer: "多一些案例" }]);
  expect(results.forms.find((f: any) => f.kind === "goals").questions[0].answers).toHaveLength(2);

  const ta = await member("TaAgent", { kind: "agent", scopes: ["courseRuns.suggest", "courseRuns.read"] });
  await call(admin, "POST", `/course-runs/${r.id}/members`, { actorIds: [ta.id], role: "ta" });
  expect((await call(ta.key, "GET", `/course-runs/${r.id}/responses`)).status).toBe(200);
  const suggested = await call(ta.key, "POST", `/course-runs/${r.id}/summaries`, { body: "两位学员的目标偏实践：原型与访谈。" });
  expect(suggested.status).toBe(200);
  expect(await notificationsOf(s.actors.admin.id, "course_run.summary_suggested")).not.toHaveLength(0);
  expect((await call(admin, "GET", `/course-runs/${r.id}/responses`)).json.suggestions[0]).toMatchObject({ status: "suggested", suggestedBy: { id: ta.id } });
  expect((await call(ta.key, "POST", `/course-runs/${r.id}/summaries/${suggested.json.id}/decide`, { decision: "keep" })).status).toBe(403);
  await call(admin, "POST", `/course-runs/${r.id}/summaries/${suggested.json.id}/decide`, { decision: "dismiss" });
  expect((await call(admin, "GET", `/course-runs/${r.id}/responses`)).json.suggestions).toHaveLength(0);
});

test("the course page lists runs with seats; private courses hide them from outsiders", async () => {
  const c = await course();
  const r = await run(c.courseId, { capacity: 10 });
  const list = await call(s.keys.member, "GET", `/courses/${c.courseId}/runs`);
  expect(list.json.items.map((x: any) => x.id)).toContain(r.id);
  expect(list.json.items.find((x: any) => x.id === r.id)).toMatchObject({ seatsLeft: 10, phase: "active", admission: "open" });
  expect(list.json.canManage).toBe(false);
  const secret = await call(admin, "POST", "/courses", { name: `Secret ${n++}`, visibility: "secret" });
  await run(secret.json.id);
  expect((await call(s.keys.member, "GET", `/courses/${secret.json.id}/runs`)).status).toBe(404);
  const mine = await call(s.keys.member, "GET", "/me/course-runs");
  expect(mine.status).toBe(200);
});
