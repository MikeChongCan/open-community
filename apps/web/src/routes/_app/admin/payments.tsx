import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Copy, CreditCard } from "lucide-react";
import { useState, type ReactNode } from "react";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDateTime } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { commerce, commerceKeys, CURRENCIES, isModuleMissing, type AccountStatus, type CommerceConfig } from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/payments")({ component: PaymentsPage });

const copy = (text: string, message?: string) => void navigator.clipboard.writeText(text).then(() => toast({ message: message ?? t`Copied` }));

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="space-y-4 rounded-xl border p-4 sm:p-6">
      <div>
        <h2 className="text-h2 font-semibold">{title}</h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** Admin: Stripe connection, webhook setup, checkout options and what is on sale (commerce-stripe module). */
function PaymentsPage() {
  const { t } = useLingui();
  const account = useQuery({ queryKey: commerceKeys.account, queryFn: () => commerce.account(), retry: false });
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Payments</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Sell courses with Stripe. Buyers get the course automatically after they pay.</Trans>{" "}
          <Link to="/admin/groups" className="text-primary hover:underline">
            <Trans>Sell access groups</Trans>
          </Link>
        </p>

      </div>
      {isModuleMissing(account.error) ? (
        <EmptyState icon={CreditCard} title={t`Course sales aren't enabled on this deployment`} description={t`Install the commerce-stripe module.`} noAction="Only the operator can install a module" />
      ) : !account.data ? (
        <QueryState query={account} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : (
        <>
          <ConnectionSection a={account.data} />
          <WebhookSection a={account.data} />
          <ConfigSection />
          <PricesSection />
        </>
      )}
    </div>
  );
}

function ConnectionSection({ a }: { a: AccountStatus }) {
  const { t } = useLingui();
  const settingsLink = (
    <Link to="/admin/settings" className="text-primary hover:underline">
      <Trans>Instance settings → Payments</Trans>
    </Link>
  );
  return (
    <Section title={t`Stripe account`}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone={a.connected ? "success" : "danger"}>{a.connected ? t`Connected` : t`Not connected`}</Badge>
        {a.livemode !== null && <Badge>{a.livemode ? t`Live mode` : t`Test mode`}</Badge>}
        {a.account && (
          <span>
            {a.account.name ?? t`Unnamed account`} <span className="text-muted-foreground">{a.account.id}</span>
          </span>
        )}
      </div>
      {a.error && <p className="text-sm text-destructive">{a.error}</p>}
      <p className="text-sm">
        {a.keySource === "env" ? (
          <Trans>
            Key source: environment variable (see Checkout settings below). <span className="text-muted-foreground">The environment variable takes precedence over a key saved in {settingsLink}.</span>
          </Trans>
        ) : a.keySource === "settings" ? (
          <Trans>
            Key source: instance settings. <span className="text-muted-foreground">Change it in {settingsLink}.</span>
          </Trans>
        ) : (
          <Trans>
            Key source: not configured. <span className="text-muted-foreground">Set the environment variable in your deployment, or enter it in {settingsLink}.</span>
          </Trans>
        )}
      </p>
      {a.keyPresent && !a.restrictedKey && <p className="text-sm text-muted-foreground">
          <Trans>We recommend a restricted key (rk_…) with write access only to Checkout Sessions, Products and Prices, and read access to Charges, Refunds and Account.</Trans>
        </p>}
      <p className="text-meta text-muted-foreground">
        <Trans>Switching test/live: a key starting with sk_test_ / rk_test_ means test mode, a live key means live mode. Switch the webhook signing secret to the matching mode too.</Trans>
      </p>
    </Section>
  );
}

function WebhookSection({ a }: { a: AccountStatus }) {
  const { t } = useLingui();
  const at = a.lastWebhookAt ? formatDateTime(new Date(a.lastWebhookAt)) : "";
  const type = a.lastWebhookType ?? "";
  return (
    <Section title="Webhook" description={t`In the Stripe Dashboard, add this URL under Developers → Webhooks and select the events below.`}>
      <div className="flex gap-2">
        <input aria-label={t`Webhook URL`} readOnly className={inputClass} value={a.webhookUrl} onFocus={(e) => e.target.select()} />
        <Button variant="outline" size="icon" aria-label={t`Copy URL`} onClick={() => copy(a.webhookUrl)}>
          <Copy />
        </Button>
      </div>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-muted-foreground">
            <Trans>Required events</Trans>
          </span>
          <Button variant="ghost" size="sm" onClick={() => copy(a.webhookEvents.join("\n"))}>
            <Trans>Copy all</Trans>
          </Button>
        </div>
        <ul className="divide-y rounded-lg border text-sm">
          {a.webhookEvents.map((e) => (
            <li key={e} className="flex items-center justify-between gap-2 px-3 py-1.5">
              <code className="break-all">{e}</code>
              <Button variant="ghost" size="icon" aria-label={t`Copy`} onClick={() => copy(e)}>
                <Copy />
              </Button>
            </li>
          ))}
        </ul>
      </div>
      {!a.webhookSecretPresent && <p className="text-sm text-destructive"><Trans>The webhook signing secret (whsec_…) isn't configured yet.</Trans></p>}
      <p className="text-sm text-muted-foreground">
        {a.lastWebhookAt ? t`Last webhook: ${at} · ${type}` : t`No webhook received yet`}
      </p>
    </Section>
  );
}

function ConfigSection() {
  const config = useQuery({ queryKey: commerceKeys.config, queryFn: () => commerce.config() });
  if (!config.data) return <QueryState compact query={config} skeleton={<Skeleton className="h-48 rounded-xl" />} />;
  return <ConfigForm key={config.dataUpdatedAt} initial={config.data.config} />;
}

function ConfigForm({ initial }: { initial: CommerceConfig | null }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<CommerceConfig>(
    initial ?? { stripeKeyEnv: "STRIPE_SECRET_KEY", webhookSecretEnv: "STRIPE_WEBHOOK_SECRET", automaticTax: false, collectBillingAddress: false, currency: "usd", pastDueGraceDays: 7 },
  );
  // The saved currency is kept in the list even when it is not one of the common ones.
  const currencies = CURRENCIES.includes(form.currency as (typeof CURRENCIES)[number]) ? CURRENCIES : [...CURRENCIES, form.currency];
  const set = (patch: Partial<CommerceConfig>) => setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: commerce.setConfig,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: commerceKeys.all });
      toast({ message: t`Saved` });
    },
  });
  return (
    <Section title={t`Checkout settings`} description={t`Only the names of environment variables are saved here, never the keys themselves.`}>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Environment variable for the Stripe key</Trans>
        </span>
        <input className={inputClass} value={form.stripeKeyEnv} onChange={(e) => set({ stripeKeyEnv: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Environment variable for the webhook signing secret</Trans>
        </span>
        <input className={inputClass} value={form.webhookSecretEnv} onChange={(e) => set({ webhookSecretEnv: e.target.value })} />
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.automaticTax} onChange={(e) => set({ automaticTax: e.target.checked })} /> <Trans>Automatic tax with Stripe Tax</Trans>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.collectBillingAddress} onChange={(e) => set({ collectBillingAddress: e.target.checked })} /> <Trans>Collect billing address at checkout</Trans>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Currency</Trans>
          </span>
          <select className={cn(selectClass, "w-full")} value={form.currency} onChange={(e) => set({ currency: e.target.value })}>
            {currencies.map((cur) => (
              <option key={cur} value={cur}>
                {cur.toUpperCase()}
              </option>
            ))}
          </select>
          <span className="block text-meta text-muted-foreground">
            <Trans>New group prices and subscription plans are made in this currency. Existing prices keep theirs.</Trans>
          </span>
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Grace period for failed renewals (days)</Trans>
          </span>
          <input
            type="number"
            min={0}
            max={60}
            className={inputClass}
            value={form.pastDueGraceDays}
            onChange={(e) => set({ pastDueGraceDays: Math.min(60, Math.max(0, Math.round(Number(e.target.value) || 0))) })}
          />
          <span className="block text-meta text-muted-foreground">
            <Trans>Members keep access this many days while Stripe retries a failed card payment (0: access ends at once).</Trans>
          </span>
        </label>
      </div>
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end">
        <Button disabled={save.isPending || !form.stripeKeyEnv.trim() || !form.webhookSecretEnv.trim()} onClick={() => save.mutate({ ...form, stripeKeyEnv: form.stripeKeyEnv.trim(), webhookSecretEnv: form.webhookSecretEnv.trim() })}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </Section>
  );
}

function PricesSection() {
  const { t } = useLingui();
  const prices = useQuery({ queryKey: commerceKeys.prices, queryFn: () => commerce.prices() });
  return (
    <Section title={t`Course prices`} description={t`Set a price or stop selling under "Price" on the course page.`}>
      {!prices.data ? (
        <QueryState compact query={prices} skeleton={<Skeleton className="h-24 rounded-xl" />} />
      ) : prices.data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground"><Trans>No courses on sale yet.</Trans></p>
      ) : (
        <ul className="divide-y rounded-lg border text-sm">
          {prices.data.items.map((p) => (
            <li key={p.courseId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <Link to="/courses/$courseId" params={{ courseId: p.courseId }} className="min-w-0 font-medium break-words hover:underline">
                {p.courseName}
              </Link>
              <span className="flex flex-wrap items-center gap-2">
                {p.priceDisplay}
                {p.allowPromotionCodes && <Badge>
                    <Trans>Promo codes</Trans>
                  </Badge>}
                <Badge tone={p.active ? "success" : "neutral"}>{p.active ? t`On sale` : t`Not on sale`}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
