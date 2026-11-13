import path from "node:path";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import Stripe from "stripe";
import { z } from "zod";
import { schema } from "@terminus/db";
import { assertScope, defineModule, DomainError, domainErrors, implement, type Ctx } from "@terminus/sdk";
import { paywallStripeContract } from "./contract";
import { paywallStripeIssues, paywallStripeSubscriptions } from "./schema";
import { getConfig, setConfig, getMappings, setMappings, runBackfill, processEvent } from "./service";
import type { StripeReadonlyClient } from "./stripe";

const os = implement(paywallStripeContract).$context<Ctx>().use(domainErrors);

function assertAdmin(ctx: Ctx, scope: "paywall-stripe.read" | "paywall-stripe.write") {
  assertScope(ctx, scope);
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Admins only", "ADMINS_ONLY");
}

/** Optional client injection keeps integration tests entirely offline. */
export function createPaywallStripeModule(client?: StripeReadonlyClient) {
  const router = os.router({
    config: os.config.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "paywall-stripe.read");
      const config = await getConfig(ctx.db, ctx.viewer.communityId);
      return { config: config ? { stripeKeyEnv: config.stripeKeyEnv, webhookSecretEnv: config.webhookSecretEnv } : null };
    }),
    setConfig: os.setConfig.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "paywall-stripe.write");
      await setConfig(ctx.db, ctx.viewer.communityId, input);
      return { config: input };
    }),
    mappings: os.mappings.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "paywall-stripe.read");
      return { items: await groupedMappings(ctx) };
    }),
    setMappings: os.setMappings.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "paywall-stripe.write");
      await setMappings(ctx.db, ctx.viewer.communityId, input.items);
      return { items: await groupedMappings(ctx) };
    }),
    status: os.status.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "paywall-stripe.read");
      const communityId = ctx.viewer.communityId;
      const config = await getConfig(ctx.db, communityId);
      const [snapshots, grants, issues] = await Promise.all([
        ctx.db.select({ n: count() }).from(paywallStripeSubscriptions).where(eq(paywallStripeSubscriptions.communityId, communityId)),
        ctx.db.select({ n: count() }).from(schema.accessGroupMembers)
          .innerJoin(schema.accessGroups, eq(schema.accessGroups.id, schema.accessGroupMembers.accessGroupId))
          .where(and(eq(schema.accessGroups.communityId, communityId), eq(schema.accessGroupMembers.source, "paywall"))),
        ctx.db.select({ n: count() }).from(paywallStripeIssues).where(and(eq(paywallStripeIssues.communityId, communityId), isNull(paywallStripeIssues.resolvedAt))),
      ]);
      return { configured: !!config, snapshots: snapshots[0]!.n, grants: grants[0]!.n, openIssues: issues[0]!.n, lastBackfillAt: config?.lastBackfillAt ?? null };
    }),
    backfill: os.backfill.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "paywall-stripe.write");
      return runBackfill(ctx.db, ctx.viewer.communityId, client);
    }),
    issues: os.issues.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "paywall-stripe.read");
      const items = await ctx.db.select({ id: paywallStripeIssues.id, subscriptionId: paywallStripeIssues.subscriptionId, kind: paywallStripeIssues.kind, email: paywallStripeIssues.email, priceId: paywallStripeIssues.priceId, createdAt: paywallStripeIssues.createdAt })
        .from(paywallStripeIssues)
        .where(and(eq(paywallStripeIssues.communityId, ctx.viewer.communityId), isNull(paywallStripeIssues.resolvedAt)))
        .orderBy(desc(paywallStripeIssues.createdAt), desc(paywallStripeIssues.id)).limit(input.limit).offset(input.offset);
      return { items };
    }),
  });

  return defineModule({
    id: "paywall-stripe",
    name: "Stripe paywall",
    description: "Read-only takeover of existing Stripe subscriptions for community access.",
    router,
    scopes: ["paywall-stripe.read", "paywall-stripe.write"],
    migrations: { folder: path.resolve(import.meta.dirname, "../migrations") },
    webhook: async (request, { db, communityId }) => {
      if (!z.uuid().safeParse(communityId).success) return Response.json({ error: "Unknown community" }, { status: 404 });
      const config = await getConfig(db, communityId);
      if (!config) return Response.json({ error: "Paywall not configured" }, { status: 404 });
      const secret = process.env[config.webhookSecretEnv];
      if (!secret) return Response.json({ error: "Webhook signing secret unavailable" }, { status: 503 });
      const signature = request.headers.get("stripe-signature");
      if (!signature) return Response.json({ error: "Missing Stripe signature" }, { status: 400 });
      let event: Stripe.Event;
      try {
        event = await Stripe.webhooks.constructEventAsync(await request.text(), signature, secret);
      } catch {
        return Response.json({ error: "Invalid Stripe signature or payload" }, { status: 400 });
      }
      // Processing failures return 500 through the API so Stripe retries. Never acknowledge a failed reconciliation.
      return Response.json(await processEvent(db, communityId, event, client));
    },
  });
}

async function groupedMappings(ctx: Ctx) {
  const grouped = new Map<string, string[]>();
  for (const row of await getMappings(ctx.db, ctx.viewer.communityId)) {
    grouped.set(row.priceId, [...(grouped.get(row.priceId) ?? []), row.accessGroupId]);
  }
  return [...grouped].map(([priceId, accessGroupIds]) => ({ priceId, accessGroupIds }));
}

export default createPaywallStripeModule();
export { paywallStripeContract };
export { createStripeClient, type StripeReadonlyClient } from "./stripe";
