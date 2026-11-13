import type { Client } from "@terminus/client";

export type Post = Awaited<ReturnType<Client["posts"]["get"]>>;
export type SpaceDetail = Awaited<ReturnType<Client["spaces"]["get"]>>;
export type Topic = Awaited<ReturnType<Client["topics"]["list"]>>["items"][number];
export type PostSort = SpaceDetail["postSettings"]["defaultSort"];

export { COMMENT_SORTS, formatFull, formatRelative, formatTime, POST_SORTS } from "@terminus/client";

/** Date ↔ the value of an `<input type="datetime-local">` (local time). */
export const toLocalInput = (d: Date) => {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};
export const fromLocalInput = (value: string) => new Date(value).toISOString();

/** Copies the post's link. */
export const copyPostLink = (postId: string) => navigator.clipboard?.writeText(`${window.location.origin}/posts/${postId}`);
