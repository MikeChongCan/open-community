import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/workflows")({ component: WorkflowsAdmin });

type Workflow = Awaited<ReturnType<Client["workflows"]["list"]>>["items"][number];
type TriggerKind = Workflow["trigger"]["kind"];
type ActionKind = Workflow["action"]["kind"];

const TRIGGERS: Record<TriggerKind, string> = { member_joined: "新成员加入", post_created: "空间里有新帖", keyword: "命中关键词", event_ended: "活动结束" };
const ACTIONS: Record<ActionKind, { label: string; hint: string }> = {
  agent_comment: { label: "Agent 评论", hint: "在帖子下回答；已有人回答时按 Agent 的规则跳过" },
  ai_flag: { label: "AI 举报", hint: "交给审核收件箱，由人决定" },
  ai_retitle: { label: "AI 改标题", hint: "生成标题建议，由版主采纳" },
  ai_topic: { label: "AI 打话题", hint: "从空间话题里挑选，由版主采纳" },
  agent_dm: { label: "Agent 私信", hint: "多人或需审批时生成审批卡片；拒收 Agent 私信的成员会被跳过" },
};
const RUN_STATUS = { done: "已完成", suggested: "待人决定", skipped: "已跳过", failed: "失败" } as const;
const date = (d: Date | string) => new Date(d).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Admin: workflows (a trigger and one agent action) and their run log. */
function WorkflowsAdmin() {
  const list = useQuery({ ...orpc.workflows.list.queryOptions(), retry: false });
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  if (list.isError) return <p className="text-sm text-muted-foreground">只有管理员可以管理工作流。</p>;
  const spaceName = (id?: string | null) => (id ? (spaces.data?.spaces.find((s) => s.id === id)?.name ?? "某个空间") : "所有空间");
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">工作流</h1>
        <p className="mt-1 text-sm text-muted-foreground">一个触发条件 + 一个 Agent 动作。改动内容的动作只生成建议或审批卡片；没有配置语言模型时使用模板和关键词匹配。</p>
      </div>
      <div className="space-y-3">
        {list.data?.items.length === 0 && <EmptyState compact title="还没有工作流" />}
        {list.data?.items.map((w) => (
          <WorkflowRow key={w.id} workflow={w} where={"spaceId" in w.trigger ? spaceName(w.trigger.spaceId) : null} />
        ))}
      </div>
      {list.data && <NewWorkflow actions={list.data.actions as Record<TriggerKind, ActionKind[]>} />}
    </div>
  );
}

function WorkflowRow({ workflow: w, where }: { workflow: Workflow; where: string | null }) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.workflows.key() });
  const update = useMutation(orpc.workflows.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.workflows.delete.mutationOptions({ onSuccess: invalidate }));
  const [open, setOpen] = useState(false);
  const runs = useQuery({ ...orpc.workflows.runs.queryOptions({ input: { workflowId: w.id, limit: 20 } }), enabled: open });
  const total = Object.values(w.runs).reduce((a, b) => a + (b ?? 0), 0);
  return (
    <div className="space-y-3 rounded-2xl border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <ActorAvatar actor={w.agent} size={32} />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{w.name}</p>
          <p className="text-meta text-muted-foreground">
            当{TRIGGERS[w.trigger.kind]}
            {where ? `（${where}）` : ""}
            {w.trigger.kind === "keyword" ? `：${w.trigger.keywords.join("、")}` : ""} → {w.agent.displayName} {ACTIONS[w.action.kind].label}
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={w.enabled} disabled={update.isPending} onChange={(e) => update.mutate({ workflowId: w.id, enabled: e.target.checked })} /> 启用
        </label>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
          运行记录 {total}
        </Button>
        <Button size="icon" variant="ghost" className="text-destructive" aria-label="删除" onClick={() => confirm(`删除工作流「${w.name}」？`) && remove.mutate({ workflowId: w.id })}>
          <Trash2 />
        </Button>
      </div>
      {open && (
        <div className="divide-y rounded-xl bg-muted/50">
          {runs.data?.items.length === 0 && <p className="p-3 text-xs text-muted-foreground">还没有运行过。</p>}
          {runs.data?.items.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs">
              <span className={cn("w-16 font-medium", r.status === "failed" && "text-destructive", r.status === "done" && "text-success")}>{RUN_STATUS[r.status]}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {r.detail}
                {r.generated ? " · AI 生成" : ""}
              </span>
              <span className="text-muted-foreground">{date(r.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function NewWorkflow({ actions }: { actions: Record<TriggerKind, ActionKind[]> }) {
  const queryClient = useQueryClient();
  const agents = useQuery(orpc.agents.list.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [name, setName] = useState("");
  const [agentId, setAgentId] = useState("");
  const [trigger, setTrigger] = useState<TriggerKind>("post_created");
  const [spaceId, setSpaceId] = useState("");
  const [keywords, setKeywords] = useState("");
  const [action, setAction] = useState<ActionKind>("agent_comment");
  const [text, setText] = useState("");
  const create = useMutation(
    orpc.workflows.create.mutationOptions({
      onSuccess: () => {
        setName("");
        setText("");
        setKeywords("");
        return queryClient.invalidateQueries({ queryKey: orpc.workflows.key() });
      },
    }),
  );
  const allowed = actions[trigger] ?? [];
  const chosen = allowed.includes(action) ? action : allowed[0]!;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const space = spaceId || null;
    const t =
      trigger === "member_joined"
        ? { kind: trigger }
        : trigger === "keyword"
          ? { kind: trigger, keywords: keywords.split(/[,，、\s]+/).filter(Boolean), spaceId: space }
          : { kind: trigger, spaceId: space };
    const a =
      chosen === "agent_dm" ? { kind: chosen, text } : chosen === "agent_comment" ? { kind: chosen, text: text || null } : chosen === "ai_flag" ? { kind: chosen } : { kind: chosen };
    create.mutate({ name, agentId: agentId || agents.data!.items[0]!.id, trigger: t, action: a } as Parameters<typeof create.mutate>[0]);
  };
  return (
    <form className="space-y-3 rounded-2xl border p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">新建工作流</h2>
      <input className={inputClass} placeholder="名称，例如：新帖自动回答" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">当</span>
          <select className={inputClass} value={trigger} onChange={(e) => setTrigger(e.target.value as TriggerKind)}>
            {(Object.keys(TRIGGERS) as TriggerKind[]).map((k) => (
              <option key={k} value={k}>
                {TRIGGERS[k]}
              </option>
            ))}
          </select>
        </label>
        {trigger !== "member_joined" && (
          <label className="space-y-1 text-sm">
            <span className="font-medium">空间</span>
            <select className={inputClass} value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
              <option value="">所有空间</option>
              {spaces.data?.spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {trigger === "keyword" && <input className={inputClass} placeholder="关键词，用逗号或空格分隔（帖子和评论都会匹配）" required value={keywords} onChange={(e) => setKeywords(e.target.value)} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-medium">由</span>
          <select className={inputClass} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            {agents.data?.items.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="font-medium">做</span>
          <select className={inputClass} value={chosen} onChange={(e) => setAction(e.target.value as ActionKind)}>
            {allowed.map((k) => (
              <option key={k} value={k}>
                {ACTIONS[k].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="text-xs text-muted-foreground">{ACTIONS[chosen].hint}</p>
      {(chosen === "agent_comment" || chosen === "agent_dm") && (
        <textarea
          className={inputClass}
          rows={3}
          required={chosen === "agent_dm"}
          placeholder={chosen === "agent_dm" ? "{名字}，欢迎来到{社区名}！" : "留空：根据 Agent 能看到的社区内容回答；也可以写模板，如「欢迎 {名字}！」"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending || !agents.data?.items.length}>
        创建
      </Button>
    </form>
  );
}
