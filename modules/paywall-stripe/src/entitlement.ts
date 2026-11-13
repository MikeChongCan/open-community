export type SubscriptionSnapshot = {
  subscriptionId: string;
  customerId: string;
  email: string | null;
  status: string;
  priceIds: string[];
  currentPeriodEnd: number | null;
  lastEventCreated: number;
  canceled: boolean;
};

/** Keeps timestamps monotonic, permits authoritative ties, and makes cancellation terminal. */
export function acceptSnapshot(
  previous: SubscriptionSnapshot | undefined,
  incoming: SubscriptionSnapshot,
  options: { authoritative?: boolean } = {},
): SubscriptionSnapshot {
  if (!previous) return incoming;
  if (previous.canceled) return previous;
  if (incoming.lastEventCreated < previous.lastEventCreated) return previous;
  if (incoming.lastEventCreated === previous.lastEventCreated && !incoming.canceled && !options.authoritative) return previous;
  return incoming;
}

const ENTITLED_STATUSES = new Set(["active", "trialing", "past_due"]);
const PAYWALL_SOURCE = "paywall";

export function computeEntitlements(
  subscriptions: readonly SubscriptionSnapshot[],
  mappings: readonly { priceId: string; accessGroupId: string }[],
  memberships: readonly { accessGroupId: string; source: string }[],
): { add: string[]; remove: string[]; desired: string[] } {
  const groupsByPrice = new Map<string, string[]>();
  for (const { priceId, accessGroupId } of mappings) {
    const groups = groupsByPrice.get(priceId) ?? [];
    groups.push(accessGroupId);
    groupsByPrice.set(priceId, groups);
  }

  const entitledGroups = new Set<string>();
  for (const subscription of subscriptions) {
    if (subscription.canceled || !ENTITLED_STATUSES.has(subscription.status)) continue;
    for (const priceId of subscription.priceIds) {
      for (const accessGroupId of groupsByPrice.get(priceId) ?? []) entitledGroups.add(accessGroupId);
    }
  }

  const existingGroups = new Set(memberships.map(({ accessGroupId }) => accessGroupId));
  const preservedGroups = new Set(
    memberships
      .filter(({ source }) => source !== PAYWALL_SOURCE)
      .map(({ accessGroupId }) => accessGroupId),
  );

  const add = [...entitledGroups].filter((id) => !existingGroups.has(id)).sort();
  const remove = [
    ...new Set(
      memberships
        .filter(
          ({ accessGroupId, source }) =>
            source === PAYWALL_SOURCE &&
            !entitledGroups.has(accessGroupId) &&
            !preservedGroups.has(accessGroupId),
        )
        .map(({ accessGroupId }) => accessGroupId),
    ),
  ].sort();
  const desired = [...new Set([...entitledGroups, ...preservedGroups])].sort();

  return { add, remove, desired };
}
