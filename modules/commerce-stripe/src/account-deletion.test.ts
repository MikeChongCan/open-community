import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createDb, schema } from "@terminus/db";
import { createCommerceStripeModule } from "./index";
import { commerceStripeOrders, commerceStripeSubscriptions } from "./schema";
import type { CommerceStripeClient } from "./stripe";

// A deleted account keeps its orders (bookkeeping), without the buyer's email (#57).
const db = createDb(process.env.DATABASE_URL ?? "postgres://terminus:terminus@localhost:5432/terminus");
let communityId = "";

afterAll(async () => {
  await db.delete(commerceStripeOrders).where(eq(commerceStripeOrders.communityId, communityId));
  await db.delete(commerceStripeSubscriptions).where(eq(commerceStripeSubscriptions.communityId, communityId));
  await db.delete(schema.communities).where(eq(schema.communities.id, communityId));
  await db.$client.end();
});

test("actor.deleted removes the buyer's email from their orders, and from guest orders and unmatched subscriptions under that email, and keeps the rows", async () => {
  const [community] = await db.insert(schema.communities).values({ slug: `cs-del-${Date.now()}`, name: "Deletion" }).returning();
  communityId = community!.id;
  const [actor] = await db.insert(schema.actors).values({ communityId, kind: "human", handle: "buyer", displayName: "Deleted member" }).returning();
  const order = { communityId, courseName: "Course", actorId: actor!.id, checkoutSessionId: `cs_${Date.now()}`, amount: 1000, currency: "usd", status: "paid" as const };
  await db.insert(commerceStripeOrders).values([
    { ...order, email: "buyer@example.com" },
    { ...order, checkoutSessionId: `${order.checkoutSessionId}_2`, actorId: null, email: "other@example.com" },
    // Their own guest checkouts, never tied to the account: an abandoned one and one held for review.
    { ...order, checkoutSessionId: `${order.checkoutSessionId}_3`, actorId: null, email: "buyer@example.com", status: "expired" as const },
    { ...order, checkoutSessionId: `${order.checkoutSessionId}_4`, actorId: null, email: " Buyer@Example.com", status: "needs_review" as const },
  ]);
  // An imported subscription no member matched yet.
  await db.insert(commerceStripeSubscriptions).values([
    { communityId, subscriptionId: `sub_${Date.now()}`, customerId: "cus_x", email: "buyer@example.com", status: "active" },
    { communityId, subscriptionId: `sub_${Date.now()}_2`, customerId: "cus_y", email: "other@example.com", status: "active" },
  ]);
  const module = createCommerceStripeModule({} as CommerceStripeClient);
  for (const handler of module.events!["actor.deleted"]!) {
    await handler({ id: "1", type: "actor.deleted", communityId, actorId: actor!.id, subjectType: "actor", subjectId: actor!.id, payload: { email: "buyer@example.com" }, createdAt: new Date() }, { db });
  }
  const rows = await db.select().from(commerceStripeOrders).where(eq(commerceStripeOrders.communityId, communityId));
  expect(rows.map((r) => [r.actorId, r.email, r.amount]).sort()).toEqual([[actor!.id, null, 1000], [null, "other@example.com", 1000], [null, null, 1000], [null, null, 1000]].sort());
  const subs = await db.select().from(commerceStripeSubscriptions).where(eq(commerceStripeSubscriptions.communityId, communityId));
  expect(subs.map((r) => r.email).sort()).toEqual(["other@example.com", null].sort());
});
