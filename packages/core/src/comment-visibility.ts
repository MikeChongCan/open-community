import { eq, or, sql } from "drizzle-orm";
import { schema } from "@terminus/db";
import type { Ctx } from "./context";
import { notBlockedByViewer } from "./blocks";

const { comments } = schema;

/**
 * Which `comments` rows of a post a viewer gets, wherever comments are shown: published ones and their own held ones,
 * without what someone they blocked wrote and the replies under it. Deleted rows and a hidden comment section are the
 * caller's to leave out.
 */
export const commentSeenByViewer = (ctx: Pick<Ctx, "viewer">) => [
  or(eq(comments.status, "published"), eq(comments.authorId, ctx.viewer.id)),
  notBlockedByViewer(ctx, comments.authorId),
  notBlockedByViewer(ctx, sql`(select pc.author_id from comments pc where pc.id = ${comments.parentId})`),
];
