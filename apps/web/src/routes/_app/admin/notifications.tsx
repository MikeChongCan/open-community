import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { NOTIFICATION_CATEGORY_LABELS, type Client } from "@terminus/client";
import { Bot } from "lucide-react";
import { useEffect, useState } from "react";
import { NotificationMatrix, type MatrixRow } from "@/components/notification-matrix";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { Skeleton } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";

type Tab = "defaults" | "digest";
type Defaults = Awaited<ReturnType<Client["notifications"]["defaults"]>>;
type Category = Defaults["categories"][number]["category"];

export const Route = createFileRoute("/_app/admin/notifications")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: search.tab === "digest" ? "digest" : undefined }),
  component: AdminNotifications,
});

/** Admin: notification defaults for new members (with reset per space), and the weekly digest. */
function AdminNotifications() {
  const { tab = "defaults" } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">通知与摘要</h1>
        <p className="mt-1 text-sm text-muted-foreground">新成员的默认通知设置，以及每周精选邮件。</p>
      </div>
      <div className="flex gap-1">
        {(["defaults", "digest"] as const).map((t) => (
          <Button key={t} size="sm" variant={tab === t ? "secondary" : "ghost"} onClick={() => navigate({ search: { tab: t === "defaults" ? undefined : t } })}>
            {t === "defaults" ? "默认设置" : "每周精选"}
          </Button>
        ))}
      </div>
      {tab === "defaults" ? <DefaultsPanel /> : <DigestPanel />}
    </div>
  );
}

function DefaultsPanel() {
  const queryClient = useQueryClient();
  const defaults = useQuery(orpc.notifications.defaults.queryOptions());
  const onSuccess = (data: Defaults) => queryClient.setQueryData(orpc.notifications.defaults.queryKey(), data);
  const update = useMutation(orpc.notifications.updateDefaults.mutationOptions({ onSuccess }));
  const reset = useMutation(orpc.notifications.resetSpace.mutationOptions());
  const [resetDone, setResetDone] = useState<{ spaceId: string; count: number } | null>(null);
  const d = defaults.data;
  if (!d) return <Skeleton className="h-40 rounded-2xl" />;
  const note = (custom: boolean) => (custom ? "已自定义" : "内置默认");

  const categoryRows: MatrixRow[] = d.categories.map((c) => ({
    key: c.category,
    label: c.category === "new_posts" ? "新帖子（所有空间）" : NOTIFICATION_CATEGORY_LABELS[c.category].label,
    description: NOTIFICATION_CATEGORY_LABELS[c.category].description,
    value: c,
    locked: c.mandatory ? ["inApp", "email"] : undefined,
    note: note(c.custom),
  }));
  const spaceRows: MatrixRow[] = d.spaces.map((s) => ({
    key: s.spaceId,
    label: `${s.emoji ?? "#"} ${s.name}`,
    value: s,
    note: s.custom ? "已自定义" : "同“新帖子”",
    description: (
      <button
        type="button"
        className="text-meta text-accent-foreground hover:underline disabled:opacity-50"
        disabled={reset.isPending}
        onClick={() => {
          if (!confirm(`把所有成员在「${s.name}」的新帖子设置重置为默认？成员自己的选择会被清除。`)) return;
          reset.mutate({ spaceId: s.spaceId }, { onSuccess: (r) => setResetDone({ spaceId: s.spaceId, count: r.reset }) });
        }}
      >
        {resetDone?.spaceId === s.spaceId ? `已重置 ${resetDone.count} 位成员` : "把成员重置为默认"}
      </button>
    ),
  }));
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h2 className="text-body font-semibold">通知类型</h2>
        <p className="text-meta text-muted-foreground">适用于新成员和从未改过这一项的成员。系统通知的站内和邮件不能关闭。</p>
        <NotificationMatrix
          rows={categoryRows}
          disabled={update.isPending}
          onChange={(row, c, v) => {
            const current = d.categories.find((x) => x.category === row.key)!;
            update.mutate({ categories: [{ category: row.key as Category, inApp: current.inApp, email: current.email, push: current.push, [c]: v }] });
          }}
        />
      </section>
      <section className="space-y-3">
        <h2 className="text-body font-semibold">按空间：新帖子</h2>
        <NotificationMatrix
          rows={spaceRows}
          disabled={update.isPending}
          onChange={(row, c, v) => {
            const current = d.spaces.find((x) => x.spaceId === row.key)!;
            update.mutate({ spaces: [{ spaceId: row.key, inApp: current.inApp, email: current.email, push: current.push, [c]: v }] });
          }}
        />
      </section>
      {(update.error || reset.error) && <p className="text-sm text-destructive">{(update.error ?? reset.error)!.message}</p>}
    </div>
  );
}

const SECTIONS = { hotPosts: "热门帖子", hotComments: "热门评论", events: "活动", newMembers: "新成员", stats: "本周数据" } as const;

function DigestPanel() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.notifications.digestSettings.queryOptions());
  const preview = useQuery(orpc.notifications.digestPreview.queryOptions({ input: {} }));
  const update = useMutation(
    orpc.notifications.updateDigestSettings.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(orpc.notifications.digestSettings.queryKey(), data);
        queryClient.invalidateQueries({ queryKey: orpc.notifications.digestPreview.key() });
      },
    }),
  );
  const [title, setTitle] = useState("");
  const [intro, setIntro] = useState("");
  const s = settings.data;
  useEffect(() => {
    if (s) {
      setTitle(s.title);
      setIntro(s.intro);
    }
  }, [s]);
  if (!s) return <Skeleton className="h-40 rounded-2xl" />;
  const p = preview.data;
  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 size-4 accent-primary" checked={s.enabled} disabled={update.isPending} onChange={(e) => update.mutate({ enabled: e.target.checked })} />
          <span>
            发送每周精选
            <span className="block text-meta text-muted-foreground">
              每周一按成员所在空间个性化发送。7 天内新帖少于 {s.rules.minNewPosts} 篇、还在入群流程中、或选择了不接收的成员不会收到。
            </span>
          </span>
        </label>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">标题与引言</h2>
        <input className="h-10 w-full rounded-[10px] border border-input bg-background px-3 text-sm" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        <textarea
          className="min-h-24 w-full rounded-[10px] border border-input bg-background p-3 text-sm"
          placeholder="写几句本周的开场白（可以交给摘要员 Agent 起草）"
          value={intro}
          maxLength={2000}
          onChange={(e) => setIntro(e.target.value)}
        />
        {s.introBy && (
          <p className="flex items-center gap-1 text-meta text-muted-foreground">
            {s.introBy.kind === "agent" && <Bot className="size-3.5" />}引言由 {s.introBy.displayName} 撰写
            {s.introBy.kind === "agent" && (
              <AgentBadge />
            )}
          </p>
        )}
        <Button size="sm" disabled={update.isPending || (title === s.title && intro === s.intro)} onClick={() => update.mutate({ title, intro })}>
          保存
        </Button>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">区块</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(SECTIONS) as (keyof typeof SECTIONS)[]).map((k) => (
            <label key={k} className="flex items-center gap-3 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={s.sections[k]} disabled={update.isPending} onChange={(e) => update.mutate({ sections: { [k]: e.target.checked } })} />
              {SECTIONS[k]}
            </label>
          ))}
        </div>
        <p className="text-meta text-muted-foreground">
          热门帖子评分 = {s.rules.commentWeight} × 评论 + {s.rules.likeWeight === 1 ? "" : `${s.rules.likeWeight} × `}点赞，置顶帖 +{s.rules.pinnedBoost}。不进动态的空间和帖子不会出现在精选里。
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">预览（以你的空间为例）</h2>
        {p && (
          <div className="space-y-4 rounded-2xl border px-7 py-6">
            {p.skipped && (
              <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
                {p.skipped === "not_enough_posts" ? `本周你的空间只有 ${p.newPostCount} 篇新帖，这一期不会发给你。` : p.skipped === "disabled" ? "每周精选已关闭。" : "这一期不会发给你。"}
              </p>
            )}
            <h3 className="font-heading text-title-sm">{p.title}</h3>
            {p.intro && <p className="text-body whitespace-pre-wrap">{p.intro}</p>}
            {p.hotPosts && p.hotPosts.length > 0 && (
              <ol className="space-y-2">
                {p.hotPosts.map((post) => (
                  <li key={post.id} className="text-sm">
                    <span className="font-medium">{post.title ?? post.excerpt}</span>
                    <span className="block text-meta text-muted-foreground">
                      {post.spaceName} · {post.comments} 评论 · {post.likes} 赞{post.pinned ? " · 置顶" : ""} · 评分 {post.score}
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {p.hotComments && p.hotComments.length > 0 && (
              <div className="space-y-1 text-sm">
                <p className="font-medium">热门评论</p>
                {p.hotComments.map((c) => (
                  <p key={c.id} className="text-muted-foreground">
                    {c.author?.displayName ?? "成员"}：{c.excerpt}（{c.likes} 赞）
                  </p>
                ))}
              </div>
            )}
            {p.newMembers && p.newMembers.count > 0 && (
              <p className="text-sm">新成员：{p.newMembers.people.map((m) => m.displayName).join("、")}{p.newMembers.count > p.newMembers.people.length ? ` 等 ${p.newMembers.count} 人` : ""}</p>
            )}
            {p.stats && (
              <p className="text-meta text-muted-foreground">
                本周 {p.stats.newPosts} 篇新帖 · {p.stats.newComments} 条评论 · {p.stats.newMembers} 位新成员
              </p>
            )}
          </div>
        )}
      </section>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}
