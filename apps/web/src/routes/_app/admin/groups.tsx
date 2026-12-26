import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate } from "@terminus/client";
import { AlertTriangle, ArrowDown, ArrowUp, ExternalLink, Plus, Ticket, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { PlanEditor } from "@/components/plan-editor";
import { groupPriceSummary } from "@/components/group-sales";
import { Button } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import {
  commerce,
  commerceKeys,
  GROUP_MODES,
  INTERVAL_LABELS,
  isModuleMissing,
  planPrice,
  subscriptionStatusLabel,
  subscriptionStatusTone,
  type AdminGroup,
  type AdminSubscription,
  type GroupMode,
  type PlanInterval,
} from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/groups")({ component: GroupSalesPage });

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;
const LIMIT = 50;
const SUBSCRIPTION_STATUSES = ["active", "trialing", "past_due", "unpaid", "canceled", "incomplete", "incomplete_expired", "paused"] as const;
const SUB_HEADERS = [msg`Member`, msg({ message: "Item", context: "order column" }), msg`Plan`, msg`Status`, msg`Renews or ends`, null];

/** A slug suggested from the group's name (letters and digits only; empty for names in other scripts). */
const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");

const move = <T,>(list: T[], i: number, d: number) => {
  const next = [...list];
  [next[i], next[i + d]] = [next[i + d]!, next[i]!];
  return next;
};

function Section({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-h2 font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Admin: sell access groups on the deployment's Stripe account (commerce-stripe module). Each group gets an access mode —
 * free to join, a monthly / yearly subscription, or one payment — a sales page (slug, public or members only, subtitle,
 * highlights) and its prices in the deployment's currency. Below: the subscriptions on these plans and importing existing
 * Stripe subscriptions.
 */
function GroupSalesPage() {
  const { t } = useLingui();
  const groups = useQuery({ queryKey: commerceKeys.groups, queryFn: () => commerce.groups(), retry: false });
  const account = useQuery({ queryKey: commerceKeys.account, queryFn: () => commerce.account(), retry: false });
  const currency = account.data?.currency ?? "usd";
  const cur = currency.toUpperCase();
  if (groups.error && isModuleMissing(groups.error)) {
    return <EmptyState icon={Ticket} title={t`Course sales aren't enabled on this deployment`} description={t`Install the commerce-stripe module.`} noAction="Only the operator can install a module" />;
  }
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Group sales</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Sell access groups with Stripe: free to join, a monthly or yearly subscription, or a one-time payment. Members get the group's spaces as soon as they join or pay.</Trans>
        </p>
        {account.data && (
          <p className="mt-2 text-sm text-muted-foreground">
            <Trans>
              Prices are in {cur}. Change the currency under{" "}
              <Link to="/admin/payments" className="text-primary hover:underline">
                Payments
              </Link>
              .
            </Trans>
            {!account.data.connected && (
              <span className="text-destructive">
                {" "}
                <Trans>Stripe isn't connected yet, so paid groups can't be bought.</Trans>
              </span>
            )}
          </p>
        )}
      </div>
      <Section
        title={t`Access groups`}
        description={
          <Trans>
            Groups and their spaces are managed under{" "}
            <Link to="/admin/access-groups" className="text-primary hover:underline">
              Access groups
            </Link>
            .
          </Trans>
        }
      >
        {!groups.data ? (
          <QueryState query={groups} skeleton={<Skeleton className="h-48 rounded-xl" />} />
        ) : account.isPending ? (
          <QueryState query={account} skeleton={<Skeleton className="h-48 rounded-xl" />} />
        ) : groups.data.items.length === 0 ? (
          <EmptyState
            icon={Ticket}
            title={t`No access groups yet`}
            description={t`Create an access group with the spaces you want to sell, then list it here.`}
            action={
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/admin/access-groups" />}>
                <Trans>Create an access group</Trans>
              </Button>
            }
          />
        ) : (
          <div className="space-y-3">
            {groups.data.items.map((g) => (
              <GroupCard key={g.accessGroupId} group={g} currency={currency} />
            ))}
          </div>
        )}
      </Section>
      <SubscriptionsSection />
    </div>
  );
}

const MODE_LABELS = {
  free: msg({ message: "Free", context: "group access mode" }),
  subscription: msg({ message: "Subscription", context: "group access mode" }),
  one_time: msg({ message: "One-time payment", context: "group access mode" }),
} satisfies Record<GroupMode, ReturnType<typeof msg>>;

const MODE_HINTS = {
  free: msg`Any member can join with one click.`,
  subscription: msg`Members pay monthly or yearly; access lasts while the subscription is active.`,
  one_time: msg`Members pay once and keep access.`,
} satisfies Record<GroupMode, ReturnType<typeof msg>>;

/** One access group: its listing at a glance, and when opened the listing form and prices. */
function GroupCard({ group: g, currency }: { group: AdminGroup; currency: string }) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const l = g.listing;
  const spaces = g.spaces.length;
  const members = g.memberCount;
  const price = l ? groupPriceSummary({ mode: l.mode, plans: g.plans.filter((p) => p.active) }, t({ message: "Free", context: "price" })) : null;
  return (
    <div className="rounded-xl border">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium break-words">{g.name}</span>
            {l ? (
              <>
                <Badge>{t(MODE_LABELS[l.mode])}</Badge>
                {!l.active && <Badge>{t`Hidden`}</Badge>}
                {l.publicSalesPage && <Badge tone="success">{t`Public page`}</Badge>}
              </>
            ) : (
              <Badge>{t`Not listed`}</Badge>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            <Plural value={spaces} one="# space" other="# spaces" /> · <Plural value={members} one="# member" other="# members" />
            {price && <span className="tabular-nums"> · {price}</span>}
          </p>
          {l && (
            <Link to="/groups/$slug" params={{ slug: l.slug }} target="_blank" className="inline-flex items-center gap-1 text-meta break-all text-primary hover:underline">
              /groups/{l.slug} <ExternalLink className="size-3 shrink-0" />
            </Link>
          )}
        </div>
        <Button size="sm" variant={open ? "ghost" : "outline"} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <Trans>Close</Trans> : l ? <Trans>Edit</Trans> : <Trans>Sell this group</Trans>}
        </Button>
      </div>
      {open && (
        <div className="space-y-6 border-t p-4">
          {g.openSpaceCount > 0 && <OpenSpacesWarning count={g.openSpaceCount} />}
          <ListingForm key={JSON.stringify(l)} group={g} />
          {l && l.mode !== "free" && <Prices group={g} mode={l.mode} currency={currency} />}
          {l && l.mode === "free" && g.plans.some((p) => p.active) && <Prices group={g} mode="free" currency={currency} />}
        </div>
      )}
    </div>
  );
}

function OpenSpacesWarning({ count }: { count: number }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <span>
        <Plural
          value={count}
          one="# space in this group is open to everyone in the community, so selling the group doesn't gate it. Make it private in the space settings to sell it."
          other="# spaces in this group are open to everyone in the community, so selling the group doesn't gate them. Make them private in the space settings to sell them."
        />
      </span>
    </p>
  );
}

/** The listing: access mode, page address, public or members only, subtitle, highlights, listed, promotion codes. */
function ListingForm({ group: g }: { group: AdminGroup }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const l = g.listing;
  const [form, setForm] = useState({
    mode: l?.mode ?? ("subscription" as GroupMode),
    slug: l?.slug ?? slugify(g.name),
    publicSalesPage: l?.publicSalesPage ?? false,
    subtitle: l?.subtitle ?? "",
    highlights: l?.highlights ?? [],
    active: l?.active ?? true,
    allowPromotionCodes: l?.allowPromotionCodes ?? true,
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: commerce.setGroupListing,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: commerceKeys.all });
      toast({ message: t`Listing saved` });
    },
  });
  const slug = form.slug.trim().toLowerCase();
  const slugError = !slug ? t`Enter a page address` : !SLUG.test(slug) ? t`Use lowercase letters, numbers and hyphens, up to 80 characters` : null;
  const highlights = form.highlights.map((h) => h.trim()).filter(Boolean);
  const url = slug && !slugError ? `${location.origin}/groups/${slug}` : null;
  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          <Trans>Access</Trans>
        </legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {GROUP_MODES.map((m) => (
            <label
              key={m}
              className={cn(
                "flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
                form.mode === m && "border-primary bg-accent/40",
              )}
            >
              <input type="radio" className="mt-1 shrink-0" checked={form.mode === m} onChange={() => set({ mode: m })} />
              <span className="min-w-0">
                <span className="block font-medium">{t(MODE_LABELS[m])}</span>
                <span className="block text-meta text-muted-foreground">{t(MODE_HINTS[m])}</span>
              </span>
            </label>
          ))}
        </div>
        {l && l.mode !== form.mode && (
          <p className="text-meta text-muted-foreground">
            <Trans>Changing the mode doesn't take access from current members or subscribers. Set the new prices after saving.</Trans>
          </p>
        )}
      </fieldset>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Page address</Trans>
        </span>
        <input className={inputClass} value={form.slug} maxLength={80} placeholder="members-club" onChange={(e) => set({ slug: e.target.value })} />
        {slugError && form.slug && <span className="block text-meta text-destructive">{slugError}</span>}
      </label>
      {url && <p className="text-meta break-all text-muted-foreground">{url}</p>}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.publicSalesPage} onChange={(e) => set({ publicSalesPage: e.target.checked })} />
        <span>
          <Trans>Public sales page</Trans>
          <span className="block text-meta text-muted-foreground">
            <Trans>Visitors who are not signed in can see the page and buy; their payment email becomes their account. Off: only members see it.</Trans>
          </span>
        </span>
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Subtitle</Trans>
        </span>
        <input className={inputClass} value={form.subtitle} maxLength={300} onChange={(e) => set({ subtitle: e.target.value })} />
      </label>
      <div className="space-y-2 text-sm">
        <span className="text-muted-foreground">
          <Trans>Highlights</Trans>
        </span>
        {form.highlights.map((h, i) => (
          <div key={i} className="flex gap-1">
            <input aria-label={t`Highlight ${i + 1}`} className={inputClass} value={h} maxLength={300} onChange={(e) => set({ highlights: form.highlights.map((x, j) => (j === i ? e.target.value : x)) })} />
            <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={i === 0} onClick={() => set({ highlights: move(form.highlights, i, -1) })}>
              <ArrowUp />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t`Move down`} disabled={i === form.highlights.length - 1} onClick={() => set({ highlights: move(form.highlights, i, 1) })}>
              <ArrowDown />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t`Delete`} onClick={() => set({ highlights: form.highlights.filter((_, j) => j !== i) })}>
              <Trash2 />
            </Button>
          </div>
        ))}
        {form.highlights.length < 20 && (
          <Button variant="outline" size="sm" onClick={() => set({ highlights: [...form.highlights, ""] })}>
            <Plus /> <Trans>Add one</Trans>
          </Button>
        )}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.active} onChange={(e) => set({ active: e.target.checked })} />
        <span>
          <Trans>Listed</Trans>
          <span className="block text-meta text-muted-foreground">
            <Trans>Members can find the group in the catalog and on locked spaces, and join or buy it. Off: no one new can join or buy.</Trans>
          </span>
        </span>
      </label>
      {form.mode !== "free" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.allowPromotionCodes} onChange={(e) => set({ allowPromotionCodes: e.target.checked })} /> <Trans>Allow promotion codes</Trans>
        </label>
      )}
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end">
        <Button
          disabled={save.isPending || !!slugError}
          onClick={() =>
            save.mutate({
              accessGroupId: g.accessGroupId,
              mode: form.mode,
              slug,
              publicSalesPage: form.publicSalesPage,
              subtitle: form.subtitle.trim() || null,
              highlights,
              active: form.active,
              allowPromotionCodes: form.mode !== "free" && form.allowPromotionCodes,
            })
          }
        >
          <Trans>Save listing</Trans>
        </Button>
      </div>
    </div>
  );
}

/** The group's prices for its saved mode: monthly and yearly for subscriptions, one amount for a one-time payment. */
function Prices({ group: g, mode, currency }: { group: AdminGroup; mode: GroupMode; currency: string }) {
  const intervals: PlanInterval[] = mode === "subscription" ? ["month", "year"] : mode === "one_time" ? ["one_time"] : [];
  const cur = currency.toUpperCase();
  const missing = intervals.length > 0 && !g.plans.some((p) => p.active && intervals.includes(p.interval));
  return (
    <div className="space-y-3 border-t pt-4">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">
          <Trans>Prices</Trans>
        </h3>
        <p className="text-meta text-muted-foreground">
          {mode === "subscription" ? (
            <Trans>Offer a monthly plan, a yearly plan, or both, in {cur}. A new amount creates a new Price in Stripe; current subscribers keep their price.</Trans>
          ) : mode === "one_time" ? (
            <Trans>One payment in {cur}. A new amount creates a new Price in Stripe; buyers keep access.</Trans>
          ) : g.chargingSubscriptions > 0 ? (
            <Trans>This group is free now. Stopping these plans stops new subscriptions only: {g.chargingSubscriptions} existing subscriptions keep being charged until you cancel them in Stripe.</Trans>
          ) : (
            <Trans>This group is free now. Stop these plans.</Trans>
          )}
        </p>
        {mode === "free" && g.chargingSubscriptions > 0 && <ChargingSubscriptions groupId={g.accessGroupId} />}
        {missing && (
          <p className="text-meta text-destructive">
            <Trans>Add a price so members can buy this group.</Trans>
          </p>
        )}
      </div>
      <PlanEditor target={{ accessGroupId: g.accessGroupId }} intervals={intervals} plans={g.plans} currency={currency} />
    </div>
  );
}

/** The subscriptions that keep billing for a group that is free (or whose plans are stopped): cancel them in Stripe. */
function ChargingSubscriptions({ groupId }: { groupId: string }) {
  const { t } = useLingui();
  const charging = useQuery({ queryKey: commerceKeys.groupSubscriptions(groupId), queryFn: () => commerce.groupSubscriptions({ accessGroupId: groupId }), retry: false });
  if (!charging.data?.items.length) return null;
  return (
    <ul className="space-y-1 text-meta text-muted-foreground">
      {charging.data.items.map((s) => (
        <li key={s.subscriptionId} className="flex flex-wrap items-center gap-x-2">
          <span className="break-words">{s.member.displayName ?? s.member.email ?? s.subscriptionId}</span>
          <span>· {subscriptionStatusLabel(s.status)}</span>
          {s.currentPeriodEnd && (
            <span>
              · <Trans>Renews on {formatDate(new Date(s.currentPeriodEnd))}</Trans>
            </span>
          )}
          <a href={s.stripeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
            {t`Cancel in Stripe`} <ExternalLink className="size-3 shrink-0" />
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Subscriptions on this community's plans, with importing the ones that already exist in Stripe. */
function SubscriptionsSection() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const filter = { ...(status ? { status } : {}), limit: LIMIT, offset };
  const subs = useQuery({ queryKey: commerceKeys.subscriptions(filter), queryFn: () => commerce.subscriptions(filter), retry: false, placeholderData: keepPreviousData });
  const [imported, setImported] = useState<{ checked: number; imported: number; unmatched: number } | null>(null);
  const importSubs = useMutation({
    mutationFn: () => commerce.importSubscriptions(),
    onSuccess: (r) => {
      setImported(r);
      void queryClient.invalidateQueries({ queryKey: commerceKeys.all });
    },
    onError: (e) => toast({ message: e.message }),
  });
  const total = subs.data?.total ?? 0;
  return (
    <Section
      title={t`Subscriptions`}
      description={t`Subscriptions to group and course plans. Members cancel or change their card in the Stripe customer portal from their settings.`}
      action={
        <Button variant="outline" size="sm" disabled={importSubs.isPending} onClick={() => importSubs.mutate()}>
          <Trans>Import existing Stripe subscriptions</Trans>
        </Button>
      }
    >
      {imported && <ImportResult result={imported} />}
      <p className="text-meta text-muted-foreground">
        <Trans>Importing reads every Stripe subscription on these plans (including adopted price ids) and gives access to members whose verified email matches.</Trans>
      </p>
      <select
        className={cn(selectClass, "w-auto max-w-full")}
        aria-label={t`Status`}
        value={status}
        onChange={(e) => {
          setStatus(e.target.value);
          setOffset(0);
        }}
      >
        <option value="">{t`All statuses`}</option>
        {SUBSCRIPTION_STATUSES.map((s) => (
          <option key={s} value={s}>
            {subscriptionStatusLabel(s)}
          </option>
        ))}
      </select>
      {!subs.data ? (
        <QueryState query={subs} skeleton={<Skeleton className="h-40 rounded-xl" />} />
      ) : subs.data.items.length === 0 ? (
        <EmptyState icon={Ticket} title={t`No subscriptions yet`} noAction="Subscriptions start when a member pays" />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                {SUB_HEADERS.map((h, i) => (
                  <th key={i} className="px-3 py-2 font-medium whitespace-nowrap">
                    {h ? i18n._(h) : "Stripe"}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {subs.data.items.map((s) => (
                <SubscriptionRow key={s.subscriptionId} s={s} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > LIMIT && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">
            <Plural value={total} one="# subscription" other="# subscriptions" />
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>
              <Trans>Previous</Trans>
            </Button>
            <Button variant="outline" size="sm" disabled={offset + LIMIT >= total} onClick={() => setOffset(offset + LIMIT)}>
              <Trans>Next</Trans>
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function ImportResult({ result }: { result: { checked: number; imported: number; unmatched: number } }) {
  const { checked, imported, unmatched } = result;
  return (
    <p role="status" className="rounded-lg bg-muted/50 p-3 text-sm">
      <Trans>
        Checked {checked} subscriptions: {imported} imported, {unmatched} with no member whose verified email matches.
      </Trans>
    </p>
  );
}

function SubscriptionRow({ s }: { s: AdminSubscription }) {

  const date = s.currentPeriodEnd ? formatDate(new Date(s.currentPeriodEnd)) : null;
  const grace = s.graceEndsAt ? formatDate(new Date(s.graceEndsAt)) : null;
  return (
    <tr className="align-top">
      <td className="px-3 py-2">
        <div>{s.member.displayName ?? s.member.email ?? "—"}</div>
        {s.member.displayName && s.member.email && <div className="text-meta text-muted-foreground">{s.member.email}</div>}
      </td>
      <td className="max-w-[220px] px-3 py-2 break-words">{s.targets.map((x) => x.name).join(", ") || "—"}</td>
      <td className="px-3 py-2 whitespace-nowrap">
        {s.priceDisplay ? planPrice(s.priceDisplay, s.interval) : s.interval ? INTERVAL_LABELS[s.interval] : "—"}
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-1">
          <Badge tone={subscriptionStatusTone(s.status)}>{subscriptionStatusLabel(s.status)}</Badge>
          {!s.livemode && (
            <Badge>
              <Trans context="Stripe mode">Test</Trans>
            </Badge>
          )}
        </div>
        {!s.entitled && s.status !== "canceled" && (
          <div className="mt-1 text-meta text-muted-foreground">
            <Trans>No access</Trans>
          </div>
        )}
      </td>
      <td className="px-3 py-2 text-meta">
        {date && (
          <div className="whitespace-nowrap">
            {s.status === "canceled" ? <Trans>Ended on {date}</Trans> : s.cancelAtPeriodEnd ? <Trans>Ends on {date}</Trans> : <Trans>Renews on {date}</Trans>}
          </div>
        )}
        {grace && (s.status === "past_due" || s.status === "unpaid") && (
          <div className="whitespace-nowrap text-destructive">
            <Trans>Grace period ends {grace}</Trans>
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        <a href={s.stripeUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 whitespace-nowrap text-primary hover:underline">
          <Trans>View</Trans> <ExternalLink className="size-3 shrink-0" />
        </a>
      </td>
    </tr>
  );
}
