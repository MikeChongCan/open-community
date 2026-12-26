import { expect, mock, test } from "bun:test";

// The Lingui macros are compiled away by Vite; here they only need to return the English text.
const text = (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values);
mock.module("@lingui/core/macro", () => ({ t: text, msg: text, plural: () => "" }));
const { courseStage, courseToResume, lessonPosition, orderCourses } = await import("@/lib/courses");

const course = (id: string, completed: number, total: number, over: Partial<{ granted: boolean; nextLessonId: string | null }> = {}) => ({
  id,
  progress: { completed, total, percent: total ? Math.round((completed / total) * 100) : 0 },
  granted: true,
  nextLessonId: completed < total ? `${id}-next` : null,
  ...over,
});

test("courses under way come first, furthest first, then the new ones, then the finished", () => {
  const list = [course("done", 4, 4), course("new", 0, 3), course("quarter", 1, 4), course("half", 4, 8), course("empty", 0, 0)];
  expect(orderCourses(list).map((c) => c.id)).toEqual(["half", "quarter", "new", "empty", "done"]);
});

test("one completed lesson of many is under way even when the percentage rounds to zero", () => {
  expect(courseStage({ completed: 1, total: 300, percent: 0 })).toBe("in_progress");
});

test("the course to continue is one the member may still open", () => {
  const lost = course("lost-access", 3, 4, { granted: false });
  const dripping = course("all-locked", 2, 4, { nextLessonId: null });
  expect(courseToResume([course("done", 4, 4), lost, dripping, course("open", 1, 4)])?.id).toBe("open");
  expect(courseToResume([course("done", 4, 4), course("new", 0, 3), lost])).toBeUndefined();
});

test("a lesson's number counts across sections", () => {
  const outline = { sections: [{ lessons: [{ id: "a" }, { id: "b" }] }, { lessons: [{ id: "c" }] }] };
  expect(lessonPosition(outline, "c")).toEqual({ number: 3, total: 3 });
  expect(lessonPosition(outline, "gone")).toBeNull();
});
