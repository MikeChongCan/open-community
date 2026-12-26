import { i18n } from "@lingui/core";
import { daysBetween, formatClock, formatDateTime } from "./format";
import type { Client, Orpc } from "./index";

/**
 * What waits for a member who is back: unread replies and mentions, then events they signed up for that start soon,
 * then their next lesson. The web's right rail and the one row Home has elsewhere (web and phones) follow it.
 */

type Notification = Awaited<ReturnType<Client["notifications"]["list"]>>["items"][number];
type Event = Awaited<ReturnType<Client["events"]["list"]>>["items"][number];
type Course = Awaited<ReturnType<Client["courses"]["list"]>>["items"][number];

/** The queries the rule reads, so every screen asks (and caches) the same. */
export const railQueries = (orpc: Orpc) => ({
  notifications: orpc.notifications.list.queryOptions({ input: { limit: 50 } }),
  going: orpc.events.list.queryOptions({ input: { filter: "going", limit: 3 } }),
  courses: orpc.courses.list.queryOptions({ input: { filter: "mine" } }),
  /** For the title of the next lesson. */
  course: (courseId: string) => orpc.courses.get.queryOptions({ input: { courseId } }),
});

/** Someone wrote to the member or about their post, under a post. Likes and followed posts wait for nothing. */
const ASKS = new Set(["post.commented", "comment.replied", "comment.mentioned", "post.mentioned"]);

export type Waiting = { postId: string; title: string; latest: Notification; ids: string[] };

/** The member's unread replies and mentions, one entry per post, the post with the newest first (as the list comes). */
export function waitingDiscussions(items: Notification[]): Waiting[] {
  const byPost = new Map<string, Waiting>();
  for (const n of items) {
    // No preview: the post or comment is gone.
    if (n.readAt || !ASKS.has(n.type) || !n.preview?.postId) continue;
    const found = byPost.get(n.preview.postId);
    if (found) found.ids.push(n.id);
    else byPost.set(n.preview.postId, { postId: n.preview.postId, title: n.preview.postTitle ?? n.preview.excerpt ?? "", latest: n, ids: [n.id] });
  }
  return [...byPost.values()];
}

const HOUR = 3_600_000;
const SOON = 14 * 24 * HOUR;

/** Of the events the member signed up for (not yet over), those on now or starting within two weeks. */
export const comingSoon = (events: Event[], now = Date.now()) => events.filter((e) => e.startsAt.getTime() - now <= SOON);

/** The course to go on with: one the member takes (not teaches) and may open, a started one before a new one. */
export function nextCourse(courses: Course[]) {
  const open = courses.filter((c) => c.enrolled && c.granted && c.nextLessonId && c.role !== "instructor" && c.role !== "ta");
  return open.find((c) => c.progress.completed > 0) ?? open[0];
}

export type HomeNext =
  | { kind: "discussions"; waiting: Waiting[] }
  | { kind: "event"; event: Event }
  | { kind: "lesson"; course: Course; lesson: { id: string; title: string } };

/** The most important of the three, or null. A place the member has comes before a waitlist one. */
export function homeNext(waiting: Waiting[], events: Event[], lesson: { course: Course; lesson: { id: string; title: string } } | null): HomeNext | null {
  if (waiting.length) return { kind: "discussions", waiting };
  const event = events.find((e) => e.viewer.rsvp === "going") ?? events[0];
  if (event) return { kind: "event", event };
  return lesson && { kind: "lesson", ...lesson };
}

/**
 * Which of the two rows Home may show above the posts, never both: what is next, or finishing setting up (the profile,
 * the first steps). Someone waiting for a reply, or an event within a day, will not keep; setting up will, and it
 * comes before an event further off or the next lesson, which are there every day.
 */
export function homeLead(next: HomeNext | null, setup: boolean, now = Date.now()): "next" | "setup" | null {
  const urgent = next?.kind === "discussions" || (next?.kind === "event" && next.event.startsAt.getTime() - now <= 24 * HOUR);
  if (next && (urgent || !setup)) return "next";
  return setup ? "setup" : null;
}

/** "on now", "today 8:00 PM", "tomorrow 8:00 PM", "Fri, Jan 9, 8:00 PM". */
function startsWhen(startsAt: Date, now: Date) {
  if (startsAt <= now) return i18n._(/* i18n */ { id: "on now", comment: "An event that has started and not ended" });
  const time = formatClock(startsAt);
  const days = daysBetween(now, startsAt);
  if (days === 0) return i18n._(/* i18n */ { id: "today {time}", values: { time } });
  if (days === 1) return i18n._(/* i18n */ { id: "tomorrow {time}", values: { time } });
  return formatDateTime(startsAt, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The row's words: what it is, and under or after it which one or when. */
export function homeNextText(next: HomeNext, now = new Date()): { title: string; detail?: string } {
  if (next.kind === "discussions")
    return {
      // Short, to stay on one line beside the longest sort on a 375 screen.
      title: i18n._(/* i18n */ { id: "{count, plural, one {# waiting for you} other {# waiting for you}}", values: { count: next.waiting.length } }),
      // One opens straight from the row, so say which.
      detail: next.waiting.length === 1 ? next.waiting[0]!.title : undefined,
    };
  if (next.kind === "lesson")
    return { title: i18n._(/* i18n */ { id: "Continue: {lesson}", comment: "Carry on with a course: the next lesson's title", values: { lesson: next.lesson.title } }) };
  const { event } = next;
  const state =
    event.viewer.rsvp === "going"
      ? i18n._(/* i18n */ { id: "Going", comment: "The member's own RSVP to an event" })
      : event.viewer.rsvp === "waitlist"
        ? i18n._(/* i18n */ { id: "On the waitlist" })
        : "";
  return { title: event.title, detail: [startsWhen(event.startsAt, now), state].filter(Boolean).join(" · ") };
}
