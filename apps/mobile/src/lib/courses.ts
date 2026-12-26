type Progress = { completed: number; total: number };
type Card = { id: string; enrolled: boolean; progress: Progress; lock: unknown; canView: boolean; nextLessonId: string | null };

export type CourseStage = "started" | "new" | "finished";

export function courseStage(course: { enrolled: boolean; progress: Progress }): CourseStage {
  if (course.progress.total > 0 && course.progress.completed >= course.progress.total) return "finished";
  return course.enrolled ? "started" : "new";
}

const ORDER: Record<CourseStage, number> = { started: 0, new: 1, finished: 2 };

/** A person opens Courses to go on: what they started first, what they finished last. Ties keep the server's order. */
export const orderCourses = <T extends Card>(courses: readonly T[]): T[] => [...courses].sort((a, b) => ORDER[courseStage(a)] - ORDER[courseStage(b)]);

/** The course to carry on with: the first started one that has a lesson open to them. */
export const continueCourse = <T extends Card>(courses: readonly T[]): T | undefined =>
  orderCourses(courses).find((c) => courseStage(c) === "started" && !c.lock && c.nextLessonId);

/** Where to go after finishing `courseId`: a course they started, else one they could start. */
export const followingCourse = <T extends Card>(courses: readonly T[], courseId: string): T | undefined =>
  orderCourses(courses).find((c) => c.id !== courseId && courseStage(c) !== "finished" && !c.lock && c.canView);

/** A lesson's number in the outline, from 1. */
export function lessonPlace<L extends { id: string; title: string }>(sections: readonly { lessons: readonly L[] }[], lessonId: string | null) {
  const lessons = sections.flatMap((s) => s.lessons);
  const index = lessons.findIndex((l) => l.id === lessonId);
  return index < 0 ? null : { number: index + 1, total: lessons.length, lesson: lessons[index] };
}
