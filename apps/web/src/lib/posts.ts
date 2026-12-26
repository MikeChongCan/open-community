import { visibleMeta, type Client } from "@terminus/client";
import { fromWallInput, toWallInput } from "@/lib/wall-input";

export type Post = Awaited<ReturnType<Client["posts"]["get"]>>;
export type SpaceDetail = Awaited<ReturnType<Client["spaces"]["get"]>>;
export type Topic = Awaited<ReturnType<Client["topics"]["list"]>>["items"][number];
export type PostSort = SpaceDetail["postSettings"]["defaultSort"];

export { COMMENT_SORTS, formatFull, formatRelative, formatTime, POST_SORTS } from "@terminus/client";

const WEEK = 7 * 24 * 3_600_000;

/** When someone last commented, for "Last comment 12 min ago": only while it is news (this week). */
export function lastCommentAt(post: Parameters<typeof visibleMeta>[0] & Pick<Post, "lastActivityAt">, now = Date.now()): Date | null {
  // Only where this viewer may see both the post's time and that it has comments.
  const { date, comments } = visibleMeta(post);
  if (!comments || !date) return null;
  const at = post.lastActivityAt;
  return at > date && now - at.getTime() <= WEEK ? at : null;
}

/** Date ↔ the value of an `<input type="datetime-local">`, as the wall clock of the viewer's zone. */
export const toLocalInput = (d: Date) => toWallInput(d);
export const fromLocalInput = (value: string) => fromWallInput(value).toISOString();

/** Copies the post's link. */
export const copyPostLink = (postId: string) => navigator.clipboard?.writeText(`${window.location.origin}/posts/${postId}`);
