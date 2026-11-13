import { expect, test } from "bun:test";
import type { SubscriptionSnapshot } from "./entitlement";
import { createStripeClient } from "./stripe";

type RecordedRequest = { method: string; url: URL };

function customer(id: string, email: string) {
  return { id, object: "customer", email, deleted: false };
}

function item(id: string, priceId: string, currentPeriodEnd: number) {
  return {
    id,
    object: "subscription_item",
    price: { id: priceId, object: "price" },
    current_period_end: currentPeriodEnd,
  };
}

function subscription(
  id: string,
  customerId: string,
  status: string,
  items: ReturnType<typeof item>[],
  hasMore: boolean,
  currentPeriodEnd?: number,
) {
  return {
    id,
    object: "subscription",
    customer: customer(customerId, `${customerId}@example.test`),
    status,
    current_period_end: currentPeriodEnd,
    items: { object: "list", data: items, has_more: hasMore, url: `/v1/subscription_items` },
  };
}

function json(data: unknown, hasMore = false, url = "/v1/unknown") {
  return Response.json({ object: "list", data, has_more: hasMore, url });
}

test("lists and retrieves every page using GET, customer expansions, and no telemetry writes", async () => {
  const requests: RecordedRequest[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      requests.push({ method: request.method, url });

      if (request.method !== "GET") return Response.json({ error: { message: "read-only test server" } }, { status: 405 });

      if (url.pathname === "/v1/subscriptions" && !url.searchParams.has("starting_after")) {
        return json(
          [subscription("sub_list_1", "cus_list_1", "active", [item("si_1", "price_a", 200)], true, 100)],
          true,
          "/v1/subscriptions",
        );
      }
      if (url.pathname === "/v1/subscriptions" && url.searchParams.get("starting_after") === "sub_list_1") {
        return json(
          [subscription("sub_list_2", "cus_list_2", "trialing", [item("si_4", "price_d", 500)], false)],
          false,
          "/v1/subscriptions",
        );
      }
      if (url.pathname === "/v1/subscription_items" && url.searchParams.get("subscription") === "sub_list_1") {
        if (!url.searchParams.has("starting_after")) {
          return json(
            [item("si_1", "price_a", 200), item("si_2", "price_b", 300)],
            true,
            "/v1/subscription_items",
          );
        }
        if (url.searchParams.get("starting_after") === "si_2") {
          return json([item("si_3", "price_c", 400)], false, "/v1/subscription_items");
        }
      }
      if (url.pathname === "/v1/subscriptions/sub_retrieve") {
        return Response.json(subscription("sub_retrieve", "cus_retrieve", "past_due", [item("si_r", "price_r", 600)], false));
      }
      if (url.pathname === "/v1/customers/cus_lookup") {
        return Response.json(customer("cus_lookup", "lookup@example.test"));
      }

      return Response.json({ error: { message: `unexpected request: ${url.pathname}` } }, { status: 404 });
    },
  });

  try {
    const client = createStripeClient("rk_test_localonly", `http://localhost:${server.port}`);
    const listed: SubscriptionSnapshot[] = [];
    for await (const value of client.listSubscriptions()) listed.push(value);
    const retrieved = await client.retrieveSubscription("sub_retrieve");
    const email = await client.retrieveCustomerEmail("cus_lookup");

    expect(listed).toEqual([
      {
        subscriptionId: "sub_list_1",
        customerId: "cus_list_1",
        email: "cus_list_1@example.test",
        status: "active",
        priceIds: ["price_a", "price_b", "price_c"],
        currentPeriodEnd: 400,
        lastEventCreated: 0,
        canceled: false,
      },
      {
        subscriptionId: "sub_list_2",
        customerId: "cus_list_2",
        email: "cus_list_2@example.test",
        status: "trialing",
        priceIds: ["price_d"],
        currentPeriodEnd: 500,
        lastEventCreated: 0,
        canceled: false,
      },
    ]);
    expect(retrieved).toEqual({
      subscriptionId: "sub_retrieve",
      customerId: "cus_retrieve",
      email: "cus_retrieve@example.test",
      status: "past_due",
      priceIds: ["price_r"],
      currentPeriodEnd: 600,
      lastEventCreated: 0,
      canceled: false,
    });
    expect(email).toBe("lookup@example.test");

    expect(requests).toHaveLength(6);
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
    expect(requests.some(({ url }) => url.pathname === "/v1/subscriptions" && url.searchParams.get("status") === "all")).toBe(true);
    expect(
      requests.some(
        ({ url }) =>
          url.pathname === "/v1/subscriptions" &&
          [...url.searchParams.entries()].some(([key, value]) => key.startsWith("expand") && value === "data.customer"),
      ),
    ).toBe(true);
    expect(
      requests.some(
        ({ url }) =>
          url.pathname === "/v1/subscriptions/sub_retrieve" &&
          [...url.searchParams.entries()].some(([key, value]) => key.startsWith("expand") && value === "customer"),
      ),
    ).toBe(true);
    expect(requests.some(({ url }) => url.pathname === "/v1/subscription_items" && url.searchParams.get("starting_after") === "si_2")).toBe(true);
  } finally {
    server.stop(true);
  }
});
