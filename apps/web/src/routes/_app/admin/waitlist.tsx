import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Download, Hourglass, MailPlus, RotateCw, Send, Trash2 } from "lucide-react";
import { useDeferredValue, useState, type FormEvent } from "react";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatNumber, WAITLIST_REFERRAL_BOOST, WAITLIST_STATUSES, type Client, type LaunchMode, type WaitlistStatus, formatDate } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass, selectClass } from "@/components/ui/input";
import { EmptyState, ErrorState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { downloadCsv } from "@/lib/courses";
import { cn } from "@/lib/utils";
import { foundViaLabelOf, siteKeys, WAITLIST_STATUS_LABELS, WAITLIST_STATUS_TONES } from "@/lib/waitlist";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/waitlist")({ component: WaitlistPage });

type WaitlistEntry = Awaited<ReturnType<Client["waitlist"]["list"]>>["items"][number];
type Order = "position" | "date";

const LIMIT = 50;
/** The most entries one invite or remove call takes (the contract's limit). */
const MAX_BATCH = 500;
const day = (d: Date | string | null) => (d ? formatDate(new Date(d), {}) : "—");

/**
 * Admin: the site waitlist. Counts and the top referrers, the launch mode (open or waitlist), a filterable list with bulk
 * invite and remove, a new confirmation email for pending entries, "invite the top N in line" and a CSV export.
 */
function WaitlistPage() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const [status, setStatus] = useState<WaitlistStatus | "">("");
  const [order, setOrder] = useState<Order>("position");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const filter = { ...(query ? { q: query } : {}), ...(status ? { status } : {}), order, limit: LIMIT, offset };
  const list = useQuery({ ...orpc.waitlist.list.queryOptions({ input: filter }), retry: false, placeholderData: keepPreviousData });
  const stats = useQuery({ ...orpc.waitlist.stats.queryOptions(), retry: false });

  /** A new filter or page starts with nothing selected, so a bulk action only ever touches rows on screen. */
  const refilter = (apply: () => void) => {
    apply();
    setOffset(0);
    setSelected(new Set());
  };
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.waitlist.key() });

  const exportCsv = useMutation({
    mutationFn: () => client.waitlist.exportCsv(status ? { status } : {}),
    onSuccess: (r) => downloadCsv(`waitlist-${new Date().toISOString().slice(0, 10)}.csv`, r.csv),
    onError: (e) => toast({ message: e.message }),
  });
  const invite = useMutation({
    mutationFn: (input: { ids: string[] } | { topN: number }) => client.waitlist.invite(input),
    onSuccess: (r) => {
      const invited = plural(r.invited, { one: "# person invited", other: "# people invited" });
      const skipped = plural(r.skipped, { one: "# skipped (not confirmed or already invited)", other: "# skipped (not confirmed or already invited)" });
      toast({ message: r.skipped ? t`${invited}, ${skipped}` : invited });
      setSelected(new Set());
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });
  const remove = useMutation({
    mutationFn: (ids: string[]) => client.waitlist.remove({ ids }),
    onSuccess: (r) => {
      toast({ message: plural(r.removed, { one: "# entry removed", other: "# entries removed" }) });
      setSelected(new Set());
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });
  const resend = useMutation({
    mutationFn: (id: string) => client.waitlist.resendConfirmation({ id }),
    onSuccess: () => toast({ message: t`Confirmation email sent` }),
    onError: (e) => toast({ message: e.message }),
  });

  const items = list.data?.items ?? [];
  const total = list.data?.total ?? 0;
  const ids = [...selected];
  const allOnPage = items.length > 0 && items.every((e) => selected.has(e.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const toggleAll = () => setSelected(allOnPage ? new Set() : new Set(items.map((e) => e.id)));
  const confirmRemove = async () => {
    const count = ids.length;
    const yes = await askToConfirm({
      title: plural(count, { one: "Remove # entry from the waitlist?", other: "Remove # entries from the waitlist?" }),
      description: plural(count, { one: "An unused invitation stops working.", other: "Their unused invitations stop working." }),
      action: t`Remove`,
    });
    if (yes) remove.mutate(ids);
  };
  const confirmInvite = async () => {
    const count = ids.length;
    const yes = await askToConfirm({
      title: plural(count, { one: "Invite # person?", other: "Invite # people?" }),
      description: plural(count, { one: "They get an invitation email with a sign-up link for their email address.", other: "Each gets an invitation email with a sign-up link for their email address." }),
      action: t`Send invitations`,
      tone: "default",
    });
    if (yes) invite.mutate({ ids });
  };

  if (stats.error && list.error) return <ErrorState error={stats.error} onRetry={() => (stats.refetch(), list.refetch())} />;

  const s = stats.data;
  const cards = [
    { key: "total", label: t`Total`, value: s && formatNumber(s.total) },
    { key: "pending", label: i18n._(WAITLIST_STATUS_LABELS.pending), value: s && formatNumber(s.pending) },
    { key: "confirmed", label: t`Confirmed, waiting`, value: s && formatNumber(s.confirmed) },
    { key: "invited", label: i18n._(WAITLIST_STATUS_LABELS.invited), value: s && formatNumber(s.invited) },
    { key: "joined", label: i18n._(WAITLIST_STATUS_LABELS.joined), value: s && formatNumber(s.joined) },
    { key: "conversion", label: t`Invited who joined`, value: s && formatNumber(s.conversion, { style: "percent", maximumFractionDigits: 1 }) },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Waitlist</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            While the site is in waitlist mode, new accounts need an invitation. Visitors join the list from the home page or the sign-in page and confirm by email; each confirmed referral moves the
            person who shared their link up {WAITLIST_REFERRAL_BOOST} places. Invitations are single-use sign-up links bound to the person's email.
          </Trans>
        </p>
      </div>

      <LaunchModeCard mode={s?.launchMode} waiting={s ? s.confirmed + s.invited : 0} />

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {cards.map((c) => (
          <div key={c.key} className="rounded-xl border p-4">
            <dt className="text-meta text-muted-foreground">{c.label}</dt>
            <dd className="mt-1 text-title tabular-nums">{c.value ?? <Skeleton className="h-7 w-12" />}</dd>
          </div>
        ))}
      </dl>

      {s && s.topReferrers.length > 0 && (
        <section className="space-y-2 rounded-xl border p-4" aria-labelledby="top-referrers">
          <h2 id="top-referrers" className="text-sm font-semibold">
            <Trans>Top referrers</Trans>
          </h2>
          <ol className="space-y-1 text-sm">
            {s.topReferrers.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3">
                <span className="min-w-0 break-all">{r.email}</span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  <Plural value={r.referrals} one="# referral" other="# referrals" />
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label={t`Search by email or name`}
          placeholder={t`Search by email or name`}
          className={cn(inputClass, "h-9 w-full sm:w-64")}
          value={q}
          onChange={(e) => refilter(() => setQ(e.target.value))}
        />
        <select aria-label={t`Status`} className={cn(selectClass, "w-auto max-w-full")} value={status} onChange={(e) => refilter(() => setStatus(e.target.value as WaitlistStatus | ""))}>
          <option value="">{t`All statuses`}</option>
          {WAITLIST_STATUSES.map((st) => (
            <option key={st} value={st}>
              {i18n._(WAITLIST_STATUS_LABELS[st])}
            </option>
          ))}
        </select>
        <select aria-label={t`Order`} className={cn(selectClass, "w-auto max-w-full")} value={order} onChange={(e) => refilter(() => setOrder(e.target.value as Order))}>
          <option value="position">{t`Place in line`}</option>
          <option value="date">{t`Newest first`}</option>
        </select>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <InviteTopN pending={invite.isPending} onInvite={(topN) => invite.mutate({ topN })} />
          <Button variant="outline" size="sm" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download /> <Trans>Export CSV</Trans>
          </Button>
        </div>
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2 text-sm" role="region" aria-label={t`Selected entries`}>
          <span className="font-medium">
            <Plural value={selected.size} one="# selected" other="# selected" />
          </span>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            <Button size="sm" disabled={invite.isPending || ids.length > MAX_BATCH} onClick={confirmInvite}>
              <Send /> <Trans>Invite selected</Trans>
            </Button>
            <Button variant="outline" size="sm" className="text-destructive" disabled={remove.isPending || ids.length > MAX_BATCH} onClick={confirmRemove}>
              <Trash2 /> <Trans>Remove selected</Trans>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              <Trans>Clear selection</Trans>
            </Button>
          </div>
        </div>
      )}

      {!list.data ? (
        <QueryState query={list} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={Hourglass}
          title={query || status ? t`No one matches` : t`No one on the waitlist yet`}
          description={query || status ? undefined : t`Put the site in waitlist mode and share the home page; people who join show up here.`}
          noAction="Search and filters are on this page"
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[1320px] text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                <th className="w-8 px-3 py-2">
                  <input type="checkbox" aria-label={t`Select all on this page`} className="size-4 accent-primary" checked={allOnPage} onChange={toggleAll} />
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Place</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Person</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Status</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Browser</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Referrals</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Source</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Heard via</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Goal</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Joined the list</Trans>
                </th>
                <th className="px-3 py-2">
                  <span className="sr-only">
                    <Trans>Actions</Trans>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {items.map((e) => (
                <EntryRow
                  key={e.id}
                  entry={e}
                  selected={selected.has(e.id)}
                  onToggle={() => toggle(e.id)}
                  resending={resend.isPending && resend.variables === e.id}
                  onResend={() => resend.mutate(e.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">
            <Plural value={total} one="# entry" other="# entries" />
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => (setOffset(Math.max(0, offset - LIMIT)), setSelected(new Set()))}>
              <Trans>Previous</Trans>
            </Button>
            <Button variant="outline" size="sm" disabled={offset + LIMIT >= total} onClick={() => (setOffset(offset + LIMIT), setSelected(new Set()))}>
              <Trans>Next</Trans>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function EntryRow({ entry: e, selected, onToggle, resending, onResend }: { entry: WaitlistEntry; selected: boolean; onToggle: () => void; resending: boolean; onResend: () => void }) {
  const { t, i18n } = useLingui();
  const email = e.email;
  const sourceText = Object.entries(e.source)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  const sourceLabel = e.source.utm_source ?? hostOf(e.source.referrer) ?? null;
  const heard = foundViaLabelOf(e.foundVia);
  const heardText = heard ? i18n._(heard) : e.foundVia;
  return (
    <tr className="align-top">
      <td className="px-3 py-2">
        <input type="checkbox" aria-label={t`Select ${email}`} className="size-4 accent-primary" checked={selected} onChange={onToggle} disabled={e.status === "removed"} />
      </td>
      <td className="px-3 py-2 tabular-nums">{e.position != null ? formatNumber(e.position) : "—"}</td>
      <td className="max-w-[320px] px-3 py-2">
        <div className="break-all">{e.email}</div>
        {e.name && <div className="text-meta text-muted-foreground">{e.name}</div>}
        {e.newsletter && (
          <div className="text-meta text-muted-foreground">
            <Trans>Wants the newsletter</Trans>
          </div>
        )}
      </td>
      <td className="px-3 py-2">
        <Badge tone={WAITLIST_STATUS_TONES[e.status]}>{i18n._(WAITLIST_STATUS_LABELS[e.status])}</Badge>
      </td>
      <td className="min-w-[220px] max-w-[260px] px-3 py-2 text-meta text-muted-foreground">
        {e.client ? (
          <>
            <div>{[e.client.city, e.client.region, e.client.country].filter(Boolean).join(", ")}</div>
            <div>{e.client.timezone ?? e.client.ipTimezone}</div>
            <div className="break-all">{e.client.ip}</div>
            <div className="line-clamp-1 break-all" title={e.client.acceptLanguage}>
              {e.client.acceptLanguage}
            </div>
            <div className="line-clamp-2 break-all" title={e.client.userAgent}>
              {e.client.userAgent}
            </div>
            <div className="line-clamp-1 break-all" title={e.client.referer}>
              {e.client.referer}
            </div>
          </>
        ) : (
          "—"
        )}
      </td>
      <td className="px-3 py-2 tabular-nums">
        {formatNumber(e.referrals)}
        {e.referredBy && (
          <div className="max-w-[200px] text-meta break-all text-muted-foreground">
            <Trans>via {e.referredBy.email}</Trans>
          </div>
        )}
      </td>
      <td className="max-w-[200px] px-3 py-2 break-all text-muted-foreground" title={sourceText || undefined}>
        {sourceLabel ?? (e.referredBy ? <Trans>Referral</Trans> : <Trans>Direct</Trans>)}
        {e.source.utm_campaign && <div className="text-meta">{e.source.utm_campaign}</div>}
      </td>
      <td className="max-w-[220px] px-3 py-2">
        {heardText ? (
          <div>
            {heardText}
            {e.foundVia === "other" && e.foundViaOther ? <span className="text-muted-foreground"> ({e.foundViaOther})</span> : null}
          </div>
        ) : (
          "—"
        )}
      </td>
      <td className="max-w-[240px] px-3 py-2">
        {e.goal ? (
          <div className="line-clamp-3" title={e.goal}>
            {e.goal}
          </div>
        ) : (
          "—"
        )}
      </td>
      <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{day(e.createdAt)}</td>
      <td className="px-3 py-2 text-right">
        {e.status === "pending" && (
          <Button variant="ghost" size="sm" disabled={resending} onClick={onResend}>
            <RotateCw /> <Trans>Resend confirmation</Trans>
          </Button>
        )}
      </td>
    </tr>
  );
}

const hostOf = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Invite the first N confirmed people in line (by place, referrals counted). */
function InviteTopN({ pending, onInvite }: { pending: boolean; onInvite: (topN: number) => void }) {
  const { t } = useLingui();
  const [value, setValue] = useState("10");
  const n = Number(value);
  const valid = /^\d+$/.test(value) && n >= 1 && n <= MAX_BATCH;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const title = plural(n, { one: "Invite the next confirmed person in line?", other: "Invite the next # confirmed people in line?" });
    if (await askToConfirm({ title, action: t`Send invitations`, tone: "default" })) onInvite(n);
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2 text-sm whitespace-nowrap">
        <Trans>Invite top</Trans>
        <input
          type="number"
          min={1}
          max={MAX_BATCH}
          aria-label={t`How many people to invite`}
          className={cn(inputClass, "h-8 w-20")}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={!valid || undefined}
        />
      </label>
      <Button type="submit" variant="outline" size="sm" disabled={pending || !valid}>
        <MailPlus /> <Trans>Invite</Trans>
      </Button>
    </form>
  );
}

/** The launch mode with a confirmed switch; opening the site can email everyone still waiting that they can sign up now. */
function LaunchModeCard({ mode, waiting }: { mode: LaunchMode | undefined; waiting: number }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [notifyRemaining, setNotifyRemaining] = useState(false);
  const next: LaunchMode = mode === "waitlist" ? "open" : "waitlist";
  const change = useMutation({
    mutationFn: () => client.waitlist.setLaunchMode({ mode: next, ...(next === "open" ? { notifyRemaining } : {}) }),
    onSuccess: (r) => {
      toast({
        message:
          r.mode === "open"
            ? r.notified > 0
              ? plural(r.notified, { one: "The site is open. # person was told they can sign up now.", other: "The site is open. # people were told they can sign up now." })
              : t`The site is open: anyone can sign up.`
            : t`The site is in waitlist mode: new accounts need an invitation.`,
      });
      setOpen(false);
      setNotifyRemaining(false);
      void queryClient.invalidateQueries({ queryKey: orpc.waitlist.key() });
      void queryClient.invalidateQueries({ queryKey: orpc.settings.key() });
      void queryClient.invalidateQueries({ queryKey: siteKeys.info });
    },
    onError: (e) => toast({ message: e.message }),
  });
  const close = (next: boolean) => {
    if (!next) {
      setNotifyRemaining(false);
      change.reset();
    }
    setOpen(next);
  };
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4 sm:p-5" aria-labelledby="launch-mode">
      <div className="min-w-0 space-y-1">
        <h2 id="launch-mode" className="text-h2 font-semibold">
          <Trans>Launch mode</Trans>
        </h2>
        <div className="text-sm text-muted-foreground">
          {mode === undefined ? (
            <Skeleton className="h-5 w-64" />
          ) : mode === "waitlist" ? (
            <Trans>Waitlist: new accounts need a waitlist invitation. Existing members can always sign in.</Trans>
          ) : (
            <Trans>Open: anyone can sign up.</Trans>
          )}
        </div>
      </div>
      <Button variant={mode === "waitlist" ? "default" : "outline"} disabled={mode === undefined} onClick={() => setOpen(true)}>
        {mode === "waitlist" ? <Trans>Open sign-ups</Trans> : <Trans>Switch to waitlist</Trans>}
      </Button>
      <Dialog
        open={open}
        onOpenChange={close}
        title={next === "open" ? t`Open sign-ups?` : t`Switch to waitlist mode?`}
        description={
          next === "open"
            ? t`Anyone will be able to create an account. Invitations already sent keep working.`
            : t`New accounts will need a waitlist invitation; visitors can join the waitlist instead. Existing members are not affected.`
        }
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            change.mutate();
          }}
        >
          {next === "open" && (
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" className="mt-1 size-4 accent-primary" checked={notifyRemaining} onChange={(e) => setNotifyRemaining(e.target.checked)} />
              <span>
                <Trans>Email everyone still waiting that they can sign up now</Trans>
                <span className="block text-meta text-muted-foreground">
                  <Plural value={waiting} one="# confirmed or invited person hasn't joined yet." other="# confirmed or invited people haven't joined yet." />
                </span>
              </span>
            </label>
          )}
          {change.error && <p className="text-sm text-destructive">{change.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => close(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={change.isPending}>
              {next === "open" ? <Trans>Open sign-ups</Trans> : <Trans>Switch to waitlist</Trans>}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
