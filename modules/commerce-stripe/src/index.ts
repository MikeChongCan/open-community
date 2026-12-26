import path from "node:path";
import Stripe from "stripe";
import { z } from "zod";
import { getCourse, normalizePurchaseEmail } from "@terminus/core";
import { schema as core } from "@terminus/db";
import { assertScope, defineModule, DomainError, domainErrors, implement, type Ctx } from "@terminus/sdk";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { commerceStripeContract, WEBHOOK_EVENTS } from "./contract";
import {
  adminGroups,
  adminGroupSubscriptions,
  adminSubscriptions,
  billingPortal,
  cancelDeletedMemberSubscriptions,
  coursePlans,
  importSubscriptions,
  joinFreeGroup,
  leaveFreeGroup,
  memberCatalog,
  memberGroup,
  mySubscriptions,
  removePlan,
  setGroupListing,
  setPlan,
  spaceOffers,
  sweepSubscriptions,
} from "./groups";
import { publicRoutes, publicSeo } from "./public";
import { commerceStripeOrders, commerceStripeSubscriptions } from "./schema";
import {
  ACCEPTED_KEY,
  courseUrl,
  groupUrl,
  stripeSecretKeySource,
  stripeWebhookSecret,
  tenantOf,
  exportOrders,
  getConfig,
  getOrder,
  isAppleRelayEmail,
  listOrders,
  listPrices,
  myPurchases,
  offers,
  processEvent,
  reconcile,
  removePrice,
  resolveClient,
  retryOrder,
  setConfig,
  setPrice,
  startCheckout,
} from "./service";
import type { CommerceStripeClient } from "./stripe";

const os = implement(commerceStripeContract).$context<Ctx>().use(domainErrors);

function assertAdmin(ctx: Ctx, scope: "commerce-stripe.read" | "commerce-stripe.write") {
  assertScope(ctx, scope);
  if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Admins only", "ADMINS_ONLY");
}

/** Buying and billing are for people (agents never pay), on the web (WEB_URL is where Stripe sends them back). */
function assertBuyer(ctx: Ctx, resource?: string) {
  assertScope(ctx, "commerce-stripe.purchase", resource);
  if (ctx.viewer.kind !== "human") throw new DomainError("FORBIDDEN", "Only people can buy", "PEOPLE_BUY");
  if (!ctx.webUrl) throw new DomainError("BAD_REQUEST", "The web address (WEB_URL) is not configured", "PAYMENTS_NOT_CONFIGURED");
  return ctx.webUrl;
}

/** The address to paste into Stripe → Developers → Webhooks. */
const webhookUrl = (ctx: Ctx) => `${(ctx.files?.baseUrl ?? ctx.webUrl ?? "").replace(/\/$/, "")}/api/webhooks/commerce-stripe/${ctx.viewer.communityId}`;

const presentConfig = (c: NonNullable<Awaited<ReturnType<typeof getConfig>>>) => ({
  stripeKeyEnv: c.stripeKeyEnv,
  webhookSecretEnv: c.webhookSecretEnv,
  automaticTax: c.automaticTax,
  collectBillingAddress: c.collectBillingAddress,
  currency: c.currency,
  pastDueGraceDays: c.pastDueGraceDays,
});

/** Optional client injection keeps tests offline (no Stripe network calls). */
export function createCommerceStripeModule(client?: CommerceStripeClient) {
  const router = os.router({
    config: os.config.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      const c = await getConfig(ctx.db, ctx.viewer.communityId);
      return { config: c ? presentConfig(c) : null };
    }),
    setConfig: os.setConfig.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return { config: presentConfig(await setConfig(ctx.db, ctx.viewer.communityId, input, ctx.communitySlug)) };
    }),
    account: os.account.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      const c = await getConfig(ctx.db, ctx.viewer.communityId);
      // Only what this community may use is looked at: another community's variables (or, outside the main community,
      // the instance's settings) read as absent, never as present-but-refused.
      const main = (await tenantOf(ctx.db, ctx.viewer.communityId, ctx.communitySlug)).main;
      const found = await stripeSecretKeySource(ctx.db, c, ctx.communitySlug);
      const key = found?.value;
      const status = {
        configured: !!c,
        keyPresent: !!key,
        webhookSecretPresent: !!(await stripeWebhookSecret(ctx.db, c, ctx.communitySlug)),
        restrictedKey: !!key?.startsWith("rk_"),
        keySource: (found?.source ?? null) as "env" | "settings" | null,
        livemode: key ? /^[rs]k_live_/.test(key) : null,
        connected: false,
        account: null as { id: string; name: string | null } | null,
        error: null as string | null,
        webhookUrl: webhookUrl(ctx),
        webhookEvents: [...WEBHOOK_EVENTS],
        lastWebhookAt: c?.lastWebhookAt ?? null,
        lastWebhookType: c?.lastWebhookType ?? null,
        automaticTax: c?.automaticTax ?? false,
        collectBillingAddress: c?.collectBillingAddress ?? false,
        currency: c?.currency ?? "usd",
        pastDueGraceDays: c?.pastDueGraceDays ?? 7,
      };
      if (!client && (!c || !key)) {
        const missing = main ? "No Stripe key: set the environment variable the config names, or payments.stripeSecretKey in the settings center" : "No Stripe key: set the environment variables the config names";
        return { ...status, error: c ? missing : "Not configured" };
      }
      if (!client && !ACCEPTED_KEY.test(key!)) return { ...status, error: "Use a restricted key (rk_live_… / rk_test_…); full secret keys are accepted in test mode only" };
      try {
        const account = await (await resolveClient(ctx.db, ctx.viewer.communityId, client, ctx.communitySlug)).retrieveAccount();
        return { ...status, connected: true, account };
      } catch {
        // Restricted keys may lack "Account: read"; the key can still sell. Never echo provider errors (they may carry request details).
        return { ...status, error: "Could not read the Stripe account (give the restricted key Account read access, or check the key)" };
      }
    }),
    prices: os.prices.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return { items: await listPrices(ctx.db, ctx.viewer.communityId) };
    }),
    setPrice: os.setPrice.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return setPrice(ctx.db, ctx.viewer.communityId, input, client, ctx.communitySlug);
    }),
    removePrice: os.removePrice.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      await removePrice(ctx.db, ctx.viewer.communityId, input.courseId);
      return { ok: true as const };
    }),
    groups: os.groups.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return { items: await adminGroups(ctx.db, ctx.viewer.communityId) };
    }),
    groupSubscriptions: os.groupSubscriptions.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return adminGroupSubscriptions(ctx.db, ctx.viewer.communityId, input.accessGroupId);
    }),
    setGroupListing: os.setGroupListing.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return setGroupListing(ctx.db, ctx.viewer.communityId, input);
    }),
    coursePlans: os.coursePlans.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return { items: await coursePlans(ctx.db, ctx.viewer.communityId, input.courseId) };
    }),
    setPlan: os.setPlan.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return setPlan(ctx.db, ctx.viewer.communityId, input, client, ctx.communitySlug);
    }),
    removePlan: os.removePlan.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      await removePlan(ctx.db, ctx.viewer.communityId, input.planId, client, ctx.communitySlug);
      return { ok: true as const };
    }),
    subscriptions: os.subscriptions.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return adminSubscriptions(ctx.db, ctx.viewer.communityId, input);
    }),
    importSubscriptions: os.importSubscriptions.handler(async ({ context: ctx }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return importSubscriptions(ctx.db, ctx.viewer.communityId, client, ctx.communitySlug);
    }),
    catalog: os.catalog.handler(async ({ context: ctx }) => {
      assertScope(ctx, "commerce-stripe.purchase");
      return { items: await memberCatalog(ctx, client) };
    }),
    group: os.group.handler(async ({ context: ctx, input }) => {
      assertScope(ctx, "commerce-stripe.purchase");
      return memberGroup(ctx, { slug: input.slug }, client);
    }),
    spaceOffers: os.spaceOffers.handler(async ({ context: ctx, input }) => {
      assertScope(ctx, "commerce-stripe.purchase", input.spaceId);
      return { items: await spaceOffers(ctx, input.spaceId, client) };
    }),
    joinGroup: os.joinGroup.handler(async ({ context: ctx, input }) => {
      assertScope(ctx, "commerce-stripe.purchase", input.accessGroupId);
      return joinFreeGroup(ctx, input.accessGroupId, client);
    }),
    leaveGroup: os.leaveGroup.handler(async ({ context: ctx, input }) => {
      assertScope(ctx, "commerce-stripe.purchase", input.accessGroupId);
      return leaveFreeGroup(ctx, input.accessGroupId, client);
    }),
    checkout: os.checkout.handler(async ({ context: ctx, input }) => {
      const webUrl = assertBuyer(ctx, input.courseId ?? input.accessGroupId);
      const [actor] = await ctx.db.select({ email: core.actors.email }).from(core.actors).where(eq(core.actors.id, ctx.viewer.id));
      const rawEmail = ctx.session?.user.email ?? actor?.email ?? null;
      const email = isAppleRelayEmail(rawEmail) ? null : rawEmail;
      if (input.courseId) {
        // Seeing the course follows the core's rules (secret spaces stay 404); owning it short-circuits to the course.
        const course = await getCourse(ctx, input.courseId);
        const url = courseUrl(webUrl, input.courseId);
        if (course.purchase?.owned || course.granted) return { url: null, alreadyOwned: true, courseUrl: url, orderId: null };
        const result = await startCheckout(ctx.db, { communityId: ctx.viewer.communityId, courseId: input.courseId, planId: input.planId, webUrl, actorId: ctx.viewer.id, email, guest: false }, client, ctx.communitySlug);
        return { url: result.url, alreadyOwned: result.alreadyOwned, courseUrl: url, orderId: result.orderId };
      }
      // A group: anyone already in it (bought, given or joined) is not charged again.
      const group = await memberGroup(ctx, { accessGroupId: input.accessGroupId! }, client);
      const url = groupUrl(webUrl, group.slug);
      if (group.access.member) return { url: null, alreadyOwned: true, courseUrl: url, orderId: null };
      const result = await startCheckout(ctx.db, { communityId: ctx.viewer.communityId, accessGroupId: input.accessGroupId, planId: input.planId, webUrl, actorId: ctx.viewer.id, email, guest: false }, client, ctx.communitySlug);
      return { url: result.url, alreadyOwned: result.alreadyOwned, courseUrl: url, orderId: result.orderId };
    }),
    purchases: os.purchases.handler(async ({ context: ctx }) => {
      assertScope(ctx, "commerce-stripe.purchase");
      return { items: await myPurchases(ctx.db, ctx.viewer.communityId, ctx.viewer.id) };
    }),
    mySubscriptions: os.mySubscriptions.handler(async ({ context: ctx }) => {
      assertScope(ctx, "commerce-stripe.purchase");
      return mySubscriptions(ctx.db, ctx.viewer.communityId, ctx.viewer.id, client, ctx.communitySlug);
    }),
    billingPortal: os.billingPortal.handler(async ({ context: ctx, input }) => {
      const webUrl = assertBuyer(ctx);
      // The portal shows invoices and the card and can cancel: never handed to an MCP app acting for the member.
      if (ctx.via === "mcp" || ctx.oauthClientId) throw new DomainError("FORBIDDEN", "Open billing from the web app", "BILLING_WEB_ONLY");
      return billingPortal(ctx.db, ctx.viewer.communityId, ctx.viewer.id, webUrl, input.returnPath, client, ctx.communitySlug);
    }),
    orders: os.orders.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return listOrders(ctx.db, ctx.viewer.communityId, input);
    }),
    exportOrders: os.exportOrders.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.read");
      return exportOrders(ctx.db, ctx.viewer.communityId, input);
    }),
    retryOrder: os.retryOrder.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      await retryOrder(ctx.db, ctx.viewer.communityId, input.orderId, client, ctx.communitySlug);
      return getOrder(ctx.db, ctx.viewer.communityId, input.orderId);
    }),
    reconcile: os.reconcile.handler(async ({ context: ctx, input }) => {
      assertAdmin(ctx, "commerce-stripe.write");
      return reconcile(ctx.db, ctx.viewer.communityId, input.days, client, ctx.communitySlug);
    }),
  });

  return defineModule({
    id: "commerce-stripe",
    name: "Selling (Stripe)",
    description: "Sell courses and access groups with Stripe Checkout (one-time or subscriptions) on the deployment's own account; free groups members join themselves; webhooks grant and take back access.",
    router,
    scopes: ["commerce-stripe.read", "commerce-stripe.write", "commerce-stripe.purchase"],
    migrations: { folder: path.resolve(import.meta.dirname, "../migrations") },
    coursePurchase: (db, input) => offers(db, input, client),
    publicRoutes: publicRoutes(client),
    seo: publicSeo(client),
    // A deleted account: its emails are scrubbed first (orders and subscriptions stay, bookkeeping law), then its
    // subscriptions are cancelled in Stripe; a refusal does not undo the scrub and reaches admins (see `cancelOne`).
    events: {
      "actor.deleted": [
        async (event, { db }) => {
          // Rows tied to the account, and rows no account holds under its email (guest checkouts, unmatched subscriptions).
          const email = normalizePurchaseEmail(typeof event.payload.email === "string" ? event.payload.email : null);
          const scrub = <T extends typeof commerceStripeOrders | typeof commerceStripeSubscriptions>(t: T) =>
            or(eq(t.actorId, event.actorId), email ? and(eq(t.communityId, event.communityId), isNull(t.actorId), sql`lower(btrim(${t.email})) = ${email}`) : undefined);
          await db.update(commerceStripeOrders).set({ email: null }).where(scrub(commerceStripeOrders));
          await db.update(commerceStripeSubscriptions).set({ email: null }).where(scrub(commerceStripeSubscriptions));
          await cancelDeletedMemberSubscriptions(db, event.communityId, event.actorId, client);
        },
      ],
    },
    // Past-due grace endings and subscriptions whose webhooks may have been lost (see sweepSubscriptions).
    scheduled: [{ name: "subscriptions", everyMs: 10 * 60_000, run: ({ db }) => sweepSubscriptions(db, client) }],
    webhook: async (request, { db, communityId, communitySlug }) => {
      if (!z.uuid().safeParse(communityId).success) return Response.json({ error: "Unknown community" }, { status: 404 });
      const config = await getConfig(db, communityId);
      if (!config) return Response.json({ error: "Stripe selling is not configured" }, { status: 404 });
      const secret = await stripeWebhookSecret(db, config, communitySlug);
      if (!secret) return Response.json({ error: "Webhook signing secret unavailable" }, { status: 503 });
      const signature = request.headers.get("stripe-signature");
      if (!signature) return Response.json({ error: "Missing Stripe signature" }, { status: 400 });
      let event: Stripe.Event;
      try {
        event = await Stripe.webhooks.constructEventAsync(await request.text(), signature, secret);
      } catch {
        return Response.json({ error: "Invalid Stripe signature or payload" }, { status: 400 });
      }
      // A failure answers 500 (through the API's error handler) so Stripe retries; a failed grant is never acknowledged.
      return Response.json({ received: true, ...(await processEvent(db, communityId, event, client, communitySlug)) });
    },
  });
}

export default createCommerceStripeModule();
export * from "./contract";
export { createStripeClient, type CommerceStripeClient, type CheckoutSessionSnapshot, type SubscriptionFacts } from "./stripe";
export { sweepSubscriptions } from "./groups";
export { subscriptionEntitled } from "./access";
