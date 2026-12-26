import { notificationConversation, notificationPostId } from "@terminus/client";
import type { Href } from "expo-router";
import type { Notification } from "./types";

/**
 * Where a notification opens in the app (the web's notification center does the same). Moderation and join requests
 * go to the light moderation queue; instructor tools (submissions, progress) open the course.
 */
export function notificationHref(n: Pick<Notification, "type" | "subjectType" | "subjectId" | "data">): Href | null {
  const data = n.data as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  if (n.type === "join.requested" || n.type === "space.join_requested") return { pathname: "/admin/moderation", params: { tab: "join" } };
  if (n.type === "report.created" || n.type === "review.pending" || n.type === "moderation.suggested") return "/admin/moderation";
  if (n.type === "space.join_approved" || n.type === "space.join_rejected" || n.type === "space.added") return { pathname: "/spaces/[spaceId]", params: { spaceId: n.subjectId } };
  if ((n.type === "assignment.submitted" || n.type === "assignment.feedback_drafted" || n.type === "quiz.failed") && str(data.courseId))
    return { pathname: "/courses/[courseId]", params: { courseId: str(data.courseId)! } };
  if ((n.type === "assignment.feedback" || n.type === "assignment.due_soon") && str(data.lessonId)) return { pathname: "/lessons/[lessonId]", params: { lessonId: str(data.lessonId)! } };
  if (n.type === "course.granted" || n.type === "course.section_unlocked" || n.type === "course.nudge") return { pathname: "/courses/[courseId]", params: { courseId: n.subjectId } };
  if (n.subjectType === "event") return { pathname: "/events/[eventId]", params: { eventId: n.subjectId } };
  if (n.type === "level.up") return "/leaderboard";
  if (n.type === "profile.field_requested") return "/settings/profile";
  const chat = notificationConversation(n);
  if (chat) return { pathname: "/messages/[roomId]", params: chat.thread ? { roomId: chat.roomId, thread: chat.thread } : { roomId: chat.roomId } };
  const postId = notificationPostId(n);
  if (!postId) return null;
  // About a comment: the post opens at that comment (`reply` also shows the first-reply banner).
  if (n.subjectType !== "comment") return { pathname: "/posts/[postId]", params: { postId } };
  return { pathname: "/posts/[postId]", params: data.firstReply ? { postId, reply: n.subjectId } : { postId, comment: n.subjectId } };
}

/**
 * Where a tapped push opens: the same screen as the notification in the list (the worker sends what it is about),
 * else the screen its web `path` names (pushes from an older server).
 */
export function pushHref(push: Record<string, unknown>): Href {
  const { type, subjectType, subjectId, route } = push;
  if (typeof type === "string" && typeof subjectType === "string" && typeof subjectId === "string") {
    const href = notificationHref({ type, subjectType, subjectId, data: route && typeof route === "object" ? (route as Record<string, unknown>) : {} });
    if (href) return href;
  }
  return pushPathHref(push.path);
}

/** The screen a web path opens in the app. */
export function pushPathHref(path: unknown): Href {
  if (typeof path !== "string") return "/notifications";
  const [, kind, id] = path.split(/[?#]/)[0]!.split("/");
  if (id && kind === "posts") {
    const comment = /#comment-([^#?]+)$/.exec(path)?.[1];
    return { pathname: "/posts/[postId]", params: comment ? { postId: id, comment } : { postId: id } };
  }
  if (id && kind === "events") return { pathname: "/events/[eventId]", params: { eventId: id } };
  if (id && kind === "messages") return { pathname: "/messages/[roomId]", params: { roomId: id } };
  if (id && kind === "courses") return { pathname: "/courses/[courseId]", params: { courseId: id } };
  if (id && kind === "lessons") return { pathname: "/lessons/[lessonId]", params: { lessonId: id } };
  if (id && kind === "spaces") return { pathname: "/spaces/[spaceId]", params: { spaceId: id } };
  if (id && kind === "members") return { pathname: "/members/[actorId]", params: { actorId: id } };
  if (kind === "leaderboard") return "/leaderboard";
  return "/notifications";
}
