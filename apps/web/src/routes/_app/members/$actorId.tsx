import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { EyeOff, MessageCircle, MoreHorizontal, Pencil, Shield, UserX } from "lucide-react";
import { useState } from "react";
import { ActorAvatar, AgentBadge, UnclaimedBadge } from "@/components/actor";
import { ReportDialog } from "@/components/chat";
import { FieldValueView, FollowButton, Heatmap, MemberTags, MessageButton, OnlineText } from "@/components/members";
import { LevelProgress } from "@/components/levels";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, ErrorState, NotFound, Skeleton, SkeletonList } from "@/components/ui/states";
import { toast, undoToast } from "@/components/ui/toast";
import { errorCode } from "@/lib/api";
import { orpc } from "@/lib/api";
import { formatRelative } from "@/lib/posts";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/members/$actorId")({ component: Profile });

const ROLE = { admin: "管理员", moderator: "版主", member: null } as const;

/** 资料页 (design v0.4 §8): avatar, tags, fields, follow and message, 12-month heatmap, activity. Agent profiles get the amber header. */
function Profile() {
  const { actorId } = Route.useParams();
  const profile = useQuery(orpc.members.profile.queryOptions({ input: { actorId } }));
  const heatmap = useQuery(orpc.members.heatmap.queryOptions({ input: { actorId } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  if (profile.error) return errorCode(profile.error) === "NOT_FOUND" ? <NotFound /> : <ErrorState error={profile.error} onRetry={() => profile.refetch()} />;
  const p = profile.data;
  if (!p) return <Skeleton className="h-56 rounded-2xl" />;
  const agent = p.actor.kind === "agent";
  return (
    <div className="space-y-6">
      <section className={cn("space-y-4 rounded-2xl border p-6", agent && "border-agent-border bg-agent-surface")}>
        <div className="flex flex-wrap items-start gap-4">
          <ActorAvatar actor={p.actor} size={72} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-heading text-title">{p.actor.displayName}</h1>
              {agent && <AgentBadge tone="approval" />}
              {p.actor.unclaimed && <UnclaimedBadge />}
              {ROLE[p.role] && <span className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{ROLE[p.role]}</span>}
            </div>
            <p className="text-meta text-muted-foreground">@{p.actor.handle}</p>
            {p.actor.headline && <p className="text-body">{p.actor.headline}</p>}
            <MemberTags tags={p.actor.tags} className="pt-1" />
          </div>
          <div className="flex flex-col items-end gap-2">
            {p.isMe ? (
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/profile" />}>
                <Pencil /> 编辑资料
              </Button>
            ) : (
              <>
                <div className="flex items-center gap-1">
                  <FollowButton actorId={p.actor.id} following={p.isFollowing} />
                  <ProfileMenu actor={p.actor} staff={p.role !== "member"} />
                </div>
                <MessageButton actorId={p.actor.id} restriction={p.messageRestriction} />
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground">
          {!agent && !p.actor.unclaimed && <OnlineText online={p.online} />}
          <span>{p.joinedAt.toLocaleDateString("zh-CN", { year: "numeric", month: "long" })} 加入</span>
          <span>
            {p.followerCount} 关注者 · 关注了 {p.followingCount} 人
          </span>
          {p.showInDirectory === false && (
            <span className="inline-flex items-center gap-1">
              <EyeOff className="size-3.5" /> 不在成员目录中显示
            </span>
          )}
        </div>
        {p.level && (
          <div className="flex flex-wrap items-end gap-3">
            <Link to="/leaderboard" className="min-w-60 flex-1 hover:opacity-80">
              <LevelProgress level={p.level.level} points={p.level.points} />
            </Link>
            {isAdmin && !p.isMe && <ResetPoints actorId={p.actor.id} name={p.actor.displayName} points={p.level.points} />}
          </div>
        )}
        {agent && p.agent && (
          <p className="text-sm">
            {p.agent.description ?? "社区 Agent"}
            {p.agent.owner && <span className="text-muted-foreground"> · 负责人 {p.agent.owner.displayName}</span>}
          </p>
        )}
        {p.bio && <p className="text-body whitespace-pre-wrap">{p.bio}</p>}
      </section>

      {p.fields.length > 0 && (
        <section className="rounded-2xl border p-6">
          <dl className="grid gap-4 sm:grid-cols-2">
            {p.fields.map(({ field, value }) => (
              <div key={field.id} className="space-y-1 text-sm">
                <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                  {field.label}
                  {field.adminOnly && <Shield className="size-3" aria-label="仅管理员可见" />}
                </dt>
                <dd>
                  <FieldValueView type={field.type} value={value} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      {heatmap.data && (
        <section className="space-y-3 rounded-2xl border p-6">
          <h2 className="text-body font-semibold">活跃度</h2>
          <Heatmap data={heatmap.data} />
        </section>
      )}

      <Activity actorId={actorId} />
    </div>
  );
}

const ACTIVITY_TABS = { all: "全部", post: "帖子", comment: "评论" } as const;

/** Their posts and comments the viewer can read (nothing from spaces the viewer cannot see), with 全部 / 帖子 / 评论. */
function Activity({ actorId }: { actorId: string }) {
  const activity = useQuery(orpc.members.activity.queryOptions({ input: { actorId, limit: 30 } }));
  const [tab, setTab] = useState<keyof typeof ACTIVITY_TABS>("all");
  const items = activity.data?.items.filter((i) => tab === "all" || i.kind === tab) ?? [];
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-h2 font-semibold">动态</h2>
        <div className="flex gap-1" role="tablist">
          {(Object.keys(ACTIVITY_TABS) as (keyof typeof ACTIVITY_TABS)[]).map((t) => (
            <Button key={t} size="sm" role="tab" aria-selected={tab === t} variant={tab === t ? "secondary" : "ghost"} onClick={() => setTab(t)}>
              {ACTIVITY_TABS[t]}
            </Button>
          ))}
        </div>
      </div>
      {activity.isPending && <SkeletonList />}
      {activity.error && <ErrorState error={activity.error} onRetry={() => activity.refetch()} />}
      {activity.isSuccess && items.length === 0 && <EmptyState icon={MessageCircle} title={`还没有你能看到的${tab === "all" ? "帖子或评论" : ACTIVITY_TABS[tab]}`} />}
      <div className="space-y-3">
        {items.map((item) => (
          <Link key={item.id} to="/posts/$postId" params={{ postId: item.post.id }} className="block rounded-2xl border p-5 hover:bg-muted/40">
            <div className="flex items-center gap-1.5 text-meta text-muted-foreground">
              {item.kind === "comment" && <MessageCircle className="size-3.5" />}
              {item.kind === "post" ? "发布于" : "评论了"} {item.space.emoji ?? "#"} {item.space.name}
              {item.kind === "comment" && <span className="truncate">· {item.post.title}</span>}
              <span className="ml-auto shrink-0">{formatRelative(item.at)}</span>
            </div>
            {/* An untitled post's title is the start of its text; the text alone is enough then. */}
            {item.kind === "post" && item.post.title && item.post.title !== item.excerpt.slice(0, 60) && <p className="mt-1 font-heading text-h2">{item.post.title}</p>}
            <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap">{item.excerpt}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** 屏蔽 and 举报 on someone's profile (design: 资料页（人类成员）). Admins and moderators cannot be blocked. */
function ProfileMenu({ actor, staff }: { actor: { id: string; displayName: string }; staff: boolean }) {
  const queryClient = useQueryClient();
  const [reporting, setReporting] = useState(false);
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const blocked = !!blocks.data?.items.some((b) => b.actor.id === actor.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.members.key() }));
  const onError = (e: Error) => toast({ message: e.message, tone: "error" });
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => (refresh(), toast({ message: `已取消屏蔽 ${actor.displayName}` })), onError }));
  const block = useMutation(
    orpc.chat.block.mutationOptions({
      onSuccess: () => (refresh(), undoToast(`已屏蔽 ${actor.displayName}`, () => unblock.mutateAsync({ actorId: actor.id }))),
      onError,
    }),
  );
  return (
    <>
      <Menu label="更多" trigger={<MoreHorizontal className="size-4" />}>
        {!staff &&
          (blocked ? (
            <MenuItem onClick={() => unblock.mutate({ actorId: actor.id })}>取消屏蔽</MenuItem>
          ) : (
            <MenuItem hint="对方不能再私信你，也不会收到提示" onClick={() => confirm(`屏蔽 ${actor.displayName}？`) && block.mutate({ actorId: actor.id })}>
              <span className="inline-flex items-center gap-2">
                <UserX className="size-4" /> 屏蔽
              </span>
            </MenuItem>
          ))}
        <MenuItem danger onClick={() => setReporting(true)}>
          举报成员
        </MenuItem>
      </Menu>
      {reporting && <ReportDialog subject={{ type: "member", id: actor.id, label: actor.displayName }} open onOpenChange={setReporting} />}
    </>
  );
}

/** Admins: reset one member's points to 0 (the ledger keeps the history). */
function ResetPoints({ actorId, name, points }: { actorId: string; name: string; points: number }) {
  const queryClient = useQueryClient();
  const reset = useMutation(orpc.gamification.resetPoints.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  return (
    <span className="inline-flex flex-col items-end">
      <Button
        size="sm"
        variant="outline"
        disabled={points === 0 || reset.isPending}
        onClick={() => window.confirm(`把 ${name} 的积分清零？等级回到第 1 级，排行榜从现在重新计算。`) && reset.mutate({ actorId })}
      >
        积分清零
      </Button>
      {reset.error && <span className="mt-1 text-xs text-destructive">{reset.error.message}</span>}
    </span>
  );
}
