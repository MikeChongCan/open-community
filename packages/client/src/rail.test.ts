import { expect, test } from "bun:test";
import { comingSoon, homeLead, homeNext, nextCourse, waitingDiscussions } from "./rail";

const note = (id: string, type: string, postId: string | null, readAt: Date | null = null) =>
  ({ id, type, readAt, data: {}, preview: postId ? { postId, postTitle: `Post ${postId}`, excerpt: null } : null }) as any;

test("waiting: unread replies and mentions, one entry per post, newest first", () => {
  const got = waitingDiscussions([
    note("6", "post.reacted", "a"),
    note("5", "comment.replied", "b"),
    note("4", "post.commented", "a"),
    note("3", "comment.mentioned", "b"),
    note("2", "post.commented", "c", new Date()),
    note("1", "post.commented", null),
  ]);
  expect(got.map((w) => [w.postId, w.ids])).toEqual([
    ["b", ["5", "3"]],
    ["a", ["4"]],
  ]);
});

test("events: only those on now or within two weeks", () => {
  const now = Date.parse("2026-01-01T00:00:00Z");
  const at = (days: number) => ({ id: String(days), startsAt: new Date(now + days * 86_400_000) }) as any;
  expect(comingSoon([at(-0.1), at(13), at(15)], now).map((e) => e.id)).toEqual(["-0.1", "13"]);
});

test("next course: a started one that the member takes and may open", () => {
  const course = (id: string, extra: object) => ({ id, enrolled: true, granted: true, nextLessonId: "l", role: "student", progress: { completed: 0 }, ...extra }) as any;
  const taught = course("taught", { role: "instructor", progress: { completed: 3 } });
  const done = course("done", { nextLessonId: null, progress: { completed: 3 } });
  const fresh = course("fresh", {});
  const started = course("started", { progress: { completed: 1 } });
  expect(nextCourse([taught, done, fresh, started])?.id).toBe("started");
  expect(nextCourse([taught, done, fresh])?.id).toBe("fresh");
  expect(nextCourse([taught, done])).toBeUndefined();
});

const HOUR = 3_600_000;
const event = (id: string, inHours: number, rsvp = "going") => ({ id, title: id, startsAt: new Date(inHours * HOUR), viewer: { rsvp } }) as any;
const lesson = { course: { id: "c" } as any, lesson: { id: "l", title: "Lesson 4" } };
const waiting = waitingDiscussions([note("1", "comment.replied", "a")]);

test("home row: replies, then an event (a confirmed place first), then the lesson", () => {
  expect(homeNext(waiting, [event("e", 1)], lesson)?.kind).toBe("discussions");
  expect(homeNext([], [event("w", 1, "waitlist"), event("g", 2)], lesson)).toMatchObject({ kind: "event", event: { id: "g" } });
  expect(homeNext([], [], lesson)?.kind).toBe("lesson");
  expect(homeNext([], [], null)).toBeNull();
});

test("home row and setting up: one of them, and only what will not keep goes before setting up", () => {
  const lead = (next: ReturnType<typeof homeNext>, setup: boolean) => homeLead(next, setup, 0);
  expect(lead(homeNext(waiting, [], null), true)).toBe("next");
  expect(lead(homeNext([], [event("tonight", 8)], null), true)).toBe("next");
  expect(lead(homeNext([], [event("next week", 7 * 24)], null), true)).toBe("setup");
  expect(lead(homeNext([], [event("next week", 7 * 24)], null), false)).toBe("next");
  expect(lead(homeNext([], [], lesson), true)).toBe("setup");
  expect(lead(null, false)).toBeNull();
});
