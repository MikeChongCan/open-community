import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { formatDate } from "@terminus/client";
import { Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { buyLabel, OptionNote, pickOption, PlanOptionPicker, planOptions } from "@/components/plan-options";
import { inlineLink } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { commerce, planPrice, useBuyGroup, useJoinGroup, type GroupSpace, type MemberGroup, type PublicGroup } from "@/lib/commerce";
import { cn } from "@/lib/utils";

/** "3 spaces" in the active language. */
export const spaceCount = (count: number) => plural(count, { one: "# space", other: "# spaces" });

/** A group's prices in one line: "Free", or each plan ("$9.00 / month · $90.00 / year"). */
export function groupPriceSummary(g: Pick<PublicGroup, "mode" | "plans">, free: string): string | null {
  if (g.mode === "free") return free;
  if (g.plans.length === 0) return null;
  return g.plans.map((p) => planPrice(p.priceDisplay, p.interval)).join(" · ");
}

/** A link into one of the group's spaces (course spaces open as courses). */
export function SpaceLink({ space, className, children }: { space: GroupSpace; className?: string; children: ReactNode }) {
  return space.type === "course" ? (
    <Link to="/courses/$courseId" params={{ courseId: space.id }} className={className}>
      {children}
    </Link>
  ) : (
    <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} className={className}>
      {children}
    </Link>
  );
}

/** Opens the Stripe Customer Portal (cancel, change card, invoices) and comes back to `returnPath`. */
export function useBillingPortal(returnPath: string) {
  return useMutation({
    mutationFn: async () => {
      const { url } = await commerce.billingPortal({ returnPath });
      window.location.assign(url);
    },
  });
}

/** "Renews on …", "Ends on …" or the past-due warning for the subscription that grants a group. */
export function SubscriptionLine({ subscription: s }: { subscription: NonNullable<MemberGroup["access"]["subscription"]> }) {
  const date = s.currentPeriodEnd ? formatDate(new Date(s.currentPeriodEnd)) : null;
  if (s.status === "past_due" || s.status === "unpaid") {
    return (
      <p className="text-sm text-destructive">
        <Trans>Your last payment failed. Update your card to keep access.</Trans>
      </p>
    );
  }
  if (!date) return null;
  return <p className="text-sm text-muted-foreground">{s.cancelAtPeriodEnd ? <Trans>Ends on {date}</Trans> : <Trans>Renews on {date}</Trans>}</p>;
}

/**
 * Lock screen of a space a listed group opens: the group, then free → "Join free" (the space opens at once), paid → the
 * plans to pick from and the button to Stripe Checkout, with a link to the group's page for what else it includes.
 */
export function GroupPaywallCard({ group: g }: { group: MemberGroup }) {
  const { t } = useLingui();
  const join = useJoinGroup();
  const buy = useBuyGroup();
  const options = planOptions(g.plans);
  const [key, setKey] = useState<string | null>(null);
  const option = pickOption(options, key);
  const redirecting = buy.isSuccess && !!buy.data.url;
  const busy = buy.isPending || redirecting;
  const name = g.name;
  const others = g.spaces.length - 1;
  const paid = g.mode !== "free";
  if (paid && (!g.purchasable || !option)) return null;
  return (
    <div className="space-y-3.5 rounded-xl border bg-card p-5" role="group" aria-label={name}>
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground">
          <Users className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1">
          <p className="text-body font-semibold break-words">{paid ? t`Included in ${name}` : t`Join ${name} for free`}</p>
          {g.subtitle && <p className="text-sm text-muted-foreground">{g.subtitle}</p>}
          {others > 0 && (
            <p className="text-meta text-muted-foreground">
              <Trans>This space and {others} more</Trans>
            </p>
          )}
        </div>
      </div>
      {paid && options.length > 1 && <PlanOptionPicker options={options} value={option?.key ?? null} onChange={setKey} />}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        {paid && option && (
          <div className="min-w-0">
            <p className="font-sans text-title-sm font-semibold">{planPrice(option.priceDisplay, option.interval)}</p>
            <OptionNote interval={option.interval} className="text-meta" />
          </div>
        )}
        {paid ? (
          <Button size="lg" className="flex-1 sm:min-w-40 sm:flex-none" pending={busy} onClick={() => option && buy.mutate({ accessGroupId: g.accessGroupId, planId: option.planId! })}>
            {buyLabel(option?.interval)}
          </Button>
        ) : (
          <Button size="lg" className="flex-1 sm:min-w-40 sm:flex-none" pending={join.isPending} onClick={() => join.mutate(g.accessGroupId)}>
            <Trans>Join free</Trans>
          </Button>
        )}
      </div>
      {(buy.error || join.error) && <p className="text-sm text-destructive">{(buy.error ?? join.error)!.message}</p>}
      <Link to="/groups/$slug" params={{ slug: g.slug }} className={cn("inline-flex min-h-6 items-center text-meta", inlineLink)}>
        <Trans>See everything included</Trans>
      </Link>
    </div>
  );
}
