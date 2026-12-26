import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { commerce, commerceKeys, INTERVAL_LABELS, planPrice, toMajor, toMinor, type AdminPlan, type PlanInterval } from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/**
 * Admins: the prices of a group or a course, one row per interval (monthly, yearly, or one-time): the current plan with its
 * subscribers, a new amount in the deployment's currency (a new amount makes a new Stripe Price and archives the old plan,
 * whose subscribers keep access), adopting an existing Stripe price id instead, and stopping a plan. Archived plans and
 * plans of another interval are listed below, greyed.
 */
export function PlanEditor({ target, intervals, plans, currency }: { target: { accessGroupId: string } | { courseId: string }; intervals: PlanInterval[]; plans: AdminPlan[]; currency: string }) {
  const current = (interval: PlanInterval) => plans.find((p) => p.interval === interval && p.active) ?? null;
  const shown = new Set(intervals.map((i) => current(i)?.id).filter(Boolean));
  const others = plans.filter((p) => !shown.has(p.id));
  return (
    <div className="space-y-3">
      {intervals.map((interval) => {
        const plan = current(interval);
        return <PlanRow key={`${interval}-${plan?.id ?? "none"}`} target={target} interval={interval} plan={plan} currency={currency} />;
      })}
      {others.length > 0 && (
        <ul className="divide-y rounded-lg border text-sm">
          {others.map((p) => (
            <OtherPlan key={p.id} plan={p} />
          ))}
        </ul>
      )}
    </div>
  );
}

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: commerceKeys.all });
}

function PlanRow({ target, interval, plan, currency }: { target: { accessGroupId: string } | { courseId: string }; interval: PlanInterval; plan: AdminPlan | null; currency: string }) {
  const { t } = useLingui();
  const invalidate = useInvalidate();
  const [mode, setMode] = useState<"amount" | "priceId">("amount");
  const [amount, setAmount] = useState(plan ? toMajor(plan.amount, plan.currency) : "");
  const [priceId, setPriceId] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const save = useMutation({
    mutationFn: commerce.setPlan,
    onSuccess: () => {
      void invalidate();
      toast({ message: t`Price saved` });
    },
  });
  const remove = useMutation({
    mutationFn: commerce.removePlan,
    onSuccess: () => {
      void invalidate();
      toast({ message: t`Plan stopped` });
    },
  });
  const minor = toMinor(amount, currency);
  const validPriceId = /^price_\w+$/.test(priceId.trim());
  const subscribers = plan?.subscribers ?? 0;
  const label = INTERVAL_LABELS[interval];
  const cur = currency.toUpperCase();
  const unchanged = mode === "amount" && plan !== null && minor === plan.amount && plan.currency === currency;
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{label}</span>
        {plan ? (
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-semibold tabular-nums">{planPrice(plan.priceDisplay, plan.interval)}</span>
            {interval !== "one_time" && (
              <Badge>
                <Plural value={subscribers} one="# subscriber" other="# subscribers" />
              </Badge>
            )}
            {plan.adopted && (
              <Badge>
                <Trans>Existing Stripe price</Trans>
              </Badge>
            )}
          </span>
        ) : (
          <span className="text-muted-foreground">
            <Trans>Not offered</Trans>
          </span>
        )}
      </div>
      {plan && (
        <p className="text-meta break-all text-muted-foreground">
          <Trans>Price {plan.stripePriceId}</Trans>
        </p>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-meta">
        <label className="flex min-h-6 items-center gap-1.5">
          <input type="radio" checked={mode === "amount"} onChange={() => setMode("amount")} /> <Trans>Enter an amount</Trans>
        </label>
        <label className="flex min-h-6 items-center gap-1.5">
          <input type="radio" checked={mode === "priceId"} onChange={() => setMode("priceId")} /> <Trans>Adopt an existing Stripe price</Trans>
        </label>
      </div>
      <div className="flex flex-wrap gap-2 sm:flex-nowrap">
        {mode === "amount" ? (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <input className={inputClass} inputMode="decimal" aria-label={t`Amount in ${cur}`} placeholder={currency === "jpy" ? "1000" : "9.00"} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span className="shrink-0 text-muted-foreground">{cur}</span>
          </div>
        ) : (
          <input className={cn(inputClass, "min-w-0 flex-1")} aria-label={t`Stripe price ID`} placeholder="price_…" value={priceId} onChange={(e) => setPriceId(e.target.value)} />
        )}
        <Button
          size="sm"
          className="h-9"
          disabled={save.isPending || unchanged || (mode === "amount" ? minor === null : !validPriceId)}
          onClick={() => save.mutate({ ...target, interval, ...(mode === "amount" ? { amount: minor! } : { priceId: priceId.trim() }) })}
        >
          {plan ? <Trans>Update</Trans> : <Trans>Add</Trans>}
        </Button>
      </div>
      {mode === "priceId" && (
        <p className="text-meta text-muted-foreground">
          {interval === "one_time" ? (
            <Trans>Paste a one-time Price from the Stripe Dashboard. Its amount and currency are read from Stripe.</Trans>
          ) : (
            <Trans>Paste a recurring Price from the Stripe Dashboard. Its existing subscribers get access after you import subscriptions.</Trans>
          )}
        </p>
      )}
      {(save.error || remove.error) && <p className="text-destructive">{(save.error ?? remove.error)!.message}</p>}
      {plan && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {confirmRemove ? (
            <>
              <span>{interval === "one_time" ? <Trans>Stop selling this price?</Trans> : <Trans>Stop this plan? Current subscribers keep access until their subscription ends.</Trans>}</span>
              <Button variant="ghost" size="sm" onClick={() => setConfirmRemove(false)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button variant="destructive" size="sm" disabled={remove.isPending} onClick={() => remove.mutate({ planId: plan.id })}>
                <Trans>Stop selling</Trans>
              </Button>
            </>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setConfirmRemove(true)}>
              <Trans>Stop selling</Trans>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** An archived plan, or an active one of an interval this listing no longer sells (it can still be stopped). */
function OtherPlan({ plan: p }: { plan: AdminPlan }) {
  const { t } = useLingui();
  const invalidate = useInvalidate();
  const remove = useMutation({ mutationFn: commerce.removePlan, onSuccess: () => void invalidate(), onError: (e) => toast({ message: e.message }) });
  const subscribers = p.subscribers;
  return (
    <li className={cn("flex flex-wrap items-center justify-between gap-2 px-3 py-2", !p.active && "text-muted-foreground")}>
      <span className="flex flex-wrap items-center gap-2">
        <span>{INTERVAL_LABELS[p.interval]}</span>
        <span className="tabular-nums">{planPrice(p.priceDisplay, p.interval)}</span>
        <Badge>{p.active ? t`On sale` : t`Archived`}</Badge>
        {p.interval !== "one_time" && (
          <span className="text-meta">
            <Plural value={subscribers} one="# subscriber" other="# subscribers" />
          </span>
        )}
      </span>
      {p.active && (
        <Button variant="ghost" size="sm" disabled={remove.isPending} onClick={() => remove.mutate({ planId: p.id })}>
          <Trans>Stop selling</Trans>
        </Button>
      )}
    </li>
  );
}
