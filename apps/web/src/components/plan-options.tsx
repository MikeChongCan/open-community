import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { intlTag } from "@terminus/client";
import { useId } from "react";
import { inlineLink } from "@/components/public-shell";
import { INTERVAL_LABELS, planPrice, yearlySaving, type PlanInterval } from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/** One way to pay, as the pickers show it: a course option (planId null = its one-time price) or a group plan. */
export type PayOption = { key: string; planId: string | null; interval: PlanInterval; amount: number; currency: string; priceDisplay: string };

/** Course options (CoursePurchaseOption) as pay options; the one-time price gets the key "one_time". */
export const courseOptions = (options: { planId: string | null; interval: PlanInterval; amount: number; currency: string; priceDisplay: string }[]): PayOption[] =>
  options.map((o) => ({ ...o, key: o.planId ?? "one_time" }));

/** Group plans as pay options. */
export const planOptions = (plans: { id: string; interval: PlanInterval; amount: number; currency: string; priceDisplay: string }[]): PayOption[] =>
  plans.map((p) => ({ ...p, key: p.id, planId: p.id }));

/** The chosen option (by key), else the first one. */
export const pickOption = (options: PayOption[], key: string | null | undefined) => options.find((o) => o.key === key) ?? options[0] ?? null;

/** What the chosen option means for the buyer, under its price. */
export function OptionNote({ interval, className }: { interval: PlanInterval; className?: string }) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)}>
      {interval === "month" ? (
        <Trans>
          Renews automatically each month until you cancel. Cancel anytime.{" "}
          <Link to="/terms" className={inlineLink}>
            Terms
          </Link>
        </Trans>
      ) : interval === "year" ? (
        <Trans>
          Renews automatically each year until you cancel. Cancel anytime.{" "}
          <Link to="/terms" className={inlineLink}>
            Terms
          </Link>
        </Trans>
      ) : (
        <Trans>One-time payment, lifetime access</Trans>
      )}
    </p>
  );
}

/** The buy button's words for an option: subscribe to a plan, or buy once (read during render, in the active language). */
export function buyLabel(interval: PlanInterval | undefined) {
  return interval === "month" || interval === "year" ? t`Subscribe` : t`Buy now`;
}

/**
 * Radio cards to pick how to pay (monthly, yearly or once): the interval and the price on each, the
 * yearly card showing what it saves against twelve months. 44px rows; one column, so it fits 375px screens.
 */
export function PlanOptionPicker({ options, value, onChange, className }: { options: PayOption[]; value: string | null; onChange: (key: string) => void; className?: string }) {
  const name = useId();
  const saving = yearlySaving(options);
  const savingText = saving ? new Intl.NumberFormat(intlTag(), { style: "percent", maximumFractionDigits: 0 }).format(saving) : null;
  const chosen = pickOption(options, value)?.key;
  return (
    <div role="radiogroup" aria-label={t`How to pay`} className={cn("grid gap-2", className)}>
      {options.map((o) => (
        <label
          key={o.key}
          className={cn(
            "flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background hover:bg-muted/60",
            chosen === o.key && "border-primary bg-accent/40",
          )}
        >
          <input type="radio" name={name} className="size-4 shrink-0 accent-primary" checked={chosen === o.key} onChange={() => onChange(o.key)} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
              {INTERVAL_LABELS[o.interval]}
              {o.interval === "year" && savingText && (
                <Badge tone="success">
                  <Trans>Save {savingText}</Trans>
                </Badge>
              )}
            </span>
          </span>
          <span className="shrink-0 text-right font-semibold tabular-nums">{planPrice(o.priceDisplay, o.interval)}</span>
        </label>
      ))}
    </div>
  );
}
