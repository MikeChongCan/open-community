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
  if (postId) return { pathname: "/posts/[postId]", params: data.firstReply ? { postId, reply: n.subjectId } : { postId } };
  return null;
}

/** The screen a push notification's `path` (from the worker) opens: the same paths as the web app. */
export function pushPathHref(path: unknown): Href {
  if (typeof path !== "string") return "/notifications";
  const [, kind, id] = path.split("/");
  if (id && kind === "posts") return { pathname: "/posts/[postId]", params: { postId: id } };
  if (id && kind === "events") return { pathname: "/events/[eventId]", params: { eventId: id } };
  if (id && kind === "messages") return { pathname: "/messages/[roomId]", params: { roomId: id } };
  if (kind === "leaderboard") return "/leaderboard";
  return "/notifications";
}
