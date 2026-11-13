import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { issueApiKey } from "@terminus/core";
import { createDb, schema } from "@terminus/db";
import { createApp } from "../src/app";
import { seed } from "../src/seed";

/** The import write interface beyond posts and comments: members, space members, events and RSVPs (platform migration). */

const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
const app = createApp(db);
let s: Awaited<ReturnType<typeof seed>>;
let importer: string;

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

beforeAll(async () => {
  s = await seed(db, `imports-${Date.now()}`);
  importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "importer", scopes: { actions: ["import.write"] } });
});

afterAll(async () => {
  await db.$client.end();
});

test("imported members are unclaimed, keep their profile, role and join date, and nobody is welcomed", async () => {
  const body = { name: "Ada Lovelace", email: "Ada@Example.com", headline: "Analyst", bio: "Engines", role: "moderator", joinedAt: "2022-03-04T05:06:07.000Z" };
  expect((await call(s.keys.admin, "POST", "/import/members", body)).status).toBe(403);
  const res = await call(importer, "POST", "/import/members", body);
  expect(res.status).toBe(200);
  expect(res.json).toMatchObject({ handle: "ada", created: true });
  const [actor] = await db.select().from(schema.actors).where(eq(schema.actors.id, res.json.id));
  expect(actor).toMatchObject({ email: "ada@example.com", userId: null, displayName: "Ada Lovelace", headline: "Analyst", role: "moderator", status: "active" });
  expect(actor!.joinedAt.toISOString()).toBe(body.joinedAt);
  // The same email again is the same member, unchanged.
  expect((await call(importer, "POST", "/import/members", { ...body, name: "Someone else" })).json).toEqual({ id: res.json.id, handle: "ada", created: false });
  // No welcome DM, no member.joined for agents and workflows, no open spaces joined behind the import's back.
  const events = await db
    .select({ type: schema.outboxEvents.type })
    .from(schema.outboxEvents)
    .where(eq(sql`${schema.outboxEvents.payload}->>'subjectId'`, res.json.id));
  expect(events.map((e) => e.type)).toEqual(["member.imported"]);
  expect(await db.select().from(schema.spaceMembers).where(eq(schema.spaceMembers.actorId, res.json.id))).toEqual([]);

  // Members without an email (deleted on the old platform) still keep authorship of their content.
  const gone = await call(importer, "POST", "/import/members", { name: "Deleted member", status: "deactivated" });
  expect(gone.json.created).toBe(true);
});

test("space members are imported with role and join date, without notifications", async () => {
  const a = (await call(importer, "POST", "/import/members", { name: "Bea", email: "bea@example.com" })).json;
  const b = (await call(importer, "POST", "/import/members", { name: "Cy", email: "cy@example.com" })).json;
  const res = await call(importer, "POST", "/import/space-members", {
    spaceId: s.spaces.general.id,
    members: [
      { actorId: a.id, role: "moderator", joinedAt: "2021-01-01T00:00:00.000Z" },
      { actorId: b.id },
    ],
  });
  expect(res.json).toEqual({ added: 2 });
  const rows = await db
    .select()
    .from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, s.spaces.general.id), inArray(schema.spaceMembers.actorId, [a.id, b.id])));
  const bea = rows.find((r) => r.actorId === a.id)!;
  expect(bea).toMatchObject({ role: "moderator", source: "import" });
  expect(bea.joinedAt.toISOString()).toBe("2021-01-01T00:00:00.000Z");
  expect((await call(importer, "POST", "/import/space-members", { spaceId: s.spaces.general.id, members: [{ actorId: a.id }] })).json).toEqual({ added: 0 });
  const notes = await db.select().from(schema.notifications).where(inArray(schema.notifications.recipientId, [a.id, b.id]));
  expect(notes).toEqual([]);
});

test("events are imported with their times, place and hosts; past ones get no reminder; RSVPs keep their status", async () => {
  const [space] = await db.insert(schema.spaces).values({ communityId: s.communityId, type: "events", slug: `ev-${Date.now()}`, name: "Events" }).returning();
  const host = (await call(importer, "POST", "/import/members", { name: "Host", email: "host@example.com" })).json;
  const guest = (await call(importer, "POST", "/import/members", { name: "Guest", email: "guest@example.com" })).json;
  const past = await call(importer, "POST", "/import/events", {
    spaceId: space!.id,
    authorId: host.id,
    title: "Kickoff",
    body: doc("Welcome"),
    slug: "kickoff",
    createdAt: "2023-01-01T00:00:00.000Z",
    startsAt: "2023-01-10T12:00:00.000Z",
    endsAt: "2023-01-10T13:00:00.000Z",
    timezone: "Asia/Shanghai",
    location: { type: "online", url: "https://zoom.us/j/1" },
  });
  expect(past.status, JSON.stringify(past.json)).toBe(200);

  expect(past.json.slug).toBe("kickoff");
  const [row] = await db.select().from(schema.events).where(eq(schema.events.postId, past.json.id));
  expect(row).toMatchObject({ locationType: "online", url: "https://zoom.us/j/1", timezone: "Asia/Shanghai" });
  expect(row!.startsAt.toISOString()).toBe("2023-01-10T12:00:00.000Z");
  expect(await db.select().from(schema.eventReminders).where(eq(schema.eventReminders.eventId, past.json.id))).toEqual([]);
  expect((await db.select().from(schema.eventHosts).where(eq(schema.eventHosts.eventId, past.json.id))).map((h) => h.actorId)).toEqual([host.id]);

  const soon = new Date(Date.now() + 7 * 86400_000);
  const upcoming = await call(importer, "POST", "/import/events", {
    spaceId: space!.id,
    authorId: host.id,
    title: "Next",
    body: doc("Soon"),
    startsAt: soon.toISOString(),
    endsAt: new Date(soon.getTime() + 3600_000).toISOString(),
    timezone: "UTC",
    location: { type: "in_person", address: "Somewhere" },
  });
  expect(upcoming.status, JSON.stringify(upcoming.json)).toBe(200);
  expect((await db.select().from(schema.eventReminders).where(eq(schema.eventReminders.eventId, upcoming.json.id))).length).toBe(1);

  // Only event spaces take events.
  expect((await call(importer, "POST", "/import/events", { ...past.json, spaceId: s.spaces.general.id, authorId: host.id, title: "x", body: doc("x"), startsAt: "2023-01-10T12:00:00.000Z", endsAt: "2023-01-10T13:00:00.000Z", timezone: "UTC", location: { type: "tbd" } })).status).toBe(400);

  const rsvps = await call(importer, "POST", `/import/events/${past.json.id}/rsvps`, {
    rsvps: [{ actorId: guest.id, status: "going", respondedAt: "2023-01-05T00:00:00.000Z" }],
  });
  expect(rsvps.json).toEqual({ imported: 1 });
  const [rsvp] = await db.select().from(schema.eventRsvps).where(eq(schema.eventRsvps.eventId, past.json.id));
  expect(rsvp!.respondedAt.toISOString()).toBe("2023-01-05T00:00:00.000Z");
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, host.id))).toEqual([]);
});

test("an imported post keeps its closed poll quietly; bodies can be re-converted later without anything else changing", async () => {
  const author = (await call(importer, "POST", "/import/members", { name: "Pollster", email: "pollster@example.com" })).json;
  const post = await call(importer, "POST", "/import/posts", {
    spaceId: s.spaces.general.id,
    authorId: author.id,
    title: "Which day?",
    body: doc("Vote below"),
    createdAt: "2023-03-01T00:00:00.000Z",
    poll: { question: "Which day?", options: ["Mon", "Tue"], closesAt: "2023-03-08T00:00:00.000Z" },
  });
  expect(post.status, JSON.stringify(post.json)).toBe(200);
  const [poll] = await db.select().from(schema.polls).where(eq(schema.polls.postId, post.json.id));
  expect(poll!.closesAt!.toISOString()).toBe("2023-03-08T00:00:00.000Z");
  // Closed before the import: the worker does not tell its creator again.
  expect(poll!.closedNotifiedAt).not.toBeNull();
  const [before] = await db.select().from(schema.posts).where(eq(schema.posts.id, post.json.id));

  const updated = await call(importer, "PUT", `/import/posts/${post.json.id}/body`, { body: doc("Vote below, again") });
  expect(updated.json).toEqual({ id: post.json.id });
  const [after] = await db.select().from(schema.posts).where(eq(schema.posts.id, post.json.id));
  expect(after).toMatchObject({ bodyText: "Vote below, again", updatedAt: before!.updatedAt, lastActivityAt: before!.lastActivityAt });

  const comment = (await call(importer, "POST", "/import/comments", { postId: post.json.id, authorId: author.id, body: doc("Mon") })).json;
  expect((await call(importer, "PUT", `/import/comments/${comment.id}/body`, { body: doc("Monday") })).status).toBe(200);
  const [c] = await db.select().from(schema.comments).where(eq(schema.comments.id, comment.id));
  expect(c!.bodyText).toBe("Monday");

  // A post that got no poll the first time gets one with its new body; a person's own key cannot rewrite bodies.
  const plain = (await call(importer, "POST", "/import/posts", { spaceId: s.spaces.general.id, authorId: author.id, body: doc("No poll yet") })).json;
  await call(importer, "PUT", `/import/posts/${plain.id}/body`, { body: doc("Now with a poll"), poll: { question: "Yes?", options: ["Yes", "No"] } });
  expect((await db.select().from(schema.polls).where(eq(schema.polls.postId, plain.id))).length).toBe(1);
  expect((await call(s.keys.admin, "PUT", `/import/posts/${plain.id}/body`, { body: doc("x") })).status).toBe(403);
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, author.id))).toEqual([]);
});

test("courses are imported with their sections and lessons as they were; nobody is enrolled or told", async () => {
  // A course is a space: importing one also needs the scopes for spaces and course content.
  const importer = await issueApiKey(db, { actorId: s.actors.admin.id, name: "course importer", scopes: { actions: ["import.write", "spaces.*", "courses.*"] } });
  const course = await call(importer, "POST", "/import/courses", { name: "Foundations", visibility: "private", slug: "foundations" });
  expect(course.status, JSON.stringify(course.json)).toBe(200);
  expect(course.json.slug).toBe("foundations");
  const section = await call(importer, "POST", `/import/courses/${course.json.id}/sections`, { title: "Week 1", createdAt: "2022-01-01T00:00:00.000Z" });
  expect(section.status, JSON.stringify(section.json)).toBe(200);
  const lesson = await call(importer, "POST", `/import/sections/${section.json.id}/lessons`, {
    title: "Welcome",
    blocks: [
      { type: "video", url: "https://cdn.example.com/welcome.mp4", title: "Welcome", durationSeconds: 90 },
      { type: "text", doc: doc("Read this first") },
    ],
    status: "published",
    createdAt: "2022-01-02T00:00:00.000Z",
  });
  expect(lesson.status, JSON.stringify(lesson.json)).toBe(200);
  const draft = await call(importer, "POST", `/import/sections/${section.json.id}/lessons`, { title: "Later", blocks: [], status: "draft" });
  const rows = await db.select().from(schema.courseLessons).where(eq(schema.courseLessons.sectionId, section.json.id));
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  expect(byId[lesson.json.id]).toMatchObject({ status: "published", position: 0, bodyText: "Welcome\nRead this first" });
  expect(byId[lesson.json.id]!.publishedAt!.toISOString()).toBe("2022-01-02T00:00:00.000Z");
  expect(byId[draft.json.id]).toMatchObject({ status: "draft", position: 1, publishedAt: null });
  expect(await db.select().from(schema.courseEnrollments).where(eq(schema.courseEnrollments.courseId, course.json.id))).toEqual([]);
  // Who took it, quietly (the loader calls core directly; enrollments are not in the HTTP import interface).
  const { importCourseEnrollments } = await import("@terminus/core");
  const student = (await call(importer, "POST", "/import/members", { name: "Student", email: "student@example.com" })).json;
  const ctx = { db, viewer: { id: s.actors.admin.id, communityId: s.communityId, kind: "human" as const, role: "admin" as const, status: "active" as const, scopes: { actions: ["*", "import.write"] } } };
  expect(await importCourseEnrollments(ctx, { courseId: course.json.id, enrollments: [{ actorId: student.id, enrolledAt: new Date("2022-02-01T00:00:00.000Z") }] })).toEqual({ added: 1 });
  const [enrollment] = await db.select().from(schema.courseEnrollments).where(eq(schema.courseEnrollments.courseId, course.json.id));
  expect(enrollment).toMatchObject({ actorId: student.id, role: "student", source: "import" });
  expect(await db.select().from(schema.notifications).where(eq(schema.notifications.recipientId, student.id))).toEqual([]);
  expect((await call(s.keys.admin, "POST", "/import/courses", { name: "x" })).status).toBe(403);
});
