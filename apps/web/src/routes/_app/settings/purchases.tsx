import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDate } from "@terminus/client";
import { AlertTriangle, ExternalLink, Receipt } from "lucide-react";
import { Fragment } from "react";
import { useBillingPortal } from "@/components/group-sales";
import { Button, buttonVariants } from "@/components/ui/button";
import { EmptyState, ErrorState, QueryState } from "@/components/ui/states";
import {
  commerce,
  commerceKeys,
  isModuleMissing,
  ORDER_STATUS_LABELS,
  ORDER_STATUS_TONES,
  formatPrice,
  planPrice,
  subscriptionStatusLabel,
  subscriptionStatusTone,
  type MyPurchase,
  type MySubscription,
  type SubscriptionTarget,
} from "@/lib/commerce";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/settings/purchases")({ component: MyPurchases });

const RETURN_PATH = "/settings/purchases";

/**
 * Subscriptions and purchases: the member's subscriptions first (what each gives, price, status, the renewal or end date,
 * a past-due warning) with "Manage billing" to the Stripe Customer Portal, then one-time orders of courses and groups
 * with date, amount, refunds, status and the Stripe receipt.
 */
function MyPurchases() {
  const { t } = useLingui();
  const list = useQuery({ queryKey: commerceKeys.purchases, queryFn: () => commerce.purchases(), retry: false });
  const subs = useQuery({ queryKey: commerceKeys.mySubscriptions, queryFn: () => commerce.mySubscriptions(), retry: false, enabled: list.isSuccess });
  const portal = useBillingPortal(RETURN_PATH);
  const portalBusy = portal.isPending || portal.isSuccess;
  const subscriptions = subs.data?.items ?? [];
  const canManageBilling = !!subs.data?.canManageBilling;
  const manageBilling = canManageBilling && (
    <Button variant="outline" size="sm" pending={portalBusy} onClick={() => portal.mutate()}>
      <Trans>Manage billing</Trans>
    </Button>
  );
  return (
    <div className="space-y-8">
      <h2 className="font-sans font-semibold text-h2">
        <Trans>Subscriptions and purchases</Trans>
      </h2>
      {isModuleMissing(list.error) ? (
        <EmptyState icon={Receipt} title={t`Course sales are not enabled on this site`} noAction="Nothing is sold here" />
      ) : !list.data ? (
        <QueryState query={list} />
      ) : subs.isPending ? (
        <QueryState query={subs} />
      ) : list.data.items.length === 0 && subscriptions.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title={t`No purchases yet`}
          description={t`Courses and groups you buy or subscribe to will show up here.`}
          action={
            manageBilling || (
              <Link to="/courses" className={buttonVariants({ size: "sm", variant: "outline" })}>
                <Trans>Browse courses</Trans>
              </Link>
            )
          }
        />
      ) : (
        <>
          {subs.isError && <ErrorState compact error={subs.error} onRetry={() => subs.refetch()} />}
          {(subscriptions.length > 0 || canManageBilling) && (
            <section className="space-y-3" aria-labelledby="subscriptions">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="subscriptions" className="text-body font-semibold">
                  <Trans>Subscriptions</Trans>
                </h3>
                {manageBilling}
              </div>
              {portal.error && <p className="text-sm text-destructive">{portal.error.message}</p>}
              {subscriptions.length === 0 ? (
                <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                  <Trans>No subscriptions.</Trans>
                </p>
              ) : (
                <ul className="divide-y rounded-xl border">
                  {subscriptions.map((s) => (
                    <SubscriptionRow key={s.subscriptionId} subscription={s} />
                  ))}
                </ul>
              )}
              {canManageBilling && subscriptions.length > 0 ? (
                <p className="text-meta text-muted-foreground">
                  <Trans>Cancel, change your card or download invoices in Stripe under "Manage billing".</Trans>
                </p>
              ) : (
                subscriptions.length > 0 && (
                  <p className="text-meta text-muted-foreground">
                    <Trans>This subscription was not checked out from this account. Contact an admin to manage it.</Trans>
                  </p>
                )
              )}
            </section>
          )}
          {list.data.items.length > 0 && (
            <section className="space-y-3" aria-labelledby="purchases">
              <h3 id="purchases" className="text-body font-semibold">
                <Trans>One-time purchases</Trans>
              </h3>
              <ul className="divide-y rounded-xl border">
                {list.data.items.map((p) => (
                  <PurchaseRow key={p.orderId} purchase={p} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function TargetLink({ target: x }: { target: SubscriptionTarget }) {
  if (x.type === "group" && x.slug) {
    return (
      <Link to="/groups/$slug" params={{ slug: x.slug }} className="font-medium break-words hover:underline">
        {x.name}
      </Link>
    );
  }
  if (x.type === "course") {
    return (
      <Link to="/courses/$courseId" params={{ courseId: x.id }} className="font-medium break-words hover:underline">
        {x.name}
      </Link>
    );
  }
  return <span className="font-medium break-words">{x.name}</span>;
}

/** When the subscription renews or ends, or how long a past-due one keeps access. */
function SubscriptionDates({ subscription: s }: { subscription: MySubscription }) {
  const date = s.currentPeriodEnd ? formatDate(new Date(s.currentPeriodEnd)) : null;
  if (s.status === "past_due" || s.status === "unpaid") {
    const grace = s.graceEndsAt ? formatDate(new Date(s.graceEndsAt)) : null;
    return (
      <p className="flex items-start gap-1.5 text-meta text-destructive">
        <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>
          {grace && s.entitled ? (
            <Trans>The last payment failed. Update your card by {grace} to keep access.</Trans>
          ) : (
            <Trans>The last payment failed. Update your card to get access back.</Trans>
          )}
        </span>
      </p>
    );
  }
  if (!date) return null;
  if (s.status === "canceled" || s.status === "incomplete_expired") {
    return (
      <p className="text-meta text-muted-foreground">
        <Trans>Ended on {date}</Trans>
      </p>
    );
  }
  if (s.cancelAtPeriodEnd) {
    return (
      <p className="text-meta text-muted-foreground">
        <Trans>Ends on {date}</Trans>
      </p>
    );
  }
  if (s.status === "trialing") {
    return (
      <p className="text-meta text-muted-foreground">
        <Trans>Trial ends on {date}</Trans>
      </p>
    );
  }
  if (s.status === "active") {
    return (
      <p className="text-meta text-muted-foreground">
        <Trans>Renews on {date}</Trans>
      </p>
    );
  }
  return null;
}

/** One subscription: what it gives and its price on the left, its status on the right, the date or warning below. */
function SubscriptionRow({ subscription: s }: { subscription: MySubscription }) {
  return (
    <li className="flex flex-wrap items-start gap-3 p-4 text-sm">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="min-w-0">
          {s.targets.map((x, i) => (
            <Fragment key={`${x.type}-${x.id}`}>
              {i > 0 && ", "}
              <TargetLink target={x} />
            </Fragment>
          ))}
        </p>
        {s.priceDisplay && <p className="text-meta text-muted-foreground tabular-nums">{planPrice(s.priceDisplay, s.interval)}</p>}
        <SubscriptionDates subscription={s} />
      </div>
      <Badge tone={subscriptionStatusTone(s.status)}>{subscriptionStatusLabel(s.status)}</Badge>
    </li>
  );
}

/** One order: course or group, date and amount on the left, status and receipt on the right. */
function PurchaseRow({ purchase: p }: { purchase: MyPurchase }) {
  const refunded = formatPrice(p.amountRefunded, p.currency);
  const name = p.group?.name ?? p.course.name;
  return (
    <li className="flex flex-wrap items-center gap-3 p-4 text-sm">
      <div className="min-w-0 flex-1 space-y-0.5">
        {p.group?.slug ? (
          <Link to="/groups/$slug" params={{ slug: p.group.slug }} className="font-medium break-words hover:underline">
            {name}
          </Link>
        ) : !p.group && p.course.id ? (
          <Link to="/courses/$courseId" params={{ courseId: p.course.id }} className="font-medium break-words hover:underline">
            {name}
          </Link>
        ) : (
          <p className="font-medium break-words">{name}</p>
        )}
        <p className="text-meta text-muted-foreground">
          {formatDate(new Date(p.paidAt ?? p.createdAt))} · <span className="tabular-nums">{p.priceDisplay}</span>
          {p.amountRefunded > 0 && (
            <span className="tabular-nums">
              {" · "}
              <Trans>Refunded {refunded}</Trans>
            </span>
          )}
        </p>
      </div>
      <Badge tone={ORDER_STATUS_TONES[p.status]}>{ORDER_STATUS_LABELS[p.status]}</Badge>
      {p.receiptUrl && (
        <a href={p.receiptUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1 text-meta text-accent-foreground hover:underline">
          <Trans>Receipt</Trans> <ExternalLink className="size-3 shrink-0" />
        </a>
      )}
    </li>
  );
}
