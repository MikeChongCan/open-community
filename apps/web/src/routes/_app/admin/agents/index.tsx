import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Inbox, Plus, Workflow } from "lucide-react";
import { useState, type FormEvent } from "react";
import { AgentApprovalCards, AgentStatsCards, ConnectionInfo } from "@/components/agents";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { EmptyState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/agents/")({ component: AgentsAdmin });

/** Admin: the community's agents (design v0.4 "管理端：Agent 管理"), their numbers, approval cards and how to connect one. */
function AgentsAdmin() {
  const list = useQuery(orpc.agents.list.queryOptions());
  const stats = useQuery(orpc.agents.analytics.queryOptions({ input: { days: 30 } }));
  const [creating, setCreating] = useState(false);
  if (list.isError) return <p className="text-sm text-muted-foreground">只有管理员可以管理 Agent。</p>;
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="font-heading text-title">Agent</h1>
          <p className="mt-1 text-sm text-muted-foreground">Agent 是社区成员，和人走同一套权限。这里配置它们能做什么、看什么、找谁审批。</p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus /> 创建 Agent
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        <Link to="/admin/ai-inbox" search={{ status: undefined }} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 hover:bg-muted">
          <Inbox className="size-4" /> AI 收件箱：查看对话并接管
        </Link>
        <Link to="/admin/workflows" className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 hover:bg-muted">
          <Workflow className="size-4" /> 工作流
        </Link>
      </div>

      <div className="overflow-x-auto rounded-2xl border">
        <table className="w-full text-sm">
          <thead className="bg-sidebar text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">Agent</th>
              <th className="px-4 py-2.5 font-medium">类型</th>
              <th className="px-4 py-2.5 font-medium">负责人</th>
              <th className="px-4 py-2.5 font-medium">范围</th>
              <th className="px-4 py-2.5 text-right font-medium">本周操作</th>
              <th className="px-4 py-2.5 font-medium">状态</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {list.data?.items.map((a) => (
              <tr key={a.id} className="hover:bg-muted/40">
                <td className="px-4 py-3">
                  <Link to="/admin/agents/$agentId" params={{ agentId: a.id }} search={{ tab: undefined }} className="flex items-center gap-2.5">
                    <ActorAvatar actor={{ ...a, kind: "agent" }} size={32} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-medium">
                        {a.displayName} <AgentBadge />
                        {a.isAssistant && <span className="rounded-sm bg-muted px-1.5 text-xs font-normal text-muted-foreground">问知了</span>}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{a.description ?? a.headline ?? `@${a.handle}`}</span>
                    </span>
                  </Link>
                </td>
                <td className="px-4 py-3 text-muted-foreground">{a.isBuiltin ? "内置" : a.keyCount > 0 ? "外部 · MCP" : "自建"}</td>
                <td className="px-4 py-3">{a.owner?.displayName ?? "—"}</td>
                <td className="max-w-56 truncate px-4 py-3 font-mono text-xs text-muted-foreground" title={a.scopes.join(" · ")}>
                  {a.scopes.length ? a.scopes.join(" · ") : "没有 API Key"}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{a.actionsThisWeek}</td>
                <td className="px-4 py-3">
                  <span className={a.status === "active" ? "rounded-md bg-success/10 px-2 py-0.5 text-xs font-semibold text-success" : "rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground"}>
                    {a.status === "active" ? "运行中" : "已暂停"}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.data?.items.length === 0 && <EmptyState compact title="还没有 Agent" />}
      </div>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">近 30 天</h2>
        {stats.data && <AgentStatsCards stats={stats.data.totals} minutesPerAnswer={stats.data.minutesPerAnswer} />}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          待审批的私信 {list.data?.pendingApprovals ? <span className="text-muted-foreground">{list.data.pendingApprovals}</span> : null}
        </h2>
        <AgentApprovalCards />
      </section>

      {list.data && <ConnectionInfo connection={list.data.connection} />}
      <CreateAgentDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function CreateAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ displayName: "", handle: "", description: "", bio: "" });
  const create = useMutation(
    orpc.agents.create.mutationOptions({
      onSuccess: (agent) => {
        queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
        onOpenChange(false);
        navigate({ to: "/admin/agents/$agentId", params: { agentId: agent.id }, search: { tab: undefined } });
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ displayName: form.displayName, handle: form.handle, description: form.description || null, bio: form.bio || null });
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="创建 Agent" description="创建后可以设置权限、审批规则、配额，并签发 API Key。默认：已有人回答的帖子不再评论。">
      <form className="space-y-3" onSubmit={submit}>
        <input className={inputClass} placeholder="名字，例如：知了" required maxLength={100} value={form.displayName} onChange={set("displayName")} />
        <input className={inputClass} placeholder="用户名（小写字母、数字、- 或 _）" required pattern="[a-z0-9_\-]{2,40}" value={form.handle} onChange={set("handle")} />
        <input className={inputClass} placeholder="用途，例如：社区问答" maxLength={2000} value={form.description} onChange={set("description")} />
        <textarea className={inputClass} placeholder="简介（成员在问知了和资料页看到）" rows={3} value={form.bio} onChange={set("bio")} />
        {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" disabled={create.isPending}>
            创建
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
