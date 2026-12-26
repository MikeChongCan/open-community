import { and, eq, inArray, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import type { Ctx } from "./context";

const { savedItems } = schema;

export async function savedIds(ctx: Ctx, subject: "post" | "comment" | "event" | "lesson" | "message", ids: string[]) {
  if (ids.length === 0) return new Set<string>();
  const column = {
    post: sql<string>`coalesce(${savedItems.postId}, ${savedItems.eventId})`,
    comment: sql<string>`${savedItems.commentId}`,
    event: sql<string>`${savedItems.eventId}`,
    lesson: sql<string>`${savedItems.lessonId}`,
    message: sql<string>`${savedItems.messageId}`,
  }[subject];
  const rows = await ctx.db
    .select({ id: column })
    .from(savedItems)
    .where(and(eq(savedItems.actorId, ctx.viewer.id), inArray(column, ids)));
  return new Set(rows.flatMap((r) => (r.id ? [r.id] : [])));
}
