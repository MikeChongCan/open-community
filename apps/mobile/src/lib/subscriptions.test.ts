import { describe, expect, test } from "bun:test";
import { knownSubscriptionStatus, subscriptionDateLine } from "./subscriptions";

describe("subscriptions", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const later = new Date("2027-01-01T00:00:00Z");
  const earlier = new Date("2026-11-01T00:00:00Z");
  const sub = (over: Partial<Parameters<typeof subscriptionDateLine>[0]>) => ({ status: "active", currentPeriodEnd: later, cancelAtPeriodEnd: false, graceEndsAt: null, ...over });

  test("names Stripe's statuses and leaves others alone", () => {
    expect(knownSubscriptionStatus("past_due")).toBe("past_due");
    expect(knownSubscriptionStatus("incomplete_expired")).toBe("incomplete_expired");
    expect(knownSubscriptionStatus("something_new")).toBeNull();
  });

  test("active and trialing renew", () => {
    expect(subscriptionDateLine(sub({}), now)).toEqual({ kind: "renews", date: later });
    expect(subscriptionDateLine(sub({ status: "trialing" }), now)).toEqual({ kind: "renews", date: later });
  });

  test("cancelling at period end ends; past the end, ended", () => {
    expect(subscriptionDateLine(sub({ cancelAtPeriodEnd: true }), now)).toEqual({ kind: "ends", date: later });
    expect(subscriptionDateLine(sub({ status: "canceled", currentPeriodEnd: earlier }), now)).toEqual({ kind: "ended", date: earlier });
  });

  test("past due shows the grace end, before anything else", () => {
    const grace = new Date("2026-12-08T00:00:00Z");
    expect(subscriptionDateLine(sub({ status: "past_due", graceEndsAt: grace, cancelAtPeriodEnd: true }), now)).toEqual({ kind: "grace", date: grace });
  });

  test("no date line without a date, or for statuses that neither renew nor end", () => {
    expect(subscriptionDateLine(sub({ currentPeriodEnd: null }), now)).toBeNull();
    expect(subscriptionDateLine(sub({ status: "unpaid" }), now)).toBeNull();
    expect(subscriptionDateLine(sub({ status: "past_due" }), now)).toBeNull();
  });
});
