import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, UserCheck } from "lucide-react";
import { useState } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDate, formatShortTime } from "@terminus/client";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { JoinSettings } from "@/components/join-settings";
import { Button } from "@/components/ui/button";
import { EmptyState, QueryState } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { selectedClass } from "@/components/ui/selected";

type Tab = "community" | "spaces" | "settings";
const tabs: Tab[] = ["community", "spaces", "settings"];

export const Route = createFileRoute("/_app/admin/join")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
    tab: tabs.includes(search.tab as Tab) ? (search.tab as Tab) : undefined,
  }),
  component: JoinAdmin,
});

const date = (d: Date) => formatShortTime(d);
type Status = "pending" | "approved" | "rejected";
const statusLabels: Record<Status, MessageDescriptor> = { pending: msg`Pending`, approved: msg`Approved`, rejected: msg`Rejected` };

/** Staff: community join requests (with the guide agent's suggestion), private-space requests, and join settings. */
function JoinAdmin() {
  const { tab = "community" } = Route.useSearch();
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  const tabClass = (value: Tab) => `shrink-0 rounded-md px-3 py-1.5 text-sm whitespace-nowrap ${tab === value ? selectedClass : "hover:bg-muted"}`;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Join requests</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Agents can make a suggestion; you decide whether to approve or reject.</Trans>
        </p>
      </div>
      <div className="flex gap-1 overflow-x-auto border-b pb-2">
        <Link to="/admin/join" search={{ tab: undefined }} className={tabClass("community")}>
          <Trans>Community requests</Trans>
        </Link>
        <Link to="/admin/join" search={{ tab: "spaces" }} className={tabClass("spaces")}>
          <Trans>Private space requests</Trans>
        </Link>
        {isAdmin && (
          <Link to="/admin/join" search={{ tab: "settings" }} className={tabClass("settings")}>
            <Trans>How people join</Trans>
          </Link>
        )}
      </div>
      {tab === "community" && <CommunityQueue />}
      {tab === "spaces" && <SpaceQueue />}
      {tab === "settings" && isAdmin && <JoinSettings />}
    </div>
  );
}

function StatusFilter({ status, onChange }: { status: Status; onChange: (s: Status) => void }) {
  const { i18n } = useLingui();
  return (
    <div className="flex flex-wrap gap-1">
      {(Object.keys(statusLabels) as Status[]).map((s) => (
        <Button key={s} size="sm" variant={s === status ? "selected" : "ghost"} onClick={() => onChange(s)}>
          {i18n._(statusLabels[s])}
        </Button>
      ))}
    </div>
  );
}

function Person({ actor }: { actor: { displayName: string; handle: string; kind: "human" | "agent"; avatarUrl?: string | null } }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-2">
      <ActorAvatar actor={{ ...actor, avatarUrl: actor.avatarUrl ?? null }} size={28} />
      <span className="font-medium">{actor.displayName}</span>
      {actor.kind === "agent" && <AgentBadge />}
      <span className="text-muted-foreground">@{actor.handle}</span>
    </span>
  );
}


/** Reject options: when the person may ask again. */
const reapplyOptions: { label: MessageDescriptor; days: number | null }[] = [
  { label: msg`Can apply again right away`, days: 0 },
  { label: msg`Can apply again after 7 days`, days: 7 },
  { label: msg`Can apply again after 30 days`, days: 30 },
  { label: msg`Can apply again after 90 days`, days: 90 },
  { label: msg`Can't apply again`, days: null },
];

function Decide({ busy, onDecide }: { busy: boolean; onDecide: (d: { decision: "approve" | "reject"; note?: string; reapplyAfterDays: number | null }) => void }) {
  const { t, i18n } = useLingui();
  const [note, setNote] = useState("");
  const [reapply, setReapply] = useState(2);
  return (
    <div className="space-y-2 border-t pt-3">
      <textarea aria-label={t`Note to the applicant`} className={inputClass} rows={2} maxLength={1000} placeholder={t`Note (optional, the applicant sees it if rejected)`} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <select aria-label={t`When they can apply again`} className="h-8 max-w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-sm" value={reapply} onChange={(e) => setReapply(Number(e.target.value))}>
          {reapplyOptions.map((o, i) => (
            <option key={o.days ?? "never"} value={i}>
              {i18n._(o.label)}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide({ decision: "reject", note: note || undefined, reapplyAfterDays: reapplyOptions[reapply]!.days })}>
          <Trans>Reject</Trans>
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onDecide({ decision: "approve", note: note || undefined, reapplyAfterDays: null })}>
          <Trans>Approve</Trans>
        </Button>
      </div>
    </div>
  );
}

function Reviewed({ r }: { r: { status: Status; reviewedBy: { displayName: string } | null; reviewedAt: Date | null; reviewNote: string | null; reapplyAfter: Date | null } }) {
  const { i18n } = useLingui();
  const note = r.reviewNote;
  const reapplyDate = r.reapplyAfter ? formatDate(r.reapplyAfter) : null;
  return (
    <div className="space-y-1 border-t pt-3 text-meta text-muted-foreground">
      <div>
        {i18n._(statusLabels[r.status])}
        {r.reviewedBy && ` · ${r.reviewedBy.displayName}`}
        {r.reviewedAt && ` · ${date(r.reviewedAt)}`}
      </div>
      {note && (
        <div>
          <Trans>Note: {note}</Trans>
        </div>
      )}
      {r.status === "rejected" && <div>{reapplyDate ? <Trans>Can apply again after {reapplyDate}</Trans> : <Trans>Can't apply again</Trans>}</div>}
    </div>
  );
}

function CommunityQueue() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("pending");
  const list = useQuery(orpc.join.requests.queryOptions({ input: { status, limit: 50 } }));
  const [error, setError] = useState<string | null>(null);
  const review = useMutation(orpc.join.review.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  return (
    <div className="space-y-3">
      <StatusFilter status={status} onChange={setStatus} />
      {!list.data && <QueryState query={list} />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState
          icon={UserCheck}
          title={status === "pending" ? t`No pending requests` : status === "approved" ? t`No approved requests` : t`No rejected requests`}
          description={status === "pending" ? t`New join requests show up here, and admins and moderators are notified.` : undefined}
          action={
            <Link to="/admin/join" search={{ tab: "settings" }} className="text-sm font-medium text-primary hover:underline">
              <Trans>See how people join</Trans>
            </Link>
          }
        />
      )}
      {list.data?.items.map((r) => {
        const by = r.suggestion?.by?.displayName ?? "Agent";
        return (
        <div key={r.id} className="space-y-3 rounded-xl border p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Person actor={r.applicant} />
            <span className="shrink-0 text-meta text-muted-foreground">{date(r.createdAt)}</span>
          </div>
          {r.answers.length > 0 ? (
            <dl className="space-y-2">
              {r.answers.map((a) => (
                <div key={a.questionId}>
                  <dt className="text-meta text-muted-foreground">{a.prompt}</dt>
                  <dd className="whitespace-pre-wrap">{a.answer}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-muted-foreground">
              <Trans>No answers to the join questions.</Trans>
            </p>
          )}
          {r.suggestion && (
            <div className="space-y-1 rounded-xl border border-agent-border bg-agent-surface p-3">
              <div className="flex flex-wrap items-center gap-1.5 text-meta font-medium text-agent">
                <Bot className="size-4 shrink-0" />
                {r.suggestion.verdict === "approve" ? <Trans>{by} suggests approving</Trans> : <Trans>{by} suggests rejecting</Trans>}
                {r.suggestion.by?.kind === "agent" && <AgentBadge tone="approval" />}
              </div>
              <p>{r.suggestion.reason}</p>
              <p className="text-meta text-muted-foreground">
                <Trans>For reference only. The decision is yours.</Trans>
              </p>
            </div>
          )}
          {r.status === "pending" ? (
            <Decide busy={review.isPending} onDecide={(d) => (setError(null), review.mutate({ requestId: r.id, ...d }))} />
          ) : (
            <Reviewed r={r} />
          )}
        </div>
        );
      })}
    </div>
  );
}

function SpaceQueue() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("pending");
  const list = useQuery({ ...orpc.spaces.joinRequests.queryOptions({ input: { status, limit: 50 } }), retry: false });
  const [error, setError] = useState<string | null>(null);
  const review = useMutation(orpc.spaces.reviewJoinRequest.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <Trans>Members asking to join private spaces. Community admins and moderators, and the space's own admins and moderators, can handle them.</Trans>
      </p>
      <StatusFilter status={status} onChange={setStatus} />
      {!list.data && <QueryState query={list} />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {list.isSuccess && list.data.items.length === 0 && <EmptyState icon={UserCheck} title={status === "pending" ? t`No pending space requests` : status === "approved" ? t`No approved space requests` : t`No rejected space requests`} noAction="Requests arrive from members" />}
      {list.data?.items.map((r) => {
        const spaceLabel = `${r.space.emoji ?? "#"} ${r.space.name}`;
        return (
        <div key={r.id} className="space-y-3 rounded-xl border p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">
              <Trans>
                <Person actor={r.requester} /> asked to join{" "}
                <Link to="/spaces/$spaceId" params={{ spaceId: r.space.id }} className="font-medium hover:underline">
                  {spaceLabel}
                </Link>
              </Trans>
            </span>
            <span className="shrink-0 text-meta text-muted-foreground">{date(r.createdAt)}</span>
          </div>
          {r.message && <p className="whitespace-pre-wrap rounded-lg bg-muted p-3">{r.message}</p>}
          {r.status === "pending" ? (
            <Decide busy={review.isPending} onDecide={(d) => (setError(null), review.mutate({ requestId: r.id, ...d }))} />
          ) : (
            <Reviewed r={r} />
          )}
        </div>
        );
      })}
    </div>
  );
}

