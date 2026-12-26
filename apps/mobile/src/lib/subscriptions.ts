/**
 * Pure helpers for the member's subscriptions (the optional `commerce-stripe` module), kept free of React Native and
 * Lingui so they can be unit tested. The screens turn the keys into translated text.
 */

/** Stripe's subscription statuses the app names; anything else is shown as Stripe sent it. */
export const SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "canceled", "unpaid", "incomplete", "incomplete_expired", "paused"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const knownSubscriptionStatus = (status: string): SubscriptionStatus | null => ((SUBSCRIPTION_STATUSES as readonly string[]).includes(status) ? (status as SubscriptionStatus) : null);

type DatedSubscription = { status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; graceEndsAt: Date | null };

/**
 * Which date line a subscription shows, and its date:
 * - `grace`: payment past due, access lasts until `graceEndsAt`;
 * - `ends` / `ended`: cancelled (at period end, or already), access ends or ended at the period end;
 * - `renews`: active or trialing, renews at the period end;
 * - null: nothing to say (incomplete, unpaid, no date).
 */
export function subscriptionDateLine(sub: DatedSubscription, now = new Date()): { kind: "grace" | "ends" | "ended" | "renews"; date: Date } | null {
  if (sub.status === "past_due" && sub.graceEndsAt) return { kind: "grace", date: sub.graceEndsAt };
  const end = sub.currentPeriodEnd;
  if (!end) return null;
  if (sub.status === "canceled" || sub.status === "incomplete_expired") return { kind: end > now ? "ends" : "ended", date: end };
  if (sub.cancelAtPeriodEnd) return { kind: end > now ? "ends" : "ended", date: end };
  if (sub.status === "active" || sub.status === "trialing") return { kind: "renews", date: end };
  return null;
}
