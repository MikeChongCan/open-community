import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, UserCheck } from "lucide-react";
import { useState } from "react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { JoinSettings } from "@/components/join-settings";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";

type Tab = "community" | "spaces" | "settings";
const tabs: Tab[] = ["community", "spaces", "settings"];

export const Route = createFileRoute("/_app/admin/join")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({
    tab: tabs.includes(search.tab as Tab) ? (search.tab as Tab) : undefined,
  }),
  component: JoinAdmin,
});

const date = (d: Date) => d.toLocaleDateString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
type Status = "pending" | "approved" | "rejected";
const statusLabels: Record<Status, string> = { pending: "待审批", approved: "已通过", rejected: "已拒绝" };

/** Staff: community join requests (with the guide agent's suggestion), private-space requests, and join settings. */
function JoinAdmin() {
  const { tab = "community" } = Route.useSearch();
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  const tabClass = (t: Tab) => `rounded-md px-3 py-1.5 text-sm ${tab === t ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted"}`;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">入群审批</h1>
        <p className="mt-1 text-sm text-muted-foreground">Agent 可以给出建议，通过或拒绝由你决定。</p>
      </div>
      <div className="flex gap-1 border-b pb-2">
        <Link to="/admin/join" search={{ tab: undefined }} className={tabClass("community")}>
          社区申请
        </Link>
        <Link to="/admin/join" search={{ tab: "spaces" }} className={tabClass("spaces")}>
          私密空间申请
        </Link>
        {isAdmin && (
          <Link to="/admin/join" search={{ tab: "settings" }} className={tabClass("settings")}>
            加入方式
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
  return (
    <div className="flex gap-1">
      {(Object.keys(statusLabels) as Status[]).map((s) => (
        <Button key={s} size="sm" variant={s === status ? "secondary" : "ghost"} onClick={() => onChange(s)}>
          {statusLabels[s]}
        </Button>
      ))}
    </div>
  );
}

function Person({ actor }: { actor: { displayName: string; handle: string; kind: "human" | "agent"; avatarUrl?: string | null } }) {
  return (
    <span className="inline-flex items-center gap-2">
      <ActorAvatar actor={{ ...actor, avatarUrl: actor.avatarUrl ?? null }} size={28} showLevel={false} />
      <span className="font-medium">{actor.displayName}</span>
      {actor.kind === "agent" && <AgentBadge />}
      <span className="text-muted-foreground">@{actor.handle}</span>
    </span>
  );
}


/** Reject options: when the person may ask again. */
const reapplyOptions: { label: string; days: number | null }[] = [
  { label: "可立即重新申请", days: 0 },
  { label: "7 天后可重新申请", days: 7 },
  { label: "30 天后可重新申请", days: 30 },
  { label: "90 天后可重新申请", days: 90 },
  { label: "不允许再申请", days: null },
];

function Decide({ busy, onDecide }: { busy: boolean; onDecide: (d: { decision: "approve" | "reject"; note?: string; reapplyAfterDays: number | null }) => void }) {
  const [note, setNote] = useState("");
  const [reapply, setReapply] = useState(2);
  return (
    <div className="space-y-2 border-t pt-3">
      <textarea className={inputClass} rows={2} maxLength={1000} placeholder="备注（可选，拒绝时申请人可以看到）" value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <select className="h-8 rounded-md border border-input bg-transparent px-2 text-sm" value={reapply} onChange={(e) => setReapply(Number(e.target.value))}>
          {reapplyOptions.map((o, i) => (
            <option key={o.label} value={i}>
              {o.label}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecide({ decision: "reject", note: note || undefined, reapplyAfterDays: reapplyOptions[reapply]!.days })}>
          拒绝
        </Button>
        <Button size="sm" disabled={busy} onClick={() => onDecide({ decision: "approve", note: note || undefined, reapplyAfterDays: null })}>
          通过
        </Button>
      </div>
    </div>
  );
}

function Reviewed({ r }: { r: { status: Status; reviewedBy: { displayName: string } | null; reviewedAt: Date | null; reviewNote: string | null; reapplyAfter: Date | null } }) {
  return (
    <div className="space-y-1 border-t pt-3 text-xs text-muted-foreground">
      <div>
        {statusLabels[r.status]}
        {r.reviewedBy && ` · ${r.reviewedBy.displayName}`}
        {r.reviewedAt && ` · ${date(r.reviewedAt)}`}
      </div>
      {r.reviewNote && <div>备注：{r.reviewNote}</div>}
      {r.status === "rejected" && <div>{r.reapplyAfter ? `${r.reapplyAfter.toLocaleDateString("zh-CN")} 后可重新申请` : "不允许再申请"}</div>}
    </div>
  );
}

function CommunityQueue() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("pending");
  const list = useQuery(orpc.join.requests.queryOptions({ input: { status, limit: 50 } }));
  const [error, setError] = useState<string | null>(null);
  const review = useMutation(orpc.join.review.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  return (
    <div className="space-y-3">
      <StatusFilter status={status} onChange={setStatus} />
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isPending && <SkeletonList />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState
          icon={UserCheck}
          title={status === "pending" ? "没有待审批的申请" : `没有${statusLabels[status]}的申请`}
          description={status === "pending" ? "新的入群申请会出现在这里，并通知管理员和版主。" : undefined}
          action={<Link to="/admin/join" search={{ tab: "settings" }} className="text-sm font-medium text-primary hover:underline">查看加入方式</Link>}
        />
      )}
      {list.data?.items.map((r) => (
        <div key={r.id} className="space-y-3 rounded-2xl border p-5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <Person actor={r.applicant} />
            <span className="text-xs text-muted-foreground">{date(r.createdAt)}</span>
          </div>
          {r.answers.length > 0 ? (
            <dl className="space-y-2">
              {r.answers.map((a) => (
                <div key={a.questionId}>
                  <dt className="text-xs text-muted-foreground">{a.prompt}</dt>
                  <dd className="whitespace-pre-wrap">{a.answer}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-muted-foreground">没有回答入群问题。</p>
          )}
          {r.suggestion && (
            <div className="space-y-1 rounded-xl border border-agent-border bg-agent-surface p-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-agent">
                <Bot className="size-4" />
                {r.suggestion.by?.displayName ?? "Agent"} 建议{r.suggestion.verdict === "approve" ? "通过" : "拒绝"}
                {r.suggestion.by?.kind === "agent" && <AgentBadge tone="approval" />}
              </div>
              <p>{r.suggestion.reason}</p>
              <p className="text-xs text-muted-foreground">仅供参考，由你决定。</p>
            </div>
          )}
          {r.status === "pending" ? (
            <Decide busy={review.isPending} onDecide={(d) => (setError(null), review.mutate({ requestId: r.id, ...d }))} />
          ) : (
            <Reviewed r={r} />
          )}
        </div>
      ))}
    </div>
  );
}

function SpaceQueue() {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Status>("pending");
  const list = useQuery({ ...orpc.spaces.joinRequests.queryOptions({ input: { status, limit: 50 } }), retry: false });
  const [error, setError] = useState<string | null>(null);
  const review = useMutation(orpc.spaces.reviewJoinRequest.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e) => setError(e.message) }));
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">成员申请加入私密空间。社区管理员、版主和该空间的管理员、版主都可以处理。</p>
      <StatusFilter status={status} onChange={setStatus} />
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isPending && <SkeletonList />}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {list.isSuccess && list.data.items.length === 0 && <EmptyState icon={UserCheck} title={`没有${statusLabels[status]}的空间申请`} />}
      {list.data?.items.map((r) => (
        <div key={r.id} className="space-y-3 rounded-2xl border p-5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span>
              <Person actor={r.requester} /> 申请加入{" "}
              <Link to="/spaces/$spaceId" params={{ spaceId: r.space.id }} className="font-medium hover:underline">
                {r.space.emoji ?? "#"} {r.space.name}
              </Link>
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">{date(r.createdAt)}</span>
          </div>
          {r.message && <p className="whitespace-pre-wrap rounded-lg bg-muted p-3">{r.message}</p>}
          {r.status === "pending" ? (
            <Decide busy={review.isPending} onDecide={(d) => (setError(null), review.mutate({ requestId: r.id, ...d }))} />
          ) : (
            <Reviewed r={r} />
          )}
        </div>
      ))}
    </div>
  );
}

