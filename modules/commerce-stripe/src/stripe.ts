import Stripe from "stripe";
import { completeSubscriptionItems, normalizeSubscription } from "@terminus/paywall-stripe/stripe";

/** A Checkout Session as this module reads it, from a webhook payload or the API. */
export type CheckoutSessionSnapshot = {
  id: string;
  /** `paid` is the only state that grants the course. */
  paymentStatus: "paid" | "unpaid" | "no_payment_required" | (string & {});
  status: "open" | "complete" | "expired" | (string & {}) | null;
  /** `payment` (one-time) or `subscription`; absent (payment) in older snapshots. */
  mode?: "payment" | "subscription" | (string & {});
  paymentIntentId: string | null;
  /** The subscription a `subscription` session created. */
  subscriptionId?: string | null;
  customerId?: string | null;
  clientReferenceId: string | null;
  email: string | null;
  name: string | null;
  amountTotal: number | null;
  /** Discounts (promotion codes) taken off the total; with `amountTotal`, what the session was priced at. */
  amountDiscount?: number | null;
  currency: string | null;
  metadata: Record<string, string>;
  /** The hosted Checkout page; null once the session is complete or expired. */
  url?: string | null;
  livemode: boolean;
  created: number;
};

export type ChargeSnapshot = { amount: number; amountRefunded: number; refunded: boolean; disputed: boolean; receiptUrl: string | null };

export type PriceSnapshot = {
  id: string;
  productId: string;
  unitAmount: number | null;
  currency: string;
  active: boolean;
  type: "one_time" | "recurring" | (string & {});
  /** Recurring prices: `month`, `year` (or `week`/`day`, which plans do not take) and the interval count. */
  recurringInterval?: string | null;
  recurringIntervalCount?: number | null;
};

/** A subscription as Stripe reports it now (always re-read from the API, so event order never matters). */
export type SubscriptionFacts = {
  id: string;
  customerId: string;
  email: string | null;
  status: string;
  priceIds: string[];
  /** Seconds. */
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
  /** Seconds. */
  canceledAt: number | null;
  livemode: boolean;
  metadata: Record<string, string>;
};

export type CheckoutSessionInput = {
  /** `payment` (default) or `subscription` (a recurring Price). */
  mode?: "payment" | "subscription";
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  clientReferenceId?: string;
  customerEmail?: string;
  /** An existing Stripe Customer of the member (their subscriptions then share one Customer Portal). */
  customerId?: string;
  allowPromotionCodes: boolean;
  automaticTax: boolean;
  collectBillingAddress: boolean;
  metadata: Record<string, string>;
  /** The buyer's language (an app locale); Stripe's page follows it. */
  locale?: string | null;
  /** Stripe idempotency key: one order id, one session. */
  idempotencyKey: string;
};

/**
 * The Stripe calls this module makes, and nothing else: read the account, write Products and Prices, create Checkout
 * Sessions and Customer Portal sessions, read sessions, charges and subscriptions back, and cancel the subscriptions of
 * a member who deletes their account. Refunds and every other cancellation happen in the Stripe Dashboard or the
 * Customer Portal; webhooks report them. Tests inject a mock; production builds one from the restricted key (see
 * `createStripeClient`).
 */
export interface CommerceStripeClient {
  retrieveAccount(): Promise<{ id: string; name: string | null }>;
  createProduct(input: { name: string; description?: string | null; metadata: Record<string, string>; idempotencyKey?: string }): Promise<{ id: string }>;
  updateProduct(id: string, input: { name?: string; active?: boolean }): Promise<void>;
  /** A Stripe Customer for a member, so every later checkout of theirs lands on the same Customer Portal. */
  createCustomer(input: { email?: string | null; name?: string | null; metadata: Record<string, string>; idempotencyKey?: string }): Promise<{ id: string }>;
  createPrice(input: { productId: string; unitAmount: number; currency: string; metadata: Record<string, string>; recurring?: { interval: "month" | "year" }; idempotencyKey?: string }): Promise<{ id: string }>;
  archivePrice(id: string): Promise<void>;
  /** Re-lists an archived Price (a plan set back to an amount it had before). */
  activatePrice?(id: string): Promise<void>;
  retrievePrice(id: string): Promise<PriceSnapshot>;
  /** The latest charge of a payment: refunded amount and dispute (reconcile reads it before granting). */
  retrievePaymentCharge(paymentIntentId: string): Promise<ChargeSnapshot | null>;
  createCheckoutSession(input: CheckoutSessionInput): Promise<{ id: string; url: string | null }>;
  retrieveCheckoutSession(id: string): Promise<CheckoutSessionSnapshot>;
  /** Sessions created at or after `createdGte` (seconds), newest first; `paymentIntent` narrows to the one that made it. */
  listCheckoutSessions(input: { createdGte?: number; paymentIntent?: string }): AsyncIterable<CheckoutSessionSnapshot>;
  /** Null when Stripe says it does not exist (deleted, or made with the other mode's key). */
  retrieveSubscription(id: string): Promise<SubscriptionFacts | null>;
  /** Every subscription on the account (all statuses), for importing existing subscribers. */
  listSubscriptions(): AsyncIterable<SubscriptionFacts>;
  /** A Customer Portal session (cancel, change the card, see invoices); its URL is short-lived. */
  createBillingPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** Ends a subscription now, with no prorated credit or final invoice; null when Stripe says it does not exist. */
  cancelSubscription(id: string): Promise<SubscriptionFacts | null>;
}

const STRIPE_LOCALES: Record<string, Stripe.Checkout.SessionCreateParams.Locale> = { en: "en", "zh-CN": "zh", "zh-TW": "zh-TW", es: "es", fr: "fr" };
const stripeLocale = (locale: string | null | undefined) => (locale && STRIPE_LOCALES[locale]) || "auto";

const idOf = (value: string | { id: string } | null | undefined) => (typeof value === "string" ? value : (value?.id ?? null));

/** Maps a Stripe Checkout Session (webhook payload or API object) to the fields this module uses. */
export function normalizeCheckoutSession(session: Stripe.Checkout.Session): CheckoutSessionSnapshot {
  return {
    id: session.id,
    paymentStatus: session.payment_status,
    status: session.status ?? null,
    mode: session.mode,
    paymentIntentId: idOf(session.payment_intent as string | { id: string } | null),
    subscriptionId: idOf(session.subscription as string | { id: string } | null),
    customerId: idOf(session.customer as string | { id: string } | null),
    clientReferenceId: session.client_reference_id ?? null,
    email: session.customer_details?.email ?? session.customer_email ?? null,
    name: session.customer_details?.name ?? null,
    amountTotal: session.amount_total ?? null,
    amountDiscount: session.total_details?.amount_discount ?? null,
    currency: session.currency ?? null,
    metadata: (session.metadata ?? {}) as Record<string, string>,
    url: session.url,
    livemode: !!session.livemode,
    created: session.created,
  };
}

/**
 * A subscription's facts, from its complete item list. The price ids, period end and customer come from paywall-stripe's
 * `normalizeSubscription` (shared with the read-only takeover); the rest is read here.
 */
export function subscriptionFacts(subscription: Stripe.Subscription, items: readonly Stripe.SubscriptionItem[] = subscription.items.data): SubscriptionFacts {
  const base = normalizeSubscription(subscription, items);
  return {
    id: base.subscriptionId,
    customerId: base.customerId,
    email: base.email?.trim().toLowerCase() || null,
    status: subscription.status,
    priceIds: base.priceIds,
    currentPeriodEnd: base.currentPeriodEnd,
    cancelAtPeriodEnd: !!subscription.cancel_at_period_end,
    canceledAt: subscription.canceled_at ?? null,
    livemode: !!subscription.livemode,
    metadata: (subscription.metadata ?? {}) as Record<string, string>,
  };
}

function apiBaseOptions(apiBase: string | undefined) {
  if (!apiBase) return {};
  const url = new URL(apiBase);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Stripe API base must use http or https");
  if (url.username || url.password || url.search || url.hash) throw new Error("Stripe API base cannot include credentials, a query, or a fragment");
  const protocol = url.protocol.slice(0, -1) as "http" | "https";
  return { host: url.hostname, port: url.port ? Number(url.port) : protocol === "https" ? 443 : 80, protocol };
}

/**
 * The production client. `apiBase` points it at stripe-mock (`http://localhost:12111`) for local runs. The key
 * needs: Checkout Sessions write, Products and Prices write, Customer portal write, Subscriptions write (cancelling
 * a deleted account's subscriptions), Customers write (checkout creates them), Charges and Refunds read (Account read for the status page).
 */
export function createStripeClient(key: string, apiBase?: string): CommerceStripeClient {
  const stripe = new Stripe(key, { ...apiBaseOptions(apiBase), telemetry: false, maxNetworkRetries: 2, timeout: 20_000 });
  const withItems = async (subscription: Stripe.Subscription) => subscriptionFacts(subscription, await completeSubscriptionItems(stripe, subscription));
  return {
    async retrieveAccount() {
      const account = await stripe.accounts.retrieveCurrent();
      return { id: account.id, name: account.settings?.dashboard?.display_name ?? account.business_profile?.name ?? null };
    },
    async createProduct(input) {
      const product = await stripe.products.create(
        { name: input.name, description: input.description || undefined, metadata: input.metadata },
        input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined,
      );
      return { id: product.id };
    },
    async updateProduct(id, input) {
      await stripe.products.update(id, { name: input.name, active: input.active });
    },
    async createCustomer(input) {
      const customer = await stripe.customers.create(
        { ...(input.email ? { email: input.email } : {}), name: input.name || undefined, metadata: input.metadata },
        input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined,
      );
      return { id: customer.id };
    },
    async createPrice(input) {
      const price = await stripe.prices.create(
        { product: input.productId, unit_amount: input.unitAmount, currency: input.currency, metadata: input.metadata, ...(input.recurring ? { recurring: { interval: input.recurring.interval } } : {}) },
        input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined,
      );
      return { id: price.id };
    },
    async archivePrice(id) {
      await stripe.prices.update(id, { active: false });
    },
    async activatePrice(id) {
      await stripe.prices.update(id, { active: true });
    },
    async retrievePrice(id) {
      const price = await stripe.prices.retrieve(id);
      return {
        id: price.id,
        productId: idOf(price.product as string | { id: string })!,
        unitAmount: price.unit_amount,
        currency: price.currency,
        active: price.active,
        type: price.type,
        recurringInterval: price.recurring?.interval ?? null,
        recurringIntervalCount: price.recurring?.interval_count ?? null,
      };
    },
    async retrievePaymentCharge(paymentIntentId) {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] });
      const charge = intent.latest_charge;
      if (!charge || typeof charge === "string") return null;
      return { amount: charge.amount, amountRefunded: charge.amount_refunded, refunded: charge.refunded, disputed: charge.disputed, receiptUrl: charge.receipt_url ?? null };
    },
    async createCheckoutSession(input) {
      const subscription = input.mode === "subscription";
      const session = await stripe.checkout.sessions.create(
        {
          mode: subscription ? "subscription" : "payment",
          line_items: [{ price: input.priceId, quantity: 1 }],
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          client_reference_id: input.clientReferenceId,
          ...(input.customerId ? { customer: input.customerId } : input.customerEmail ? { customer_email: input.customerEmail } : {}),
          allow_promotion_codes: input.allowPromotionCodes || undefined,
          automatic_tax: input.automaticTax ? { enabled: true } : undefined,
          billing_address_collection: input.collectBillingAddress ? "required" : "auto",
          metadata: input.metadata,
          locale: stripeLocale(input.locale),
          ...(subscription ? { subscription_data: { metadata: input.metadata } } : { payment_intent_data: { metadata: input.metadata } }),
        },
        { idempotencyKey: input.idempotencyKey },
      );
      return { id: session.id, url: session.url };
    },
    async retrieveCheckoutSession(id) {
      return normalizeCheckoutSession(await stripe.checkout.sessions.retrieve(id));
    },
    listCheckoutSessions(input) {
      return (async function* () {
        for await (const session of stripe.checkout.sessions.list({
          limit: 100,
          ...(input.createdGte ? { created: { gte: input.createdGte } } : {}),
          ...(input.paymentIntent ? { payment_intent: input.paymentIntent } : {}),
        })) {
          yield normalizeCheckoutSession(session);
        }
      })();
    },
    async retrieveSubscription(id) {
      try {
        return withItems(await stripe.subscriptions.retrieve(id, { expand: ["customer"] }));
      } catch (error) {
        if ((error as { code?: string }).code === "resource_missing") return null;
        throw error;
      }
    },
    listSubscriptions() {
      return (async function* () {
        for await (const subscription of stripe.subscriptions.list({ status: "all", limit: 100, expand: ["data.customer"] })) {
          yield await withItems(subscription);
        }
      })();
    },
    async createBillingPortalSession(input) {
      const session = await stripe.billingPortal.sessions.create({ customer: input.customerId, return_url: input.returnUrl });
      return { url: session.url };
    },
    async cancelSubscription(id) {
      try {
        return withItems(await stripe.subscriptions.cancel(id, { prorate: false, invoice_now: false, expand: ["customer"], cancellation_details: { comment: "The member deleted their account" } }));
      } catch (error) {
        if ((error as { code?: string }).code === "resource_missing") return null;
        throw error;
      }
    },
  };
}
