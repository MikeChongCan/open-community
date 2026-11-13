import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { BanDialog, MemberPanel, RESTRICTIONS } from "@/components/moderation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { orpc } from "@/lib/api";
import { ErrorState } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";

export const Route = createFileRoute("/_app/admin/members")({ component: Members });

type State = "invited" | "pending" | "active" | "banned" | "deactivated";
const stateLabels: Record<State, string> = { invited: "已邀请", pending: "待审批", active: "正常", banned: "已封禁", deactivated: "已停用" };
const stateClass: Record<State, string> = {
  invited: "bg-accent text-accent-foreground",
  pending: "bg-agent-surface text-agent",
  active: "bg-muted",
  banned: "bg-destructive/10 text-destructive",
  deactivated: "bg-muted text-muted-foreground",
};
const roleLabels = { admin: "管理员", moderator: "版主", member: "" } as const;

/** Admin: everyone in the community with where they are in joining (invited → pending → active, or banned). */
function Members() {
  const queryClient = useQueryClient();
  const [state, setState] = useState<State | undefined>();
  const list = useQuery(orpc.members.list.queryOptions({ input: { state, limit: 100 } }));
  const setStatus = useMutation(orpc.members.setStatus.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const setRole = useMutation(orpc.members.setRole.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const me = useQuery(orpc.me.get.queryOptions());
  const [banning, setBanning] = useState<{ id: string; displayName: string } | null>(null);
  const [details, setDetails] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">成员</h1>
        <p className="mt-1 text-sm text-muted-foreground">已邀请：已发出邀请但还没登录；待审批：已注册，正在回答入群问题或等待审批。</p>
      </div>
      {me.data?.kind === "human" && me.data.role === "admin" && <ImportedHidden />}
      <DmSettings />
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant={state === undefined ? "secondary" : "ghost"} onClick={() => setState(undefined)}>
          全部
        </Button>
        {(["active", "invited", "pending", "banned"] as const).map((s) => (
          <Button key={s} size="sm" variant={state === s ? "secondary" : "ghost"} onClick={() => setState(s)}>
            {stateLabels[s]}
          </Button>
        ))}
      </div>
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {setStatus.error && <p className="text-sm text-destructive">{setStatus.error.message}</p>}
      {setRole.error && <p className="text-sm text-destructive">{setRole.error.message}</p>}
      {list.isSuccess && list.data.items.length === 0 && <div className="rounded-xl border p-6 text-center text-sm text-muted-foreground">没有成员。</div>}
      <div className="divide-y rounded-xl border">
        {list.data?.items.map((m) => (
          <div key={m.actor.id} className="flex items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <Link to="/access" search={{ actorId: m.actor.id }} className="font-medium hover:underline">
                {m.actor.displayName}
              </Link>
              {m.actor.kind === "agent" && (
                <AgentBadge className="ml-1" />
              )}
              {roleLabels[m.role] && <span className="ml-1 text-xs text-muted-foreground">{roleLabels[m.role]}</span>}
              <div className="truncate text-xs text-muted-foreground">
                @{m.actor.handle}
                {m.email && ` · ${m.email}`}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {RESTRICTIONS.filter((r) => m.restrictions[r.key]).map((r) => (
                <span key={r.key} className="hidden rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground sm:inline">
                  {r.label}
                </span>
              ))}
              <span className={`rounded-sm px-1.5 py-0.5 text-xs ${stateClass[m.state]}`}>{stateLabels[m.state]}</span>
              {m.actor.kind === "human" && m.state === "active" && m.actor.id !== me.data?.id && (
                <select
                  aria-label={`${m.actor.displayName} 的角色`}
                  className="h-8 rounded-md border border-input bg-transparent px-1.5 text-xs"
                  value={m.role}
                  disabled={setRole.isPending}
                  onChange={(e) => setRole.mutate({ actorId: m.actor.id, role: e.target.value as typeof m.role })}
                >
                  <option value="member">成员</option>
                  <option value="moderator">版主</option>
                  <option value="admin">管理员</option>
                </select>
              )}
              {m.role === "member" && m.actor.kind === "human" && (
                <Button size="sm" variant="ghost" onClick={() => setDetails(m.actor.id)}>
                  限制
                </Button>
              )}
              {m.state === "banned" ? (
                <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ actorId: m.actor.id, status: "active" })}>
                  解除封禁
                </Button>
              ) : (
                m.role !== "admin" &&
                m.actor.kind === "human" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setBanning(m.actor)}
                  >
                    封禁
                  </Button>
                )
              )}
            </div>
          </div>
        ))}
      </div>
      {banning && <BanDialog actor={banning} open onOpenChange={(o) => !o && setBanning(null)} />}
      {details && <MemberPanel actorId={details} isAdmin open onOpenChange={(o) => !o && setDetails(null)} />}
    </div>
  );
}

/** Community-wide DM rules: DMs on or off, and how long new members wait before DMing other members. */
function DmSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const update = useMutation(orpc.chat.updateCommunitySettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  const c = settings.data?.community;
  if (!c) return null;
  return (
    <section className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-body font-semibold">私信</h2>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={c.dmsEnabled} disabled={update.isPending} onChange={(e) => update.mutate({ dmsEnabled: e.target.checked })} />
        <span>
          成员之间可以私信
          <span className="block text-xs text-muted-foreground">关闭后成员只能和管理员、版主私信；已有对话会对成员隐藏。</span>
        </span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        新成员入群满
        <input
          type="number"
          min={0}
          max={365}
          className="h-8 w-16 rounded-md border border-input bg-transparent px-2"
          defaultValue={c.dmMinDaysSinceJoin}
          onBlur={(e) => {
            const days = Math.max(0, Math.min(365, Number(e.target.value) || 0));
            if (days !== c.dmMinDaysSinceJoin) update.mutate({ dmMinDaysSinceJoin: days });
          }}
        />
        天后才能给其他成员发私信（0 为不限）
      </label>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </section>
  );
}

/** Imported members whose source directory visibility is unknown stay hidden; a human admin can list them all. */
function ImportedHidden() {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const hidden = useQuery(orpc.members.importedHidden.queryOptions());
  const reveal = useMutation(
    orpc.members.revealImported.mutationOptions({
      onSuccess: ({ revealed }) => {
        setConfirming(false);
        queryClient.invalidateQueries();
        toast({ message: `已公开 ${revealed} 位导入成员` });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const count = hidden.data?.count ?? 0;
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-agent-border bg-agent-surface p-4 text-sm">
      <span className="min-w-0 flex-1">{count} 位导入成员因可见性未知而隐藏</span>
      <Button size="sm" onClick={() => setConfirming(true)}>
        全部公开
      </Button>
      {confirming && (
        <Dialog open onOpenChange={setConfirming} title="全部公开这些导入成员？" description={`${count} 位还没认领账号的导入成员会出现在成员目录里，并标注「未认领」。明确设为隐藏的成员不受影响；他们认领账号后可以自己决定。此操作会记入审计日志。`}>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              取消
            </Button>
            <Button disabled={reveal.isPending} onClick={() => reveal.mutate({})}>
              全部公开
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
