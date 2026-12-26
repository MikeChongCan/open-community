import { expect, test } from "bun:test";
import { continueCourse, followingCourse, lessonPlace, orderCourses } from "./courses";

const course = (id: string, completed: number, enrolled: boolean, extra: Partial<{ lock: unknown; canView: boolean }> = {}) => ({
  id,
  enrolled,
  progress: { completed, total: 6 },
  nextLessonId: completed < 6 ? `${id}-next` : null,
  lock: null,
  canView: true,
  ...extra,
});

const list = [course("done", 6, true), course("untouched", 0, false), course("halfway", 3, true), course("locked", 0, false, { lock: { kind: "paid" } })];

test("courses come in the order started, not started, finished", () => {
  expect(orderCourses(list).map((c) => c.id)).toEqual(["halfway", "untouched", "locked", "done"]);
});

test("the Continue card is the first started course with an open lesson", () => {
  expect(continueCourse(list)?.id).toBe("halfway");
  expect(continueCourse([course("done", 6, true), course("untouched", 0, false)])).toBeUndefined();
  expect(continueCourse([course("locked", 1, true, { lock: { kind: "level" } })])).toBeUndefined();
});

test("after a course, the next one is neither finished nor locked", () => {
  expect(followingCourse(list, "halfway")?.id).toBe("untouched");
  expect(followingCourse([course("done", 6, true), course("locked", 0, false, { lock: {} })], "done")).toBeUndefined();
});

test("a lesson knows its number across sections", () => {
  const sections = [{ lessons: [{ id: "a", title: "A" }] }, { lessons: [{ id: "b", title: "B" }, { id: "c", title: "C" }] }];
  expect(lessonPlace(sections, "c")).toMatchObject({ number: 3, total: 3, lesson: { title: "C" } });
  expect(lessonPlace(sections, "gone")).toBeNull();
});
