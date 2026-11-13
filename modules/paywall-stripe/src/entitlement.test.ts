import { describe, expect, test } from "bun:test";
import { acceptSnapshot, computeEntitlements, type SubscriptionSnapshot } from "./entitlement";

function snapshot(
  overrides: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot {
  return {
    subscriptionId: "sub_default",
    customerId: "cus_default",
    email: null,
    status: "active",
    priceIds: ["price_default"],
    currentPeriodEnd: 2_000,
    lastEventCreated: 1,
    canceled: false,
    ...overrides,
  };
}

describe("acceptSnapshot", () => {
  test("keeps the newest price after out-of-order webhook delivery", () => {
    const latest = snapshot({ priceIds: ["price_new"], lastEventCreated: 20 });
    const stale = snapshot({ priceIds: ["price_old"], lastEventCreated: 19 });

    expect(acceptSnapshot(latest, stale)).toBe(latest);
    expect(acceptSnapshot(stale, latest)).toBe(latest);
  });

  test("accepts equal-time updates only when authoritative or canceled", () => {
    const previous = snapshot({ lastEventCreated: 20 });
    const equalUpdate = snapshot({ priceIds: ["price_other"], lastEventCreated: 20 });
    const cancellation = snapshot({ status: "canceled", canceled: true, lastEventCreated: 20 });

    expect(acceptSnapshot(previous, equalUpdate)).toBe(previous);
    expect(acceptSnapshot(previous, equalUpdate, { authoritative: true })).toBe(equalUpdate);
    expect(acceptSnapshot(previous, cancellation)).toBe(cancellation);
  });

  test("authoritative snapshots still ignore older timestamps and cannot revive cancellations", () => {
    const previous = snapshot({ lastEventCreated: 20 });
    const older = snapshot({ lastEventCreated: 19 });
    const canceled = snapshot({ status: "canceled", canceled: true, lastEventCreated: 20 });

    expect(acceptSnapshot(previous, older, { authoritative: true })).toBe(previous);
    expect(acceptSnapshot(canceled, previous, { authoritative: true })).toBe(canceled);
    expect(acceptSnapshot(canceled, snapshot({ lastEventCreated: 21 }), { authoritative: true })).toBe(canceled);
  });

  test("never revives a canceled subscription, even with a newer active snapshot", () => {
    const canceled = snapshot({ status: "canceled", canceled: true, lastEventCreated: 20 });
    const laterActive = snapshot({ status: "active", canceled: false, lastEventCreated: 21 });

    expect(acceptSnapshot(canceled, laterActive)).toBe(canceled);
  });
});

describe("computeEntitlements", () => {
  const mappings = [
    { priceId: "price_basic", accessGroupId: "group_basic" },
    { priceId: "price_pro", accessGroupId: "group_pro" },
    { priceId: "price_team", accessGroupId: "group_team" },
  ];

  test("unions active, trialing, and past_due subscriptions", () => {
    const result = computeEntitlements(
      [
        snapshot({ status: "active", priceIds: ["price_basic"] }),
        snapshot({ subscriptionId: "sub_trial", status: "trialing", priceIds: ["price_pro"] }),
        snapshot({ subscriptionId: "sub_late", status: "past_due", priceIds: ["price_team"] }),
      ],
      mappings,
      [],
    );

    expect(result).toEqual({
      add: ["group_basic", "group_pro", "group_team"],
      remove: [],
      desired: ["group_basic", "group_pro", "group_team"],
    });
  });

  test("does not grant unpaid, canceled, incomplete_expired, or unknown prices", () => {
    const result = computeEntitlements(
      [
        snapshot({ status: "unpaid", priceIds: ["price_basic"] }),
        snapshot({ subscriptionId: "sub_canceled", status: "canceled", canceled: true, priceIds: ["price_pro"] }),
        snapshot({ subscriptionId: "sub_expired", status: "incomplete_expired", priceIds: ["price_team"] }),
        snapshot({ subscriptionId: "sub_unknown", status: "active", priceIds: ["price_unmapped"] }),
      ],
      mappings,
      [{ accessGroupId: "stale_paywall", source: "paywall" }],
    );

    expect(result).toEqual({ add: [], remove: ["stale_paywall"], desired: [] });
  });

  test("keeps a mapped group when any eligible subscription still grants it", () => {
    const result = computeEntitlements(
      [
        snapshot({ status: "active", priceIds: ["price_basic"] }),
        snapshot({ subscriptionId: "sub_second", status: "active", priceIds: ["price_basic", "price_pro"] }),
        snapshot({ subscriptionId: "sub_ended", status: "canceled", canceled: true, priceIds: ["price_pro"] }),
      ],
      mappings,
      [{ accessGroupId: "group_pro", source: "paywall" }],
    );

    expect(result).toEqual({
      add: ["group_basic"],
      remove: [],
      desired: ["group_basic", "group_pro"],
    });
  });

  test("preserves manual, default, invite, and import memberships without duplicates", () => {
    const sources = ["manual", "default", "invite", "import"];
    const memberships = sources.map((source) => ({ accessGroupId: `group_${source}`, source }));
    memberships.push({ accessGroupId: "group_basic", source: "default" });
    memberships.push({ accessGroupId: "old_paywall", source: "paywall" });

    const result = computeEntitlements(
      [snapshot({ status: "active", priceIds: ["price_basic"] })],
      mappings,
      memberships,
    );

    expect(result).toEqual({
      add: [],
      remove: ["old_paywall"],
      desired: ["group_basic", "group_default", "group_import", "group_invite", "group_manual"],
    });
  });
});
