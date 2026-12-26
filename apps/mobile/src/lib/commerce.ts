import { useQuery } from "@tanstack/react-query";
import { client } from "@/lib/api";

/**
 * Groups and subscriptions sold by the optional `commerce-stripe` module. The app is open core and cannot import the
 * module, so the shapes it reads are mirrored here from modules/commerce-stripe/src/contract.ts (MemberGroup,
 * MySubscription) and the procedures are called through the same oRPC link. Without the module they answer 404, and
 * the app behaves as if nothing were sold.
 *
 * App Store rule 3.1.1: the app never buys, shows a buy button or links to buying. It may join free groups (not a
 * purchase) and read the member's subscriptions.
 */

export type GroupMode = "free" | "subscription" | "one_time";
export type PlanInterval = "month" | "year" | "one_time";

export type Plan = { id: string; interval: PlanInterval; amount: number; currency: string; priceDisplay: string };

export type GroupAccess = {
  member: boolean;
  source: "self" | "purchase" | "given" | null;
  subscription: { status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; graceEndsAt: Date | null } | null;
};

export type MemberGroup = {
  accessGroupId: string;
  slug: string;
  name: string;
  description: string | null;
  subtitle: string | null;
  highlights: string[];
  mode: GroupMode;
  plans: Plan[];
  /** Stripe is set up for this community (paid modes can be bought, on the web). */
  purchasable: boolean;
  spaces: { id: string; name: string; emoji: string | null; type: string }[];
  community: { slug: string; name: string };
  publicSalesPage: boolean;
  access: GroupAccess;
};

export type SubscriptionTarget = { type: "group" | "course"; id: string; name: string; slug: string | null };

export type MySubscription = {
  subscriptionId: string;
  status: string;
  entitled: boolean;
  targets: SubscriptionTarget[];
  interval: PlanInterval | null;
  priceDisplay: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  graceEndsAt: Date | null;
};

type CommerceClient = {
  spaceOffers: (input: { spaceId: string }) => Promise<{ items: MemberGroup[] }>;
  joinGroup: (input: { accessGroupId: string }) => Promise<MemberGroup>;
  mySubscriptions: () => Promise<{ items: MySubscription[]; canManageBilling: boolean }>;
};

/** The module's procedures over the app's oRPC link (same session cookie, same translated error messages). */
export const commerce = (client as unknown as { "commerce-stripe": CommerceClient })["commerce-stripe"];

export const commerceKeys = {
  all: ["commerce-stripe"] as const,
  spaceOffers: (spaceId: string) => ["commerce-stripe", "spaceOffers", spaceId] as const,
  mySubscriptions: ["commerce-stripe", "mySubscriptions"] as const,
};

/** The module is not installed in this deployment: its procedures are not routed (404). */
export const isModuleMissing = (error: unknown) => (error as { status?: number } | null)?.status === 404 || (error as { code?: string } | null)?.code === "NOT_FOUND";

/** Listed groups that open a locked space. Empty when the module is missing or the call fails (the lock screen then stays as it was). */
export function useSpaceOffers(spaceId: string, enabled: boolean) {
  const offers = useQuery({ queryKey: commerceKeys.spaceOffers(spaceId), queryFn: () => commerce.spaceOffers({ spaceId }), enabled, retry: false, staleTime: 60_000 });
  return offers.data?.items ?? [];
}

/** The member's subscriptions; undefined while loading, empty when the module is missing or the call fails. */
export function useMySubscriptions() {
  const subs = useQuery({ queryKey: commerceKeys.mySubscriptions, queryFn: () => commerce.mySubscriptions(), retry: false, staleTime: 60_000 });
  if (subs.isPending && subs.fetchStatus !== "idle") return { items: undefined, query: subs };
  return { items: subs.data?.items ?? [], query: subs };
}
