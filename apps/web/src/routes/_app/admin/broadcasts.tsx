import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, CalendarClock, Eye, Megaphone, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatNumber, formatDateTime } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass, selectClass } from "@/components/ui/input";
import { EmptyState, PageSkeleton, Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { toLocalInput } from "@/lib/posts";
import { fromWallInput } from "@/lib/wall-input";
import { isModuleMissing } from "@/lib/commerce";
import {
  BROADCAST_STATUS_LABELS,
  BROADCAST_STATUS_TONES,
  newsletter,
  newsletterKeys,
  type Audience,
  type AudienceOptions,
  type Broadcast,
  type BroadcastStats,
} from "@/lib/newsletter";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/broadcasts")({
  validateSearch: (search: Record<string, unknown>): { id?: string } => (typeof search.id === "string" && search.id ? { id: search.id } : {}),
  component: BroadcastsPage,
});

const POLL_MS = 3000;
const NEW = "new";

/** Admin: newsletter broadcasts. The list, the composer for drafts and scheduled ones, and delivery stats once sending starts. */
function BroadcastsPage() {
  const { id } = Route.useSearch();
  if (!id) return <BroadcastList />;
  if (id === NEW) return <Composer broadcast={null} />;
  return <BroadcastDetail id={id} />;
}

const when = (d: Date | string | null) => (d ? formatDateTime(new Date(d), { dateStyle: "medium", timeStyle: "short" }) : null);

/** "All confirmed subscribers", "Members", "Bought: Course name", "Has not bought: Group name". */
function useAudienceLabel() {
  const { t } = useLingui();
  const options = useQuery({ queryKey: newsletterKeys.audiences, queryFn: () => newsletter.audienceOptions(), retry: false, staleTime: 60_000 });
  return (a: Audience) => {
    if (a.kind === "all") return t`All confirmed subscribers`;
    if (a.kind === "members") return t`Community members`;
    const list = a.subjectType === "course" ? options.data?.courses : options.data?.groups;
    const name = list?.find((o) => o.id === a.subjectId)?.name ?? "…";
    return a.kind === "buyers" ? t`Bought ${name}` : t`Has not bought ${name}`;
  };
}

function BroadcastList() {
  const { t, i18n } = useLingui();
  const audienceLabel = useAudienceLabel();
  const list = useQuery({
    queryKey: newsletterKeys.broadcasts,
    queryFn: () => newsletter.listBroadcasts(),
    retry: false,
    refetchInterval: (q) => (q.state.data?.items.some((b) => b.status === "sending") ? POLL_MS : false),
  });
  if (list.error && isModuleMissing(list.error)) return <EmptyState icon={Megaphone} title={t`The newsletter isn't enabled on this deployment`} noAction="Only the operator can install a module" />;
  const newButton = (
    <Button nativeButton={false} render={<Link to="/admin/broadcasts" search={{ id: NEW }} />}>
      <Plus /> <Trans>New broadcast</Trans>
    </Button>
  );
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-title">
            <Trans>Broadcasts</Trans>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <Trans>Emails to your confirmed subscribers. Every one carries your postal address and a one-click unsubscribe link.</Trans>
          </p>
        </div>
        {list.data && list.data.items.length > 0 && newButton}
      </div>
      {!list.data ? (
        <QueryState query={list} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : list.data.items.length === 0 ? (
        <EmptyState icon={Megaphone} title={t`No broadcasts yet`} description={t`Write your first newsletter. You can preview it and send yourself a test before it goes out.`} action={newButton} />
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="bg-muted/50 text-left text-meta text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">
                  <Trans>Subject</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Status</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Audience</Trans>
                </th>
                <th className="px-3 py-2 font-medium">
                  <Trans>Date</Trans>
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  <Trans>Delivered</Trans>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {list.data.items.map((b) => (
                <tr key={b.id} className="align-top">
                  <td className="max-w-[320px] px-3 py-2">
                    <Link to="/admin/broadcasts" search={{ id: b.id }} className="font-medium break-words hover:underline">
                      {b.subject}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <Badge tone={BROADCAST_STATUS_TONES[b.status]}>{i18n._(BROADCAST_STATUS_LABELS[b.status])}</Badge>
                  </td>
                  <td className="px-3 py-2 text-muted-foreground">{audienceLabel(b.audience)}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-muted-foreground">{when(b.finishedAt ?? b.startedAt ?? b.scheduledAt ?? b.updatedAt)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">
                    {b.stats.recipients > 0 ? `${formatNumber(b.stats.sent)} / ${formatNumber(b.stats.recipients)}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/admin/broadcasts" search={{ id: undefined }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
      <ArrowLeft className="size-4" /> <Trans>Broadcasts</Trans>
    </Link>
  );
}

function BroadcastDetail({ id }: { id: string }) {
  const broadcast = useQuery({
    queryKey: newsletterKeys.broadcast(id),
    queryFn: () => newsletter.getBroadcast({ id }),
    retry: false,
    refetchInterval: (q) => (q.state.data?.status === "sending" ? POLL_MS : false),
  });
  if (!broadcast.data)
    return (
      <div className="space-y-4">
        <BackLink />
        <QueryState query={broadcast} skeleton={<PageSkeleton />} />
      </div>
    );
  const b = broadcast.data;
  return b.status === "draft" || b.status === "scheduled" ? <Composer key={b.id} broadcast={b} /> : <DeliveryView broadcast={b} />;
}

/** The audience as the form holds it: a kind, and for buyers / not buyers a "course:<id>" or "group:<id>" choice. */
type AudienceDraft = { kind: Audience["kind"]; subject: string };
const toDraft = (a: Audience): AudienceDraft => ({ kind: a.kind, subject: a.kind === "buyers" || a.kind === "not_buyers" ? `${a.subjectType}:${a.subjectId}` : "" });
const audienceKey = (a: Audience) => {
  const d = toDraft(a);
  return `${d.kind}|${d.subject}`;
};
function fromDraft(d: AudienceDraft): Audience | null {
  if (d.kind === "all" || d.kind === "members") return { kind: d.kind };
  const [type, id] = d.subject.split(":");
  if ((type !== "course" && type !== "group") || !id) return null;
  return { kind: d.kind, subjectType: type, subjectId: id };
}

type Preview = { subject: string; html: string; audienceSize: number };

/** Writing a draft (or changing a scheduled one): save, preview, send a test, then send now or schedule. Every action saves first. */
function Composer({ broadcast }: { broadcast: Broadcast | null }) {
  const { t, i18n } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState<Broadcast | null>(broadcast);
  const [subject, setSubject] = useState(broadcast?.subject ?? "");
  const [body, setBody] = useState(broadcast?.body ?? "");
  const [draft, setDraft] = useState<AudienceDraft>(toDraft(broadcast?.audience ?? { kind: "all" }));
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sending, setSending] = useState<Preview | null>(null);
  const options = useQuery({ queryKey: newsletterKeys.audiences, queryFn: () => newsletter.audienceOptions(), retry: false, staleTime: 60_000 });
  const settings = useQuery({ queryKey: newsletterKeys.settings, queryFn: () => newsletter.getSettings(), retry: false });
  const audience = fromDraft(draft);
  const valid = !!subject.trim() && !!body.trim() && !!audience;
  const dirty = !saved || saved.subject !== subject.trim() || saved.body !== body.trim() || !audience || audienceKey(saved.audience) !== audienceKey(audience);
  const refresh = () => queryClient.invalidateQueries({ queryKey: newsletterKeys.all });

  const persist = async (): Promise<Broadcast> => {
    if (!audience) throw new Error(t`Choose who receives this broadcast.`);
    if (saved && !dirty) return saved;
    const next = saved
      ? await newsletter.updateBroadcast({ id: saved.id, subject: subject.trim(), body: body.trim(), audience })
      : await newsletter.createBroadcast({ subject: subject.trim(), body: body.trim(), audience });
    setSaved(next);
    queryClient.setQueryData(newsletterKeys.broadcast(next.id), next);
    void queryClient.invalidateQueries({ queryKey: newsletterKeys.broadcasts });
    return next;
  };
  const onError = (e: Error) => toast({ message: e.message });
  const save = useMutation({ mutationFn: persist, onSuccess: () => toast({ message: t`Draft saved` }), onError });
  const showPreview = useMutation({ mutationFn: async () => newsletter.previewBroadcast({ id: (await persist()).id }), onSuccess: setPreview, onError });
  const test = useMutation({
    mutationFn: async () => newsletter.testBroadcast({ id: (await persist()).id }),
    onSuccess: ({ sentTo }) => toast({ message: t`Test sent to ${sentTo}` }),
    onError,
  });
  const prepareSend = useMutation({ mutationFn: async () => newsletter.previewBroadcast({ id: (await persist()).id }), onSuccess: setSending, onError });
  const unschedule = useMutation({
    mutationFn: () => newsletter.cancelBroadcast({ id: saved!.id }),
    onSuccess: (next) => {
      queryClient.setQueryData(newsletterKeys.broadcast(next.id), next);
      toast({ message: t`Schedule canceled` });
      void refresh();
    },
    onError,
  });
  const remove = useMutation({
    mutationFn: () => newsletter.deleteBroadcast({ id: saved!.id }),
    onSuccess: () => {
      setSaved(null);
      toast({ message: t`Broadcast deleted` });
      void refresh();
      void navigate({ to: "/admin/broadcasts", search: { id: undefined } });
    },
    onError,
  });
  const busy = save.isPending || showPreview.isPending || test.isPending || prepareSend.isPending || unschedule.isPending || remove.isPending;
  // A new broadcast moves to its own address once saved, once nothing is in flight and no dialog is open (the move remounts this form).
  const createdId = !broadcast && saved && !busy && !preview && !sending ? saved.id : null;
  useEffect(() => {
    if (createdId) void navigate({ to: "/admin/broadcasts", search: { id: createdId }, replace: true });
  }, [createdId]);
  const noAddress = settings.data && !settings.data.postalAddress.trim();
  // Status comes from the server copy (it changes when scheduling or unscheduling); `saved` tracks what the form last wrote.
  const current = broadcast ?? saved;
  const scheduledAt = current?.status === "scheduled" ? when(current.scheduledAt) : null;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <BackLink />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-title">{saved ? <Trans>Edit broadcast</Trans> : <Trans>New broadcast</Trans>}</h1>
          {current && <Badge tone={BROADCAST_STATUS_TONES[current.status]}>{i18n._(BROADCAST_STATUS_LABELS[current.status])}</Badge>}
        </div>
      </div>

      {scheduledAt && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-accent/40 p-4 text-sm">
          <CalendarClock className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            <Trans>Scheduled for {scheduledAt}. Changes you save go out with it.</Trans>
          </span>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => unschedule.mutate()}>
            <Trans>Cancel schedule</Trans>
          </Button>
        </div>
      )}
      {noAddress && (
        <p className="rounded-xl border border-destructive/40 p-4 text-sm text-destructive">
          <Trans>Add your postal address in the subscriber settings before sending. Anti-spam laws require it in every newsletter.</Trans>{" "}
          <Link to="/admin/subscribers" className="font-medium underline underline-offset-2">
            <Trans>Open settings</Trans>
          </Link>
        </p>
      )}

      <div className="space-y-4">
        <label className="block space-y-1.5 text-sm">
          <span className="block font-medium">
            <Trans>Subject</Trans>
          </span>
          <input className={inputClass} value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="block font-medium">
            <Trans>Message</Trans>
          </span>
          <textarea rows={14} className={cn(inputClass, "font-mono text-sm leading-6")} value={body} onChange={(e) => setBody(e.target.value)} />
          <span className="block text-meta text-muted-foreground">
            <Trans>Markdown: **bold**, _italic_, # headings, - lists and [links](https://example.com). HTML is shown as plain text.</Trans>
          </span>
        </label>
        <AudiencePicker draft={draft} onChange={setDraft} options={options.data} />
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button variant="outline" disabled={busy || !valid || (!!saved && !dirty)} onClick={() => save.mutate()}>
          <Trans>Save draft</Trans>
        </Button>
        <Button variant="outline" disabled={busy || !valid} onClick={() => showPreview.mutate()}>
          <Eye /> <Trans>Preview</Trans>
        </Button>
        <Button variant="outline" disabled={busy || !valid} onClick={() => test.mutate()}>
          <Trans>Send test to me</Trans>
        </Button>
        <Button disabled={busy || !valid || !!noAddress} onClick={() => prepareSend.mutate()}>
          <Send /> {current?.status === "scheduled" ? <Trans>Send or reschedule</Trans> : <Trans>Send or schedule</Trans>}
        </Button>
        {saved && (
          <Button
            variant="ghost"
            className="text-destructive sm:ml-auto"
            disabled={busy}
            onClick={async () => (await askToConfirm({ title: t`Delete this broadcast?`, description: t`This can't be undone.`, action: t`Delete broadcast` })) && remove.mutate()}
          >
            <Trash2 /> <Trans>Delete</Trans>
          </Button>
        )}
      </div>

      {preview && <PreviewDialog preview={preview} onClose={() => setPreview(null)} />}
      {sending && saved && (
        <SendDialog
          id={saved.id}
          audienceSize={sending.audienceSize}
          onClose={() => setSending(null)}
          onSent={(next) => {
            queryClient.setQueryData(newsletterKeys.broadcast(next.id), next);
            setSending(null);
            void queryClient.invalidateQueries({ queryKey: newsletterKeys.broadcasts });
          }}
        />
      )}
    </div>
  );
}

function AudiencePicker({ draft, onChange, options }: { draft: AudienceDraft; onChange: (draft: AudienceDraft) => void; options: AudienceOptions | undefined }) {
  const { t } = useLingui();
  const needsSubject = draft.kind === "buyers" || draft.kind === "not_buyers";
  const nothingToPick = options && options.courses.length === 0 && options.groups.length === 0;
  return (
    <fieldset className="space-y-1.5 text-sm">
      <legend className="mb-1.5 font-medium">
        <Trans>Audience</Trans>
      </legend>
      <div className="flex flex-wrap gap-2">
        <select aria-label={t`Audience`} className={cn(selectClass, "w-auto max-w-full")} value={draft.kind} onChange={(e) => onChange({ kind: e.target.value as Audience["kind"], subject: draft.subject })}>
          <option value="all">{t`All confirmed subscribers`}</option>
          <option value="members">{t`Community members`}</option>
          <option value="buyers">{t`People who bought…`}</option>
          <option value="not_buyers">{t`People who have not bought…`}</option>
        </select>
        {needsSubject && (
          <select aria-label={t`Course or group`} className={cn(selectClass, "w-auto max-w-full")} value={draft.subject} onChange={(e) => onChange({ ...draft, subject: e.target.value })}>
            <option value="">{t`Choose a course or group`}</option>
            {options && options.courses.length > 0 && (
              <optgroup label={t`Courses`}>
                {options.courses.map((c) => (
                  <option key={c.id} value={`course:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
            {options && options.groups.length > 0 && (
              <optgroup label={t`Groups`}>
                {options.groups.map((g) => (
                  <option key={g.id} value={`group:${g.id}`}>
                    {g.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}
      </div>
      <p className="text-meta text-muted-foreground">
        {needsSubject && nothingToPick ? <Trans>There are no courses or groups to choose from yet.</Trans> : <Trans>Only confirmed subscribers receive it, whichever audience you pick.</Trans>}
      </p>
    </fieldset>
  );
}

/** The email as recipients see it, in a sandboxed frame (no scripts, no same-origin access). */
function PreviewDialog({ preview, onClose }: { preview: Preview; onClose: () => void }) {
  const { t } = useLingui();
  const size = preview.audienceSize;
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={preview.subject}
      description={<Plural value={size} one="Would reach # subscriber now." other="Would reach # subscribers now." />}
      className="w-[44rem]"
    >
      <iframe title={t`Email preview`} sandbox="" srcDoc={preview.html} className="h-[60dvh] w-full rounded-lg border bg-white" />
      <div className="flex justify-end">
        <Button variant="outline" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

function SendDialog({ id, audienceSize, onClose, onSent }: { id: string; audienceSize: number; onClose: () => void; onSent: (broadcast: Broadcast) => void }) {
  const { t } = useLingui();
  const [mode, setMode] = useState<"now" | "later">("now");
  const [at, setAt] = useState(() => toLocalInput(new Date(Date.now() + 60 * 60_000)));
  const [stale, setStale] = useState(false);
  const scheduledAt = mode === "later" && at ? fromWallInput(at) : undefined;
  // The server refuses a time less than 30 seconds away; the dialog may have stayed open since the time was picked.
  const tooSoon = (d: Date) => d.getTime() <= Date.now() + 30_000;
  const inPast = stale || (!!scheduledAt && tooSoon(scheduledAt));
  const send = useMutation({
    mutationFn: () => newsletter.sendBroadcast({ id, ...(scheduledAt ? { scheduledAt } : {}) }),
    onSuccess: (b) => {
      const date = when(b.scheduledAt);
      toast({ message: b.status === "scheduled" && date ? t`Scheduled for ${date}` : t`Sending started` });
      onSent(b);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t`Send this broadcast?`}
      description={<Plural value={audienceSize} one="It goes to # confirmed subscriber." other="It goes to # confirmed subscribers." />}
    >
      <div className="space-y-3 text-sm">
        <label className="flex items-center gap-2">
          <input type="radio" name="when" className="size-4 accent-primary" checked={mode === "now"} onChange={() => setMode("now")} />
          <Trans>Send now</Trans>
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="when" className="size-4 accent-primary" checked={mode === "later"} onChange={() => setMode("later")} />
          <Trans>Schedule for later</Trans>
        </label>
        {mode === "later" && (
          <input type="datetime-local" aria-label={t`Send at`} className={cn(inputClass, "w-auto")} min={toLocalInput(new Date())} value={at} onChange={(e) => {
              setAt(e.target.value);
              setStale(false);
            }}
          />
        )}
        {inPast && <p className="text-destructive">{t`Pick a time in the future.`}</p>}
        {audienceSize === 0 && <p className="text-muted-foreground">{t`Nobody would receive it right now.`}</p>}
        {send.error && <p className="text-destructive">{send.error.message}</p>}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          <Trans>Cancel</Trans>
        </Button>
        <Button disabled={send.isPending || audienceSize === 0 || (mode === "later" && (!scheduledAt || inPast))} onClick={() => {
            if (scheduledAt && tooSoon(scheduledAt)) setStale(true);
            else send.mutate();
          }}
        >
          {mode === "now" ? <Plural value={audienceSize} one="Send to # subscriber" other="Send to # subscribers" /> : <Trans>Schedule</Trans>}
        </Button>
      </div>
    </Dialog>
  );
}

const STAT_ROWS: (keyof BroadcastStats)[] = ["recipients", "sent", "queued", "failed", "bounced", "complained", "skipped"];

/** A broadcast that started sending (or was canceled): what went out, polled while it sends. */
function DeliveryView({ broadcast: b }: { broadcast: Broadcast }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const audienceLabel = useAudienceLabel();
  const [preview, setPreview] = useState<Preview | null>(null);
  const showPreview = useMutation({ mutationFn: () => newsletter.previewBroadcast({ id: b.id }), onSuccess: setPreview, onError: (e) => toast({ message: e.message }) });
  const stop = useMutation({
    mutationFn: () => newsletter.cancelBroadcast({ id: b.id }),
    onSuccess: (next) => {
      queryClient.setQueryData(newsletterKeys.broadcast(b.id), next);
      void queryClient.invalidateQueries({ queryKey: newsletterKeys.broadcasts });
    },
    onError: (e) => toast({ message: e.message }),
  });
  const labels: Record<keyof BroadcastStats, string> = {
    recipients: t`Recipients`,
    sent: t({ message: "Sent", context: "delivery count" }),
    queued: t`Waiting`,
    failed: t`Failed`,
    bounced: t`Bounced`,
    complained: t`Marked as spam`,
    skipped: t`Skipped`,
  };
  const s = b.stats;
  const done = s.recipients - s.queued;
  const started = when(b.startedAt);
  const finished = when(b.finishedAt);
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <BackLink />
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-title break-words">{b.subject}</h1>
          <Badge tone={BROADCAST_STATUS_TONES[b.status]}>{i18n._(BROADCAST_STATUS_LABELS[b.status])}</Badge>
        </div>
        <p className="text-sm text-muted-foreground">
          {audienceLabel(b.audience)}
          {started && (
            <>
              {" · "}
              <Trans>Started {started}</Trans>
            </>
          )}
          {finished && (
            <>
              {" · "}
              <Trans>Finished {finished}</Trans>
            </>
          )}
        </p>
      </div>
      {b.status === "sending" && s.recipients > 0 && (
        <div className="space-y-1.5">
          <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={s.recipients} aria-valuenow={done} aria-label={t`Sending progress`}>
            <div className="h-full bg-primary transition-[width]" style={{ width: `${(done / s.recipients) * 100}%` }} />
          </div>
          <p className="text-meta text-muted-foreground">
            <Trans>
              {formatNumber(done)} of {formatNumber(s.recipients)} processed. This page updates by itself.
            </Trans>
          </p>
        </div>
      )}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {STAT_ROWS.map((key) => (
          <div key={key} className="rounded-xl border p-4">
            <dt className="text-meta text-muted-foreground">{labels[key]}</dt>
            <dd className="mt-1 text-title tabular-nums">{formatNumber(s[key])}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={showPreview.isPending} onClick={() => showPreview.mutate()}>
          <Eye /> <Trans>View email</Trans>
        </Button>
        {b.status === "sending" && (
          <Button variant="outline" className="text-destructive" disabled={stop.isPending} onClick={async () => (await askToConfirm({ title: t`Stop sending?`, description: t`People who already got it keep it; the rest will not get it.`, action: t`Stop sending` })) && stop.mutate()}>
            <Trans>Stop sending</Trans>
          </Button>
        )}
      </div>
      {preview && <PreviewDialog preview={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
