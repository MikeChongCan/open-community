import path from "node:path";
import { and, desc, eq, isNull } from "drizzle-orm";
import { assertScope, defineModule, DomainError, domainErrors, implement, type Ctx } from "@terminus/sdk";
import { newsletterContract } from "./contract";
import { newsletterDigestItems, newsletterSubscriptions } from "./schema";

const os = implement(newsletterContract).$context<Ctx>().use(domainErrors);

const router = os.router({
  status: os.status.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.read");
    const [row] = await ctx.db.select().from(newsletterSubscriptions).where(eq(newsletterSubscriptions.actorId, ctx.viewer.id));
    return { subscribed: !!row };
  }),
  subscribe: os.subscribe.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.subscribe");
    await ctx.db
      .insert(newsletterSubscriptions)
      .values({ actorId: ctx.viewer.id, communityId: ctx.viewer.communityId })
      .onConflictDoNothing();
    return { subscribed: true as const };
  }),
  unsubscribe: os.unsubscribe.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.subscribe");
    await ctx.db.delete(newsletterSubscriptions).where(eq(newsletterSubscriptions.actorId, ctx.viewer.id));
    return { subscribed: false as const };
  }),
  digestQueue: os.digestQueue.handler(async ({ context: ctx }) => {
    assertScope(ctx, "newsletter.read");
    if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Admins only", "ADMINS_ONLY");
    const rows = await ctx.db
      .select({ postId: newsletterDigestItems.postId })
      .from(newsletterDigestItems)
      .where(and(eq(newsletterDigestItems.communityId, ctx.viewer.communityId), isNull(newsletterDigestItems.sentAt)))
      .orderBy(desc(newsletterDigestItems.queuedAt));
    return { postIds: rows.map((r) => r.postId) };
  }),
});

export default defineModule({
  id: "newsletter",
  name: "Newsletter",
  description: "Newsletter subscriptions and a weekly digest of new posts.",
  router,
  scopes: ["newsletter.read", "newsletter.subscribe"],
  migrations: { folder: path.resolve(import.meta.dirname, "../migrations") },
  events: {
    "posts.create": [
      async (event, { db }) => {
        await db
          .insert(newsletterDigestItems)
          .values({ communityId: event.communityId, postId: event.subjectId })
          .onConflictDoNothing();
      },
    ],
  },
});

export { newsletterContract };
