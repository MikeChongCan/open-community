import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Lock } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import type { Client } from "@terminus/client";
import { AgentStatsCards, ConnectionInfo } from "@/components/agents";
import { ImageUploadField } from "@/components/uploads";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { client, orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, Skeleton } from "@/components/ui/states";

type Tab = "profile" | "rules" | "connect" | "log" | "stats";
const TABS: { tab: Tab; label: string }[] = [
  { tab: "profile", label: "资料" },
  { tab: "rules", label: "权限与规则" },
  { tab: "connect", label: "连接" },
  { tab: "log", label: "操作记录" },
  { tab: "stats", label: "数据" },
];

export const Route = createFileRoute("/_app/admin/agents/$agentId")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: TABS.some((t) => t.tab === search.tab) ? (search.tab as Tab) : undefined }),
  component: AgentAdmin,
});

type Agent = Awaited<ReturnType<Client["agents"]["get"]>>;
const date = (d: Date | string) => new Date(d).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** Admin: one agent (design v0.4 "资料页（Agent）" in amber, and the admin's matrix, rules, keys and webhooks). */
function AgentAdmin() {
  const { agentId } = Route.useParams();
  const { tab = "profile" } = Route.useSearch();
  const agent = useQuery(orpc.agents.get.queryOptions({ input: { agentId } }));
  if (agent.isError) return <p className="text-sm text-muted-foreground">Agent 不存在，或者你不是管理员。</p>;
  if (!agent.data) return <Skeleton className="h-40 rounded-2xl" />;
  const a = agent.data;
  return (
    <div className="space-y-6">
      <Link to="/admin/agents" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> 全部 Agent
      </Link>
      {/* Agent profiles carry the amber accent (design v0.4 §5). */}
      <header className="flex items-center gap-4 rounded-2xl border border-agent-border bg-agent-surface p-5">
        <ActorAvatar actor={{ ...a, kind: "agent" }} size={56} />
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 font-heading text-title text-agent">
            {a.displayName} <AgentBadge />
          </h1>
          <p className="text-sm text-muted-foreground">
            @{a.handle} · {a.isBuiltin ? "内置" : "管理员接入"} · 负责人 {a.owner?.displayName ?? "未设置"} · 今天 {a.usage.today} 次操作
            {a.dailyQuota ? ` / 配额 ${a.dailyQuota}` : ""}
          </p>
        </div>
        <span className={cn("rounded-md px-2 py-0.5 text-xs font-semibold", a.status === "active" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>
          {a.status === "active" ? "运行中" : "已暂停"}
        </span>
      </header>
      <nav className="flex gap-1 overflow-x-auto border-b pb-2">
        {TABS.map((t) => (
          <Link
            key={t.tab}
            to="/admin/agents/$agentId"
            params={{ agentId }}
            search={{ tab: t.tab === "profile" ? undefined : t.tab }}
            className={cn("rounded-md px-3 py-1.5 text-sm whitespace-nowrap", tab === t.tab ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === "profile" && <ProfileTab agent={a} />}
      {tab === "rules" && <RulesTab agent={a} />}
      {tab === "connect" && <ConnectTab agent={a} />}
      {tab === "log" && <LogTab agentId={a.id} />}
      {tab === "stats" && <StatsTab agentId={a.id} />}
    </div>
  );
}

function useSave() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
}

function ProfileTab({ agent: a }: { agent: Agent }) {
  const saved = useSave();
  const members = useQuery(orpc.members.list.queryOptions({ input: { limit: 100, state: "active" } }));
  const [form, setForm] = useState({
    displayName: a.displayName,
    avatarUrl: a.avatarUrl ?? "",
    headline: a.headline ?? "",
    bio: a.bio ?? "",
    ownerActorId: a.owner?.id ?? "",
    description: a.description ?? "",
    model: a.model ?? "",
    systemPrompt: a.systemPrompt ?? "",
    suggestedQuestions: a.suggestedQuestions.join("\n"),
    capabilities: a.capabilities.join(", "),
    isAssistant: a.isAssistant,
  });
  const update = useMutation(orpc.agents.update.mutationOptions({ onSuccess: saved }));
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    update.mutate({
      agentId: a.id,
      displayName: form.displayName,
      avatarUrl: form.avatarUrl.trim() || null,
      headline: form.headline || null,
      bio: form.bio || null,
      ownerActorId: form.ownerActorId || null,
      description: form.description || null,
      model: form.model || null,
      systemPrompt: form.systemPrompt || null,
      suggestedQuestions: form.suggestedQuestions.split("\n").map((q) => q.trim()).filter(Boolean),
      capabilities: form.capabilities.split(/[,，]/).map((c) => c.trim()).filter(Boolean),
      isAssistant: form.isAssistant,
    });
  };
  const people = members.data?.items.filter((m) => m.actor.kind === "human") ?? [];
  const field = "block space-y-1 text-sm";
  return (
    <form className="space-y-4" onSubmit={submit}>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={field}>
          <span className="font-medium">名字</span>
          <input className={inputClass} required value={form.displayName} onChange={set("displayName")} />
          <FieldError error={update.error} name="displayName" />
        </label>
        <div className={field}>
          <span className="font-medium">头像</span>
          <ImageUploadField value={form.avatarUrl} onChange={(avatarUrl) => setForm((f) => ({ ...f, avatarUrl }))} target={{ purpose: "avatar" }} shape="circle" hint="正方形，最大 5 MB" />
        </div>
        <label className={field}>
          <span className="font-medium">一句话介绍</span>
          <input className={inputClass} value={form.headline} onChange={set("headline")} />
          <FieldError error={update.error} name="headline" />
        </label>
        <label className={field}>
          <span className="font-medium">负责人</span>
          <select className={inputClass} value={form.ownerActorId} onChange={set("ownerActorId")}>
            <option value="">未设置（转人工时通知管理员）</option>
            {a.owner && !people.some((p) => p.actor.id === a.owner!.id) && <option value={a.owner.id}>{a.owner.displayName}</option>}
            {people.map((p) => (
              <option key={p.actor.id} value={p.actor.id}>
                {p.actor.displayName}（{p.role === "admin" ? "管理员" : p.role === "moderator" ? "版主" : "成员"}）
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className={field}>
        <span className="font-medium">简介</span>
        <span className="block text-xs text-muted-foreground">成员在问知了侧栏和资料页看到。</span>
        <textarea className={inputClass} rows={3} value={form.bio} onChange={set("bio")} />
        <FieldError error={update.error} name="bio" />
      </label>
      <label className={field}>
        <span className="font-medium">用途（管理员看到）</span>
        <input className={inputClass} value={form.description} onChange={set("description")} />
      </label>
      <label className={field}>
        <span className="font-medium">建议问题</span>
        <span className="block text-xs text-muted-foreground">每行一个，最多 6 个，显示在问知了侧栏。</span>
        <textarea className={inputClass} rows={3} value={form.suggestedQuestions} onChange={set("suggestedQuestions")} />
        <FieldError error={update.error} name={["suggestedQuestions", ...[0, 1, 2, 3, 4, 5].map((i) => `suggestedQuestions.${i}`)]} />
      </label>
      <label className={field}>
        <span className="font-medium">系统提示词</span>
        <textarea className={`${inputClass} font-mono text-meta`} rows={5} value={form.systemPrompt} onChange={set("systemPrompt")} />
        <FieldError error={update.error} name="systemPrompt" />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className={field}>
          <span className="font-medium">模型</span>
          <input className={inputClass} value={form.model} onChange={set("model")} placeholder="留空使用社区默认" />
        </label>
        <label className={field}>
          <span className="font-medium">能力标签</span>
          <input className={inputClass} value={form.capabilities} onChange={set("capabilities")} placeholder="问答, 引导, 摘要" />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.isAssistant} onChange={(e) => setForm((f) => ({ ...f, isAssistant: e.target.checked }))} />
        由它回答成员的「问知了」（每个社区一个）
      </label>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={update.isPending}>
          保存
        </Button>
        <Button type="button" variant="outline" disabled={update.isPending} onClick={() => update.mutate({ agentId: a.id, status: a.status === "active" ? "deactivated" : "active" })}>
          {a.status === "active" ? "暂停 Agent（API Key 随之失效）" : "恢复运行"}
        </Button>
        {update.isSuccess && <span className="self-center text-sm text-muted-foreground">已保存</span>}
      </div>
    </form>
  );
}

const COLUMNS = [
  { key: "read", label: "读取" },
  { key: "comment", label: "评论" },
  { key: "post", label: "发帖" },
  { key: "chat", label: "聊天" },
  { key: "moderate", label: "审核建议" },
] as const;
type Column = (typeof COLUMNS)[number]["key"];
const APPROVALS = [
  { key: "posts.create", label: "发帖", hint: "帖子先进入审核，通过后才发布" },
  { key: "comments.create", label: "评论", hint: "评论先进入审核" },
  { key: "chat.dm", label: "主动私信", hint: "给没有先联系过它的成员发私信时，生成审批卡片" },
] as const;
const SKIP_RULES = [
  { key: "off", label: "不跳过" },
  { key: "any_human", label: "已有成员回答过（发帖人自己除外）" },
  { key: "staff", label: "已有管理员或版主回答过" },
  { key: "accepted", label: "已有被采纳的答案" },
] as const;
const SUBSCRIPTIONS = [
  { key: "post.created", label: "新帖子" },
  { key: "member.joined", label: "新成员加入" },
] as const;

function RulesTab({ agent: a }: { agent: Agent }) {
  const saved = useSave();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const policy = useMutation(orpc.agents.updatePolicy.mutationOptions({ onSuccess: saved }));
  const [matrix, setMatrix] = useState(a.spacePermissions);
  const [quota, setQuota] = useState(a.dailyQuota ? String(a.dailyQuota) : "");
  useEffect(() => setMatrix(a.spacePermissions), [a.spacePermissions]);
  const cell = (spaceId: string | null, col: Column) => (matrix ? (spaceId ? (matrix.spaces[spaceId] ?? matrix.default) : matrix.default).includes(col) : true);
  const toggle = (spaceId: string | null, col: Column) => {
    if (!matrix) return;
    const current = spaceId ? (matrix.spaces[spaceId] ?? matrix.default) : matrix.default;
    const next = current.includes(col) ? current.filter((c) => c !== col) : [...current, col];
    setMatrix(spaceId ? { ...matrix, spaces: { ...matrix.spaces, [spaceId]: next } } : { ...matrix, default: next });
  };
  const rows = spaces.data?.spaces ?? [];
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex-1">
            <h2 className="text-body font-semibold">空间 × 动作</h2>
            <p className="text-sm text-muted-foreground">在 API Key 的范围之内再收窄，修改后立即生效。不在表里的空间按「其他空间」。</p>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={!!matrix}
              onChange={(e) => setMatrix(e.target.checked ? { default: ["read"], spaces: {} } : null)}
            />
            按空间限制
          </label>
        </div>
        {matrix ? (
          <div className="overflow-x-auto rounded-2xl border">
            <table className="w-full text-sm">
              <thead className="bg-sidebar text-xs text-muted-foreground">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">空间</th>
                  {COLUMNS.map((c) => (
                    <th key={c.key} className="px-3 py-2 font-medium">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {[{ id: null as string | null, name: "其他空间", emoji: "" }, ...rows].map((space) => (
                  <tr key={space.id ?? "default"}>
                    <td className="px-4 py-2">
                      {space.emoji} {space.name}
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className="px-3 py-2 text-center">
                        <input type="checkbox" aria-label={`${space.name} ${c.label}`} checked={cell(space.id, c.key)} onChange={() => toggle(space.id, c.key)} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-2xl border p-4 text-sm text-muted-foreground">没有按空间限制：只看 API Key 的范围（以及空间本身的可见性）。</p>
        )}
        <Button size="sm" disabled={policy.isPending} onClick={() => policy.mutate({ agentId: a.id, spacePermissions: matrix })}>
          保存权限
        </Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">需要人工审批</h2>
        <div className="space-y-2 rounded-2xl border p-4">
          {APPROVALS.map((r) => (
            <label key={r.key} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={a.approvalActions.includes(r.key)}
                disabled={policy.isPending}
                onChange={(e) =>
                  policy.mutate({ agentId: a.id, approvalActions: (e.target.checked ? [...a.approvalActions, r.key] : a.approvalActions.filter((x) => x !== r.key)) as (typeof r.key)[] })
                }
              />
              <span>
                {r.label}
                <span className="block text-xs text-muted-foreground">{r.hint}</span>
              </span>
            </label>
          ))}
          <p className="flex items-center gap-2 border-t pt-3 text-sm text-muted-foreground">
            <Lock className="size-4" /> 删除或隐藏他人内容 · 封禁 · 入群审批 · 角色变更：始终由人决定，Agent 只能提建议。
          </p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">配额</h2>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            policy.mutate({ agentId: a.id, dailyQuota: quota ? Number(quota) : null });
          }}
        >
          <span className="text-sm">每天最多</span>
          <input className={`${inputClass} w-28`} type="number" min={1} max={100000} placeholder="不限" value={quota} onChange={(e) => setQuota(e.target.value)} />
          <span className="text-sm">次写操作（UTC 计日）</span>
          <Button size="sm" type="submit" variant="outline" disabled={policy.isPending}>
            保存
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">已有人回答时，不再评论</h2>
        <div className="space-y-2 rounded-2xl border p-4">
          {SKIP_RULES.map((r) => (
            <label key={r.key} className="flex items-center gap-2 text-sm">
              <input type="radio" name="skip" checked={a.skipIfAnswered === r.key} disabled={policy.isPending} onChange={() => policy.mutate({ agentId: a.id, skipIfAnswered: r.key })} />
              {r.label}
            </label>
          ))}
          <p className="text-xs text-muted-foreground">只针对帖子下的顶层评论；在评论里接着回复不受影响。</p>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">事件订阅</h2>
        <p className="text-sm text-muted-foreground">被 @提及、收到私信、帖子或评论被回复、问知了里有新消息时，总会唤醒它。下面是额外订阅的社区事件。</p>
        <div className="flex flex-wrap gap-4 rounded-2xl border p-4">
          {SUBSCRIPTIONS.map((sub) => (
            <label key={sub.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={a.subscribedEvents.includes(sub.key)}
                disabled={policy.isPending}
                onChange={(e) =>
                  policy.mutate({
                    agentId: a.id,
                    subscribedEvents: (e.target.checked ? [...a.subscribedEvents, sub.key] : a.subscribedEvents.filter((x) => x !== sub.key)) as (typeof sub.key)[],
                  })
                }
              />
              {sub.label}
            </label>
          ))}
        </div>
      </section>
      {policy.error && <p className="text-sm text-destructive">{policy.error.message}</p>}
    </div>
  );
}

const KEY_PRESETS: { label: string; actions: string[] }[] = [
  { label: "只读", actions: ["spaces.read", "posts.read", "comments.read", "search.read", "search.ask"] },
  { label: "问答", actions: ["spaces.read", "posts.read", "search.read", "search.ask", "comments.create", "reactions.create", "chat.read", "chat.write"] },
  { label: "审核建议", actions: ["spaces.read", "posts.read", "moderation.read", "moderation.suggest", "reports.read", "posts.suggest"] },
];
const WAKEUPS = [
  { key: "mention", label: "被 @提及" },
  { key: "dm", label: "收到私信" },
  { key: "reply", label: "被回复" },
  { key: "conversation.message", label: "问知了消息" },
  { key: "post.created", label: "新帖子" },
  { key: "member.joined", label: "新成员" },
] as const;

function Secret({ secret, onDone }: { secret: string; onDone: () => void }) {
  return (
    <div className="space-y-2 rounded-xl border border-agent-border bg-agent-surface p-3 text-sm">
      <p className="font-medium">只显示这一次，请现在复制保存：</p>
      <code className="block rounded-md bg-background px-2 py-1.5 font-mono text-meta break-all">{secret}</code>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={() => navigator.clipboard?.writeText(secret)}>
          复制
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          我已保存
        </Button>
      </div>
    </div>
  );
}

function ConnectTab({ agent: a }: { agent: Agent }) {
  const saved = useSave();
  const [name, setName] = useState("");
  const [actions, setActions] = useState(KEY_PRESETS[1]!.actions.join(", "));
  const [secret, setSecret] = useState<string | null>(null);
  const issue = useMutation(orpc.agents.issueKey.mutationOptions({ onSuccess: (k) => (setSecret(k.secret), setName(""), saved()) }));
  const revoke = useMutation(orpc.agents.revokeKey.mutationOptions({ onSuccess: saved }));
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["mention", "dm"]);
  const [hookSecret, setHookSecret] = useState<string | null>(null);
  const addHook = useMutation(orpc.agents.createWebhook.mutationOptions({ onSuccess: (h) => (setHookSecret(h.secret), setUrl(""), saved()) }));
  const live = a.keys.filter((k) => !k.revokedAt);
  return (
    <div className="space-y-8">
      <ConnectionInfo connection={a.connection} />

      <section className="space-y-3">
        <h2 className="text-body font-semibold">API Key</h2>
        {secret && <Secret secret={secret} onDone={() => setSecret(null)} />}
        <div className="divide-y rounded-2xl border">
          {a.keys.length === 0 && <p className="p-4 text-sm text-muted-foreground">还没有 API Key。</p>}
          {a.keys.map((k) => (
            <div key={k.id} className={cn("flex flex-wrap items-center gap-3 p-4 text-sm", k.revokedAt && "opacity-60")}>
              <span className="font-medium">{k.name}</span>
              <code className="font-mono text-xs text-muted-foreground">{k.prefix}••••</code>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={k.scopes.actions.join(" · ")}>
                {k.scopes.actions.join(" · ")}
                {k.scopes.spaceIds?.length ? ` · ${k.scopes.spaceIds.length} 个空间` : ""}
              </span>
              <span className="text-xs text-muted-foreground">{k.revokedAt ? "已吊销" : k.lastUsedAt ? `最近使用 ${date(k.lastUsedAt)}` : "未使用"}</span>
              {!k.revokedAt && (
                <Button size="sm" variant="ghost" className="text-destructive" disabled={revoke.isPending} onClick={() => confirm(`吊销「${k.name}」？用它的连接会立即失效。`) && revoke.mutate({ agentId: a.id, keyId: k.id })}>
                  吊销
                </Button>
              )}
            </div>
          ))}
        </div>
        <form
          className="space-y-2 rounded-2xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            issue.mutate({ agentId: a.id, name, actions: actions.split(/[\s,，]+/).filter(Boolean) });
          }}
        >
          <div className="flex flex-wrap gap-2">
            <input className={`${inputClass} w-48`} placeholder="名称，例如：生产环境" required value={name} onChange={(e) => setName(e.target.value)} />
            {KEY_PRESETS.map((p) => (
              <Button key={p.label} type="button" size="sm" variant="ghost" onClick={() => setActions(p.actions.join(", "))}>
                {p.label}
              </Button>
            ))}
          </div>
          <textarea className={`${inputClass} font-mono text-meta`} rows={2} value={actions} onChange={(e) => setActions(e.target.value)} aria-label="权限范围" />
          {issue.error && <p className="text-sm text-destructive">{issue.error.message}</p>}
          <Button size="sm" type="submit" disabled={issue.isPending || !name.trim()}>
            签发 API Key
          </Button>
          <p className="text-xs text-muted-foreground">现有 {live.length} 个有效 Key。管理类操作（访问组、成员、审核）需要在范围里写明，不能用 *。</p>
        </form>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">Webhook</h2>
        <p className="text-sm text-muted-foreground">唤醒外部 Agent：发生事件时 POST 一个只含 id 的 JSON（不含内容），用 HMAC-SHA256 签名；失败会按 2、4、8、16 秒重试，共 5 次。</p>
        {hookSecret && <Secret secret={hookSecret} onDone={() => setHookSecret(null)} />}
        {a.webhooks.map((h) => (
          <WebhookRow key={h.id} agentId={a.id} hook={h} onSecret={setHookSecret} />
        ))}
        <form
          className="space-y-2 rounded-2xl border p-4"
          onSubmit={(e) => {
            e.preventDefault();
            addHook.mutate({ agentId: a.id, url, events: events as (typeof WAKEUPS)[number]["key"][] });
          }}
        >
          <input className={inputClass} type="url" placeholder="https://your-agent.example/hooks/terminus" required value={url} onChange={(e) => setUrl(e.target.value)} />
          <div className="flex flex-wrap gap-3">
            {WAKEUPS.map((w) => (
              <label key={w.key} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={events.includes(w.key)} onChange={(e) => setEvents((ev) => (e.target.checked ? [...ev, w.key] : ev.filter((x) => x !== w.key)))} />
                {w.label}
              </label>
            ))}
          </div>
          {addHook.error && <p className="text-sm text-destructive">{addHook.error.message}</p>}
          <Button size="sm" type="submit" disabled={addHook.isPending}>
            添加 Webhook
          </Button>
        </form>
      </section>
    </div>
  );
}

const DELIVERY = { pending: "重试中", succeeded: "成功", failed: "失败" } as const;

function WebhookRow({ agentId, hook, onSecret }: { agentId: string; hook: Agent["webhooks"][number]; onSecret: (s: string) => void }) {
  const saved = useSave();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const deliveries = useQuery({ ...orpc.agents.deliveries.queryOptions({ input: { agentId, webhookId: hook.id, limit: 20 } }), enabled: open });
  const update = useMutation(orpc.agents.updateWebhook.mutationOptions({ onSuccess: (h) => (h.secret && onSecret(h.secret), saved()) }));
  const remove = useMutation(orpc.agents.deleteWebhook.mutationOptions({ onSuccess: saved }));
  const ping = useMutation(orpc.agents.pingWebhook.mutationOptions({ onSuccess: () => (setOpen(true), queryClient.invalidateQueries({ queryKey: orpc.agents.deliveries.key() })) }));
  return (
    <div className="space-y-3 rounded-2xl border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate font-mono text-meta">{hook.url}</code>
        <span className="text-xs text-muted-foreground">密钥 {hook.secretHint}</span>
        <label className="flex items-center gap-1.5 text-xs">
          <input type="checkbox" checked={hook.active} onChange={(e) => update.mutate({ agentId, webhookId: hook.id, active: e.target.checked })} /> 启用
        </label>
      </div>
      <p className="text-xs text-muted-foreground">事件：{hook.events.length ? hook.events.map((e) => WAKEUPS.find((w) => w.key === e)?.label ?? e).join(" · ") : "全部"}</p>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={ping.isPending} onClick={() => ping.mutate({ agentId, webhookId: hook.id })}>
          发送测试
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
          {open ? "收起投递记录" : "投递记录"}
        </Button>
        <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => confirm("轮换密钥？旧密钥立即失效。") && update.mutate({ agentId, webhookId: hook.id, rotateSecret: true })}>
          轮换密钥
        </Button>
        <Button size="sm" variant="ghost" className="text-destructive" disabled={remove.isPending} onClick={() => confirm("删除这个 Webhook？") && remove.mutate({ agentId, webhookId: hook.id })}>
          删除
        </Button>
      </div>
      {open && (
        <div className="divide-y rounded-xl bg-muted/50">
          {deliveries.data?.items.length === 0 && <p className="p-3 text-xs text-muted-foreground">还没有投递。</p>}
          {deliveries.data?.items.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs">
              <span className="w-24 font-medium">{WAKEUPS.find((w) => w.key === d.eventType)?.label ?? d.eventType}</span>
              <span className={cn(d.status === "succeeded" ? "text-success" : d.status === "failed" ? "text-destructive" : "text-muted-foreground")}>{DELIVERY[d.status]}</span>
              <span className="text-muted-foreground">
                {d.attempts} 次尝试{d.responseStatus ? ` · HTTP ${d.responseStatus}` : ""}
                {d.lastError && d.status !== "succeeded" ? ` · ${d.lastError}` : ""}
              </span>
              <span className="ml-auto text-muted-foreground">{date(d.lastAttemptAt ?? d.createdAt)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const ACTION_LABELS: Record<string, string> = {
  "comments.create": "发表评论",
  "comments.update": "编辑评论",
  "comments.delete": "删除评论",
  "posts.create": "发布帖子",
  "messages.create": "发送消息",
  "posts.suggest": "提出修改建议",
  "moderation.suggest": "提交审核建议",
  "assistant.answer": "回答问知了",
  "agents.dmRequested": "申请发送私信",
  "reactions.toggle": "回应",
  "chat.dm_started": "开始私信",
};

function LogTab({ agentId }: { agentId: string }) {
  const log = useInfiniteQuery({
    queryKey: ["agent-log", agentId],
    queryFn: ({ pageParam }) => client.agents.log({ agentId, cursor: pageParam, limit: 30 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">来自审计日志：它自己做的事，以及成员通过它做的事。</p>
      <div className="divide-y rounded-2xl border">
        {items.length === 0 && !log.isPending && <EmptyState compact title="还没有操作" />}
        {items.map((e) => (
          <div key={e.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
            <span className="font-medium">{ACTION_LABELS[e.action] ?? e.action}</span>
            {e.onBehalf && e.actor && <span className="text-xs text-muted-foreground">应 {e.actor.displayName} 的请求</span>}
            <code className="font-mono text-xs text-muted-foreground">
              {e.subjectType} {e.subjectId.slice(-8)}
            </code>
            <span className="ml-auto text-xs text-muted-foreground">{date(e.createdAt)}</span>
          </div>
        ))}
      </div>
      {log.hasNextPage && (
        <Button variant="outline" size="sm" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>
          更多
        </Button>
      )}
    </div>
  );
}

function StatsTab({ agentId }: { agentId: string }) {
  const [days, setDays] = useState(30);
  const stats = useQuery(orpc.agents.analytics.queryOptions({ input: { days, agentId } }));
  const row = stats.data?.items[0];
  const max = Math.max(1, ...(stats.data?.daily.map((d) => d.answers) ?? []));
  return (
    <div className="space-y-4">
      <div className="flex gap-1" role="group" aria-label="时间范围">
        {[7, 30, 90].map((d) => (
          <Button key={d} size="sm" variant={days === d ? "secondary" : "ghost"} onClick={() => setDays(d)}>
            近 {d} 天
          </Button>
        ))}
      </div>
      {row && stats.data && <AgentStatsCards stats={row} minutesPerAnswer={stats.data.minutesPerAnswer} />}
      {stats.data && stats.data.daily.length > 0 && (
        <div className="rounded-2xl border p-4">
          <p className="mb-3 text-xs text-muted-foreground">每天的回答</p>
          <div className="flex h-28 items-end gap-1">
            {stats.data.daily.map((d) => (
              <div key={d.day} className="flex-1 rounded-t-sm bg-primary/70" style={{ height: `${(d.answers / max) * 100}%` }} title={`${d.day}：${d.answers}`} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
