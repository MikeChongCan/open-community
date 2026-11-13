import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { NOTIFICATION_CATEGORY_LABELS, type Client } from "@terminus/client";
import { aggregate, NotificationMatrix, type Channel, type MatrixRow } from "@/components/notification-matrix";
import { orpc } from "@/lib/api";
import { Skeleton } from "@/components/ui/states";

type Prefs = Awaited<ReturnType<Client["notifications"]["preferences"]>>;
type Update = Parameters<Client["notifications"]["updatePreferences"]>[0];

export const Route = createFileRoute("/_app/settings/notifications")({ component: NotificationSettings });

/**
 * 通知设置 (design: 个人设置 · 通知矩阵): categories and joined spaces × in-app / email / push, apply to all spaces
 * or a space group, turn everything off, and the two digest emails. System rows are locked on.
 */
function NotificationSettings() {
  const queryClient = useQueryClient();
  const prefs = useQuery(orpc.notifications.preferences.queryOptions());
  const update = useMutation(
    orpc.notifications.updatePreferences.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.notifications.preferences.queryKey(), data),
    }),
  );
  const p = prefs.data;
  if (!p) return <Skeleton className="h-40 rounded-2xl" />;
  const save = (input: Update) => update.mutate(input);

  const categoryRows: MatrixRow[] = p.categories.map((c) => ({
    key: c.category,
    label: NOTIFICATION_CATEGORY_LABELS[c.category].label,
    description: NOTIFICATION_CATEGORY_LABELS[c.category].description,
    value: c,
    locked: c.mandatory ? ["inApp", "email"] : undefined,
  }));
  const spacesIn = (groupId?: string | null) => p.spaces.filter((s) => groupId === undefined || s.groupId === groupId);
  const groupRow = (key: string, label: string, spaces: Prefs["spaces"], emphasis = false): MatrixRow => ({
    key,
    label,
    emphasis,
    ...aggregate(spaces),
  });
  const spaceRows: MatrixRow[] = [
    groupRow("all", "应用到所有空间", p.spaces, true),
    ...p.spaceGroups.map((g) => groupRow(`group:${g.id}`, `空间组：${g.name}`, spacesIn(g.id), true)),
    ...p.spaces.map((s) => ({ key: s.spaceId, label: `${s.emoji ?? "#"} ${s.name}`, value: s, note: s.custom ? undefined : "默认" })),
  ];
  // One channel for several spaces at once (all, or a group): only that channel changes.
  const onSpace = (row: MatrixRow, channel: Channel, value: boolean) => {
    const targets = row.key === "all" ? p.spaces : row.key.startsWith("group:") ? spacesIn(row.key.slice(6)) : p.spaces.filter((s) => s.spaceId === row.key);
    save({ spaces: targets.map((s) => ({ spaceId: s.spaceId, [channel]: value })) });
  };

  const toggle = (key: "allOff" | "emailUnsubscribed" | "dailySummary" | "weeklyDigest", label: string, note: string) => (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1 size-4 accent-primary" checked={p[key]} disabled={update.isPending} onChange={(e) => save({ [key]: e.target.checked })} />
      <span>
        {label}
        <span className="block text-meta text-muted-foreground">{note}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-8">
      <div>
        <Link to="/notifications" search={{ tab: undefined }} className="text-sm text-muted-foreground hover:underline">
          ← 通知
        </Link>
        <h1 className="mt-2 font-heading text-title">通知设置</h1>
      </div>

      <section className="space-y-3">
        {toggle("allOff", "全部关闭", "不再收到任何可选通知。系统通知（审核结果、入群决定、关注的帖子等）仍会出现在站内并发送邮件。")}
        {toggle("emailUnsubscribed", "不接收可选邮件", "邮件里的一键退订会打开这一项。")}
      </section>

      <section className={`space-y-3 ${p.allOff ? "opacity-60" : ""}`}>
        <h2 className="text-body font-semibold">通知类型</h2>
        <NotificationMatrix rows={categoryRows} disabled={update.isPending || p.allOff} onChange={(row, c, v) => save({ categories: [{ category: row.key as Prefs["categories"][number]["category"], [c]: v }] })} />
      </section>

      <section className={`space-y-3 ${p.allOff ? "opacity-60" : ""}`}>
        <h2 className="text-body font-semibold">新帖子</h2>
        {p.spaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">加入空间后，可以在这里选择哪些空间的新帖子要通知你。</p>
        ) : (
          <NotificationMatrix rows={spaceRows} disabled={update.isPending || p.allOff} onChange={onSpace} />
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">邮件摘要</h2>
        {toggle("dailySummary", "每日未读汇总", "前一天没看的点赞、评论和提及，没有未读就不发。")}
        {toggle("weeklyDigest", "每周精选", "你所在空间本周的热门帖子、热门评论、活动和新成员。本周新帖少于 2 篇时不发。")}
      </section>
      <CommunityAgents />
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}

/** 社区 Agent (design v0.4 个人设置): what the community's agents do for me, and whether they may message me first. */
function CommunityAgents() {
  const dm = useQuery(orpc.chat.settings.queryOptions());
  const assistant = useQuery({ ...orpc.assistant.get.queryOptions(), retry: false });
  return (
    <section className="space-y-3">
      <h2 className="text-body font-semibold">社区 Agent</h2>
      <p className="text-sm text-muted-foreground">
        社区 Agent 由管理员接入和配置，每个都有负责人，所做的操作都有记录。
        {assistant.data && `「问知了」由 ${assistant.data.agent.displayName} 回答，只引用你能看到的内容；回答没帮上忙时可以转给负责人${assistant.data.owner ? ` ${assistant.data.owner.displayName}` : ""}。`}
      </p>
      {dm.data && (
        <p className="text-sm">
          Agent 主动私信我：<span className="font-medium">{dm.data.allowAgentDms ? "允许" : "只接收我主动联系过的 Agent"}</span>
          <Link to="/settings/messages" className="ml-2 text-accent-foreground hover:underline">
            修改
          </Link>
        </p>
      )}
    </section>
  );
}
