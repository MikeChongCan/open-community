import Stripe from "stripe";
import type { SubscriptionSnapshot } from "./entitlement";

export interface StripeReadonlyClient {
  listSubscriptions(): AsyncIterable<SubscriptionSnapshot>;
  retrieveSubscription(id: string): Promise<SubscriptionSnapshot>;
  retrieveCustomerEmail(id: string): Promise<string | null>;
}

type PeriodEnd = { current_period_end?: number | null };

function customerIdOf(customer: Stripe.Subscription["customer"]): string {
  const id = typeof customer === "string" ? customer : customer?.id;
  if (!id) throw new Error("Stripe subscription response did not include a customer id");
  return id;
}

function emailOfCustomer(customer: Stripe.Subscription["customer"]): string | null {
  if (typeof customer !== "object" || customer === null || !("email" in customer)) return null;
  return typeof customer.email === "string" ? customer.email : null;
}

/** Maps a subscription and its complete item set into stable webhook/service state. */
export function normalizeSubscription(
  subscription: Stripe.Subscription,
  items: readonly Stripe.SubscriptionItem[] = subscription.items.data,
): SubscriptionSnapshot {
  const priceIds = new Set<string>();
  let currentPeriodEnd: number | null = null;

  const includePeriodEnd = (value: number | null | undefined) => {
    if (typeof value === "number" && Number.isFinite(value)) {
      currentPeriodEnd = currentPeriodEnd === null ? value : Math.max(currentPeriodEnd, value);
    }
  };

  for (const item of items) {
    const price = item.price;
    const priceId = typeof price === "string" ? price : price?.id;
    if (priceId) priceIds.add(priceId);
    includePeriodEnd((item as Stripe.SubscriptionItem & PeriodEnd).current_period_end);
  }

  includePeriodEnd((subscription as Stripe.Subscription & PeriodEnd).current_period_end);

  return {
    subscriptionId: subscription.id,
    customerId: customerIdOf(subscription.customer),
    email: emailOfCustomer(subscription.customer),
    status: subscription.status,
    priceIds: [...priceIds].sort(),
    currentPeriodEnd,
    lastEventCreated: 0,
    canceled: subscription.status === "canceled",
  };
}

export async function completeSubscriptionItems(
  stripe: Stripe,
  subscription: Stripe.Subscription,
): Promise<Stripe.SubscriptionItem[]> {
  if (!subscription.items.has_more) return subscription.items.data;

  const items: Stripe.SubscriptionItem[] = [];
  for await (const item of stripe.subscriptionItems.list({ subscription: subscription.id, limit: 100 })) {
    items.push(item);
  }
  return items;
}

function apiBaseOptions(apiBase: string | undefined) {
  if (!apiBase) return {};

  const url = new URL(apiBase);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Stripe API base must use http or https");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Stripe API base cannot include credentials, a query, or a fragment");
  }
  if (url.pathname !== "/" && url.pathname !== "/v1") {
    throw new Error("Stripe API base path must be / or /v1");
  }

  const protocol = url.protocol.slice(0, -1) as "http" | "https";
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : protocol === "https" ? 443 : 80,
    protocol,
  };
}

export function createStripeClient(key: string, apiBase?: string): StripeReadonlyClient {
  const stripe = new Stripe(key, {
    ...apiBaseOptions(apiBase),
    telemetry: false,
  });

  return {
    listSubscriptions() {
      return (async function* () {
        for await (const subscription of stripe.subscriptions.list({
          status: "all",
          expand: ["data.customer"],
        })) {
          const items = await completeSubscriptionItems(stripe, subscription);
          yield normalizeSubscription(subscription, items);
        }
      })();
    },

    async retrieveSubscription(id) {
      const subscription = await stripe.subscriptions.retrieve(id, { expand: ["customer"] });
      const items = await completeSubscriptionItems(stripe, subscription);
      return normalizeSubscription(subscription, items);
    },

    async retrieveCustomerEmail(id) {
      const customer = await stripe.customers.retrieve(id);
      if ("deleted" in customer && customer.deleted) return null;
      return "email" in customer && typeof customer.email === "string" ? customer.email : null;
    },
  };
}
