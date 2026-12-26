import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { BellOff, Download, MailCheck, Plus, Trash2, Upload } from "lucide-react";
import { useDeferredValue, useEffect, useState, type FormEvent } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatNumber, formatDate } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass, selectClass } from "@/components/ui/input";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { isModuleMissing } from "@/lib/commerce";
import { downloadCsv } from "@/lib/courses";
import {
  newsletter,
  newsletterKeys,
  SUBSCRIBER_SOURCE_LABELS,
  SUBSCRIBER_STATUS_LABELS,
  SUBSCRIBER_STATUS_TONES,
  SUBSCRIBER_STATUSES,
  type ImportResult,
  type Subscriber,
  type SubscriberStatus,
} from "@/lib/newsletter";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/subscribers")({ component: SubscribersPage });

const LIMIT = 50;
/** Admin: the mailing list. Counts, a searchable list, CSV export and import, adding and removing people, and the sending settings. */
function SubscribersPage() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const query = useDeferredValue(q.trim());
  const [status, setStatus] = useState<SubscriberStatus | "">("");
  const [offset, setOffset] = useState(0);
  const [dialog, setDialog] = useState<"import" | "add" | null>(null);
  const filter = { ...(query ? { q: query } : {}), ...(status ? { status } : {}), limit: LIMIT, offset };
  const list = useQuery({ queryKey: newsletterKeys.subscribers(filter), queryFn: () => newsletter.listSubscribers(filter), retry: false, placeholderData: keepPreviousData });
  const counts = useQuery({ queryKey: newsletterKeys.counts, queryFn: () => newsletter.subscriberCounts(), retry: false });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: newsletterKeys.all });
  const exportCsv = useMutation({
    mutationFn: () => newsletter.exportSubscribers(status ? { status } : {}),
    onSuccess: (r) => downloadCsv(`subscribers-${new Date().toISOString().slice(0, 10)}.csv`, r.csv),
    onError: (e) => toast({ message: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => newsletter.removeSubscriber({ id }),
    onSuccess: () => {
      toast({ message: t`Subscriber unsubscribed` });
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });

  const erase = useMutation({
    mutationFn: (id: string) => newsletter.eraseSubscriber({ id }),
    onSuccess: () => {
      toast({ message: t`Subscriber erased` });
      void invalidate();
    },
    onError: (e) => toast({ message: e.message }),
  });

  if (list.error && isModuleMissing(list.error)) return <EmptyState icon={MailCheck} title={t`The newsletter isn't enabled on this deployment`} noAction="Only the operator can install a module" />;

  const total = list.data?.total ?? 0;
  const c = counts.data;
  const confirmRemove = async (s: Subscriber) => {
    const email = s.email;
    if (await askToConfirm({ title: t`Stop sending to ${email}?`, description: t`It stays on file as unsubscribed so it is never added back.`, action: t`Stop sending` })) remove.mutate(s.id);
  };

  const confirmErase = async (s: Subscriber) => {
    if (await askToConfirm({ title: t`Erase this address and its history?`, description: t`Only a fingerprint is kept so it is not added back automatically.`, action: t`Erase address` })) erase.mutate(s.id);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Subscribers</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            People on the community newsletter. Visitors confirm by email before they count; members and buyers are added when they join or buy. Broadcasts go to confirmed subscribers only.
          </Trans>
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["confirmed", "pending", "unsubscribed", "total"] as const).map((key) => (
          <div key={key} className="rounded-xl border p-4">
            <dt className="text-meta text-muted-foreground">{key === "total" ? t`Total` : i18n._(SUBSCRIBER_STATUS_LABELS[key])}</dt>
            <dd className="mt-1 text-title tabular-nums">{c ? formatNumber(c[key]) : <Skeleton className="h-7 w-12" />}</dd>
          </div>
        ))}
      </dl>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label={t`Search by email`}
          placeholder={t`Search by email`}
          className={cn(inputClass, "h-9 w-full sm:w-64")}
          value={q}
          onChange={(e) => (setQ(e.target.value), setOffset(0))}
        />
        <select aria-label={t`Status`} className={cn(selectClass, "w-auto max-w-full")} value={status} onChange={(e) => (setStatus(e.target.value as SubscriberStatus | ""), setOffset(0))}>
          <option value="">{t`All statuses`}</option>
          {SUBSCRIBER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {i18n._(SUBSCRIBER_STATUS_LABELS[s])}
            </option>
          ))}
        </select>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" size="sm" disabled={exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download /> <Trans>Export CSV</Trans>
          </Button>
          <Button variant="outline" size="sm" onClick={() => setDialog("import")}>
            <Upload /> <Trans>Import CSV</Trans>
          </Button>
          <Button size="sm" onClick={() => setDialog("add")}>
            <Plus /> <Trans>Add subscriber</Trans>
          </Button>
        </div>
      </div>

      {!list.data ? (
        <QueryState query={list} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : list.data.items.length === 0 ? (
        <EmptyState
          icon={MailCheck}
          title={query || status ? t`No subscribers match` : t`No subscribers yet`}
          description={query || status ? undefined : t`Share the subscribe page, or import a list of people who agreed to hear from you.`}
          noAction="Search, filters and import are on this page"
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">
                  <Trans>Email</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Status</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Source</Trans>
                </th>
                <th className="px-3 py-2 font-medium whitespace-nowrap">
                  <Trans>Added</Trans>
                </th>
                <th className="px-3 py-2">
                  <span className="sr-only">
                    <Trans>Actions</Trans>
                  </span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {list.data.items.map((s) => (
                <tr key={s.id} className="align-top">
                  <td className="max-w-[320px] px-3 py-2 break-all">{s.email}</td>
                  <td className="px-3 py-2">
                    <Badge tone={SUBSCRIBER_STATUS_TONES[s.status]}>{i18n._(SUBSCRIBER_STATUS_LABELS[s.status])}</Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{i18n._(SUBSCRIBER_SOURCE_LABELS[s.source])}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{formatDate(new Date(s.createdAt), {})}</td>
                  <td className="px-3 py-2 text-right">
                    <Button variant="ghost" size="sm" className="text-destructive" disabled={remove.isPending && remove.variables === s.id} onClick={() => confirmRemove(s)}>
                      <BellOff /> <Trans>Unsubscribe</Trans>
                    </Button>
                    <Button variant="ghost" size="sm" className="text-destructive" disabled={erase.isPending && erase.variables === s.id} onClick={() => confirmErase(s)}>
                      <Trash2 /> <Trans>Erase</Trans>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">
            <Plural value={total} one="# subscriber" other="# subscribers" />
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

      <SendingSettings />

      <ImportDialog open={dialog === "import"} onOpenChange={(open) => setDialog(open ? "import" : null)} onDone={invalidate} />
      <AddDialog open={dialog === "add"} onOpenChange={(open) => setDialog(open ? "add" : null)} onDone={invalidate} />
    </div>
  );
}

/** The footer postal address (CAN-SPAM; sending waits for it) and the send rate. */
function SendingSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: newsletterKeys.settings, queryFn: () => newsletter.getSettings(), retry: false });
  const [address, setAddress] = useState("");
  const [rate, setRate] = useState("");
  useEffect(() => {
    if (!settings.data) return;
    setAddress(settings.data.postalAddress);
    setRate(String(settings.data.sendRatePerMinute));
  }, [settings.data]);
  const save = useMutation({
    mutationFn: () => newsletter.updateSettings({ postalAddress: address.trim(), sendRatePerMinute: Number(rate) }),
    onSuccess: (data) => {
      queryClient.setQueryData(newsletterKeys.settings, data);
      toast({ message: t`Newsletter settings saved` });
    },
    onError: (e) => toast({ message: e.message }),
  });
  const rateValid = /^\d+$/.test(rate) && Number(rate) >= 1 && Number(rate) <= 10_000;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (rateValid) save.mutate();
  };
  return (
    <section className="space-y-4 rounded-xl border p-5" aria-labelledby="newsletter-settings">
      <h2 id="newsletter-settings" className="text-h2 font-semibold">
        <Trans>Sending settings</Trans>
      </h2>
      {!settings.data ? (
        <QueryState compact query={settings} skeleton={<Skeleton className="h-32 rounded-xl" />} />
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium">
              <Trans>Postal address</Trans>
            </span>
            <textarea rows={3} className={inputClass} value={address} maxLength={500} onChange={(e) => setAddress(e.target.value)} />
            <span className="block text-meta text-muted-foreground">
              <Trans>Shown in the footer of every newsletter, as anti-spam laws such as CAN-SPAM require. Broadcasts can't be sent until it is set.</Trans>
            </span>
            {!settings.data.postalAddress && (
              <span className="block text-meta text-destructive">
                <Trans>Add a postal address before sending your first broadcast.</Trans>
              </span>
            )}
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium">
              <Trans>Emails per minute</Trans>
            </span>
            <input type="number" min={1} max={10_000} className={cn(inputClass, "w-32")} value={rate} onChange={(e) => setRate(e.target.value)} aria-invalid={!rateValid || undefined} />
            <span className="block text-meta text-muted-foreground">
              <Trans>How fast broadcasts go out, across all of them. Keep it within your email provider's limits.</Trans>
            </span>
          </label>
          <Button type="submit" disabled={save.isPending || !rateValid}>
            <Trans>Save</Trans>
          </Button>
        </form>
      )}
    </section>
  );
}

/** The attestation every import or manual add needs: the list is for people who agreed to it. */
function ConsentCheckbox({ checked, onChange, single = false }: { checked: boolean; onChange: (checked: boolean) => void; single?: boolean }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" required className="mt-1 size-4 accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {single ? (
          <Trans>I confirm that this person agreed to receive emails from this community.</Trans>
        ) : (
          <Trans>I confirm that everyone on this list agreed to receive emails from this community.</Trans>
        )}
        <span className="block text-meta text-muted-foreground">
          <Trans>They are added as confirmed subscribers without a confirmation email. Addresses that unsubscribed or bounced are skipped.</Trans>
        </span>
      </span>
    </label>
  );
}

function ImportDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const { t } = useLingui();
  const [csv, setCsv] = useState("");
  const [consent, setConsent] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const run = useMutation({
    mutationFn: () => newsletter.importSubscribers({ csv, consentAttested: true }),
    onSuccess: (r) => {
      setResult(r);
      onDone();
    },
  });
  const close = (next: boolean) => {
    if (!next) {
      setCsv("");
      setConsent(false);
      setResult(null);
      run.reset();
    }
    onOpenChange(next);
  };
  const readFile = async (file: File | undefined) => {
    if (file) setCsv(await file.text());
  };
  return (
    <Dialog open={open} onOpenChange={close} title={t`Import subscribers`} description={t`A CSV file with an email column, or one address per line.`}>
      {result ? (
        <div className="space-y-4">
          <ul className="space-y-1 text-sm">
            <li>
              <Plural value={result.added} one="# added" other="# added" />
            </li>
            <li>
              <Plural value={result.alreadySubscribed} one="# already subscribed" other="# already subscribed" />
            </li>
            <li>
              <Plural value={result.skipped} one="# skipped (unsubscribed or suppressed)" other="# skipped (unsubscribed or suppressed)" />
            </li>
            <li>
              <Plural value={result.invalid} one="# not a valid email address" other="# not valid email addresses" />
            </li>
          </ul>
          <div className="flex justify-end">
            <Button onClick={() => close(false)}>
              <Trans>Done</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (consent && csv.trim()) run.mutate();
          }}
        >
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium">
              <Trans>CSV file</Trans>
            </span>
            <input type="file" accept=".csv,text/csv,text/plain" className="block w-full text-sm" onChange={(e) => void readFile(e.target.files?.[0])} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="block font-medium">
              <Trans>Or paste addresses</Trans>
            </span>
            <textarea rows={6} className={cn(inputClass, "font-mono text-meta")} placeholder={"email\nada@example.com"} value={csv} onChange={(e) => setCsv(e.target.value)} />
          </label>
          <ConsentCheckbox checked={consent} onChange={setConsent} />
          {run.error && <p className="text-sm text-destructive">{run.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => close(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!consent || !csv.trim() || run.isPending}>
              <Trans>Import</Trans>
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function AddDialog({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const { t } = useLingui();
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState(false);
  const close = (next: boolean) => {
    if (!next) {
      setEmail("");
      setConsent(false);
      add.reset();
    }
    onOpenChange(next);
  };
  const add = useMutation({
    mutationFn: () => newsletter.addSubscriber({ email: email.trim(), consentAttested: true }),
    onSuccess: (r) => {
      const address = email.trim();
      toast({
        message:
          r.result === "added"
            ? t`${address} added`
            : r.result === "already_subscribed"
              ? t`${address} is already subscribed`
              : t`${address} was skipped because it unsubscribed or can't receive email`,
      });
      onDone();
      close(false);
    },
  });
  return (
    <Dialog open={open} onOpenChange={close} title={t`Add a subscriber`}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (consent && email.trim()) add.mutate();
        }}
      >
        <label className="block space-y-1.5 text-sm">
          <span className="block font-medium">
            <Trans>Email</Trans>
          </span>
          <input type="email" required autoComplete="off" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <ConsentCheckbox single checked={consent} onChange={setConsent} />
        {add.error && <p className="text-sm text-destructive">{add.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => close(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={!consent || !email.trim() || add.isPending}>
            <Trans>Add</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
