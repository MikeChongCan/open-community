import { describe, expect, test } from "bun:test";
import Stripe from "stripe";
import { completeSubscriptionItems } from "@terminus/paywall-stripe/stripe";
import { createStripeClient, type CheckoutSessionInput } from "./stripe";

// Opt-in: `STRIPE_MOCK_URL=http://localhost:12111 bun test src/stripe-mock.test.ts` against Stripe's official
// stripe-mock, which rejects (400) any request whose params do not match Stripe's OpenAPI spec. It keeps no state,
// so this proves request validity only, not the module's behaviour.
const url = process.env.STRIPE_MOCK_URL;
const run = url ? describe : describe.skip;

run("commerce-stripe requests against stripe-mock", () => {
  const client = createStripeClient("sk_test_dummy", url);
  const base: CheckoutSessionInput = {
    priceId: "price_123",
    successUrl: "http://web.test/learn/x/success?session_id={CHECKOUT_SESSION_ID}",
    cancelUrl: "http://web.test/learn/x",
    allowPromotionCodes: false,
    automaticTax: false,
    collectBillingAddress: false,
    metadata: { communityId: "c1", courseId: "k1", orderId: "o1" },
    idempotencyKey: "idem-1",
  };

  test("account, products, customers, prices", async () => {
    expect((await client.retrieveAccount()).id).toStartWith("acct_");
    expect((await client.createProduct({ name: "Course", description: "d", metadata: { a: "b" }, idempotencyKey: "p1" })).id).toStartWith("prod_");
    await client.createProduct({ name: "Course", metadata: {} });
    await client.updateProduct("prod_123", { name: "Renamed", active: false });
    expect((await client.createCustomer({ email: "a@example.com", name: "A", metadata: { actorId: "x" }, idempotencyKey: "c1" })).id).toStartWith("cus_");
    expect((await client.createPrice({ productId: "prod_123", unitAmount: 4900, currency: "usd", metadata: { a: "b" }, idempotencyKey: "pr1" })).id).toStartWith("price_");
    await client.createPrice({ productId: "prod_123", unitAmount: 900, currency: "usd", metadata: {}, recurring: { interval: "month" } });
    await client.createPrice({ productId: "prod_123", unitAmount: 9000, currency: "usd", metadata: {}, recurring: { interval: "year" } });
    await client.archivePrice("price_123");
    await client.activatePrice!("price_123");
    expect((await client.retrievePrice("price_123")).id).toStartWith("price_");
  });

  test("checkout sessions: course and group, one-time and subscription, guest and member", async () => {
    const variants: Partial<CheckoutSessionInput>[] = [
      { customerEmail: "guest@example.com" },
      { customerEmail: "guest@example.com", clientReferenceId: "actor-1", allowPromotionCodes: true },
      { customerId: "cus_123", clientReferenceId: "actor-1" },
      { customerEmail: "g@example.com", automaticTax: true, collectBillingAddress: true },
      { mode: "subscription", customerEmail: "g@example.com" },
      { mode: "subscription", customerId: "cus_123", clientReferenceId: "actor-1", allowPromotionCodes: true, automaticTax: true, collectBillingAddress: true },
      { locale: "en" },
      { locale: "zh-CN" },
      { locale: "zh-TW" },
      { locale: "es" },
      { locale: "fr" },
      { locale: "de" },
      { locale: null },
    ];
    for (const variant of variants) {
      const session = await client.createCheckoutSession({ ...base, ...variant });
      expect(session.id).toStartWith("cs_");
    }
  });

  test("reads: sessions, charges, subscriptions, portal", async () => {
    expect((await client.retrieveCheckoutSession("cs_test_123")).id).toStartWith("cs_");
    const sessions = [];
    for await (const s of client.listCheckoutSessions({ createdGte: 1_700_000_000 })) sessions.push(s);
    for await (const s of client.listCheckoutSessions({ paymentIntent: "pi_123" })) sessions.push(s);
    for await (const s of client.listCheckoutSessions({})) sessions.push(s);
    await client.retrievePaymentCharge("pi_123");
    expect((await client.retrieveSubscription("sub_123"))?.id).toStartWith("sub_");
    const subscriptions = [];
    for await (const s of client.listSubscriptions()) subscriptions.push(s);
    expect((await client.createBillingPortalSession({ customerId: "cus_123", returnUrl: "http://web.test/me" })).url).toStartWith("http");
  });

  test("cancel a subscription now, without proration or a final invoice", async () => {
    expect((await client.cancelSubscription("sub_123"))?.id).toStartWith("sub_");
  });

  test("a subscription with more items than one page lists them", async () => {
    const stripe = new Stripe("sk_test_dummy", { host: "localhost", port: Number(new URL(url!).port), protocol: "http", telemetry: false });
    const subscription = await stripe.subscriptions.retrieve("sub_123");
    const items = await completeSubscriptionItems(stripe, { ...subscription, items: { ...subscription.items, has_more: true } });
    expect(Array.isArray(items)).toBe(true);
  });
});
