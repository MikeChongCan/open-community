import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";

type Stats = Awaited<ReturnType<Client["agents"]["analytics"]>>["totals"];
type Connection = Awaited<ReturnType<Client["agents"]["list"]>>["connection"];

const percent = (r: number | null) => (r == null ? "—" : `${Math.round(r * 100)}%`);
const duration = (minutes: number) => (minutes < 60 ? `${minutes} 分钟` : `${(minutes / 60).toFixed(minutes < 600 ? 1 : 0)} 小时`);

/** The agent dashboard's numbers: answers, helpful and hand-off rates, time saved. */
export function AgentStatsCards({ stats, minutesPerAnswer }: { stats: Stats; minutesPerAnswer: number }) {
  const tiles = [
    { label: "回答", value: String(stats.answers), hint: `对话 ${stats.conversationAnswers} · 评论 ${stats.commentAnswers}` },
    { label: "有帮助率", value: percent(stats.helpfulRate), hint: `👍 ${stats.helpful} · 👎 ${stats.unhelpful}` },
    { label: "转人工率", value: percent(stats.handoffRate), hint: `${stats.handoffs} / ${stats.conversations} 个对话` },
    { label: "估计节省", value: duration(stats.minutesSaved), hint: `写操作 ${stats.actions} 次` },
  ];
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-2xl border p-4">
            <p className="text-xs text-muted-foreground">{t.label}</p>
            <p className="mt-1 font-heading text-title tabular-nums">{t.value}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{t.hint}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        估计节省 = （没有被点「没帮助」、也没有转人工的对话回答 + Agent 在帖子下的回答）× {minutesPerAnswer} 分钟。
      </p>
    </div>
  );
}

/** Approval cards (amber, design v0.4 §5 rule 5): agent DMs that wait for a person. Send as written or edited, or not at all. */
export function AgentApprovalCards() {
  const cards = useQuery(orpc.agents.dmRequests.queryOptions({ input: { status: "pending", limit: 20 } }));
  if (cards.isError) return null;
  if (cards.data?.items.length === 0) return <p className="rounded-2xl border p-5 text-center text-sm text-muted-foreground">没有等待审批的私信。</p>;
  return (
    <div className="space-y-3">
      {cards.data?.items.map((card) => (
        <ApprovalCard key={card.id} card={card} />
      ))}
    </div>
  );
}

function ApprovalCard({ card }: { card: Awaited<ReturnType<Client["agents"]["dmRequests"]>>["items"][number] }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(card.text);
  const decide = useMutation(orpc.agents.decideDmRequest.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.agents.key() }) }));
  const names = card.recipients.map((r) => r.displayName).join("、") + (card.recipientCount > card.recipients.length ? ` 等 ${card.recipientCount} 人` : "");
  return (
    <div className="space-y-3 rounded-2xl border border-agent-border bg-agent-surface p-4">
      <div className="flex items-center gap-2.5">
        <ActorAvatar actor={card.agent} size={32} />
        <p className="min-w-0 flex-1 text-sm">
          <span className="font-medium text-agent">{card.agent.displayName}</span> 想给 <span className="font-medium">{names}</span> 发私信
          {card.reason && <span className="block text-xs text-muted-foreground">{card.reason}</span>}
        </p>
        <span className="text-xs text-muted-foreground">{new Date(card.createdAt).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <textarea className={`${inputClass} bg-background`} rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label="私信内容" />
      <p className="text-xs text-muted-foreground">{"{名字}"} 会换成每位成员的名字；拒收 Agent 私信的成员会被跳过。</p>
      {decide.error && <p className="text-sm text-destructive">{decide.error.message}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={decide.isPending || !text.trim()} onClick={() => decide.mutate({ requestId: card.id, decision: "send", text })}>
          发送
        </Button>
        <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ requestId: card.id, decision: "dismiss" })}>
          不发送
        </Button>
      </div>
    </div>
  );
}

/** How an admin connects an external agent: the MCP endpoint, the key header, wake-ups and their signature. */
export function ConnectionInfo({ connection }: { connection: Connection }) {
  const origin = window.location.origin;
  const rows = [
    ["MCP 端点", `${origin}${connection.mcpPath}`],
    ["传输", connection.transport],
    ["认证", connection.auth],
    ["工具命名", connection.toolNaming],
    ["事件流（SSE）", `${origin}${connection.eventsPath}`],
    ["Webhook 签名", connection.signatureHeader],
  ];
  return (
    <section className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-body font-semibold">连接外部 Agent（MCP）</h2>
      <p className="text-sm text-muted-foreground">MCP 只对管理员、版主和 Agent 开放。给 Agent 签发 API Key 后，用下面的地址连接；被 @、收到私信、有新帖时，可以通过事件流或 Webhook 唤醒它。</p>
      <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[8rem_1fr]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono text-meta break-all">{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
