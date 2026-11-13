import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, notificationConversation, notificationLabel, notificationPostId, flatPages, pageOptions, type Client } from "@terminus/client";
import { Bell, MoreHorizontal, Settings, Trash2 } from "lucide-react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { formatRelative } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { orpc } from "@/lib/api";

type Tab = keyof typeof NOTIFICATION_TAB_LABELS;
type Filter = (typeof NOTIFICATION_FILTER_CHIPS)[number]["key"];
type Item = Awaited<ReturnType<Client["notifications"]["list"]>>["items"][number];

export const Route = createFileRoute("/_app/notifications")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab; filter?: Filter } => ({
    tab: typeof search.tab === "string" && search.tab in NOTIFICATION_TAB_LABELS ? (search.tab as Tab) : undefined,
    filter: NOTIFICATION_FILTER_CHIPS.some((c) => c.key === search.filter && c.key !== "all") ? (search.filter as Filter) : undefined,
  }),
  component: Notifications,
});

/** The notification center (design: 通知分类 Tab, each with its unread count; 审核 only for admins and moderators). */
function Notifications() {
  const { tab: tabParam, filter = "all" } = Route.useSearch();
  // A filter chip looks across every tab (mentions are not in 收件箱), so it takes the 全部 tab.
  const tab: Tab = filter !== "all" ? "all" : (tabParam ?? "inbox");
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const isStaff = me.data?.role === "admin" || me.data?.role === "moderator";
  const counts = useQuery(orpc.notifications.counts.queryOptions());
  const list = useInfiniteQuery(orpc.notifications.list.infiniteOptions({ input: (cursor) => ({ limit: 50, tab, filter, cursor }), ...pageOptions, select: flatPages }));
  const markRead = useMutation(orpc.notifications.markRead.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.notifications.key() }) }));
  const remove = useMutation(
    orpc.notifications.delete.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
        toast({ message: "通知已删除" });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const removeRead = useMutation(
    orpc.notifications.deleteRead.mutationOptions({
      onSuccess: async ({ count }) => {
        await queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
        toast({ message: `已删除 ${count} 条已读通知` });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const items = list.data?.items ?? [];
  const tabs = (Object.keys(NOTIFICATION_TAB_LABELS) as Tab[]).filter((t) => t !== "moderation" || isStaff);
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-heading text-title">通知</h1>
        <div className="flex items-center gap-1">
          {items.some((n) => !n.readAt) && (
            <Button variant="ghost" size="sm" onClick={() => markRead.mutate({ tab, filter })}>
              全部已读
            </Button>
          )}
          <Menu label="更多通知操作" trigger={<MoreHorizontal className="size-4" />}>
            <MenuItem danger onClick={() => confirm("删除所有已读通知？此操作无法撤销。") && removeRead.mutate({})}>
              <span className="flex items-center gap-2"><Trash2 className="size-4" />删除已读通知</span>
            </MenuItem>
          </Menu>
          <Button variant="ghost" size="icon" aria-label="通知设置" nativeButton={false} render={<Link to="/settings/notifications" />}>
            <Settings />
          </Button>
        </div>
      </div>
      {/* One row: the tabs (收件箱 … 全部), then the type filters. 提及 and 全部 live only in the tabs, so no label repeats. */}
      <div className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label="通知分类">
        {tabs.map((t) => (
          <FilterChip
            key={t}
            active={filter === "all" && tab === t}
            count={counts.data?.[t] ?? 0}
            onClick={() => navigate({ search: { tab: t === "inbox" ? undefined : t } })}
          >
            {NOTIFICATION_TAB_LABELS[t]}
          </FilterChip>
        ))}
        <span className="mx-0.5 h-5 w-px shrink-0 bg-border" aria-hidden />
        {NOTIFICATION_FILTER_CHIPS.filter((c) => c.key !== "all" && c.key !== "mentions").map((c) => (
          <FilterChip key={c.key} active={filter === c.key} count={counts.data?.filters[c.key] ?? 0} onClick={() => navigate({ search: { tab: "all", filter: c.key } })}>
            {c.label}
          </FilterChip>
        ))}
      </div>
      <QueryState query={list} isEmpty={(d) => d.items.length === 0} empty={<EmptyTab tab={tab} filter={filter} />}>
        {() => (
          <div className="divide-y overflow-hidden rounded-2xl border">
            {items.map((n) => (
              <NotificationRow key={n.id} n={n} onDelete={() => confirm("删除这条通知？") && remove.mutate({ id: n.id })} />
            ))}
            <LoadMore query={list} className="flex justify-center py-3" />
          </div>
        )}
      </QueryState>
    </div>
  );
}

function FilterChip({ active, count, onClick, children }: { active: boolean; count: number; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      ref={(el) => {
        if (active) el?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      }}
      aria-pressed={active}
      className={cn("inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm", active ? "border-transparent bg-primary text-primary-foreground" : "hover:bg-muted")}
      onClick={onClick}
    >
      {children}
      {count > 0 && <span className={cn("rounded-full px-1.5 text-xs tabular-nums", active ? "bg-primary-foreground/20" : "bg-primary/10 text-primary")}>{count > 99 ? "99+" : count}</span>}
    </button>
  );
}

function EmptyTab({ tab, filter }: { tab: Tab; filter: Filter }) {
  const hint: Record<Tab, string> = {
    inbox: "有人回复、点赞或私信你时会出现在这里。",
    content: "你加入的空间有新帖子时会出现在这里，可以在通知设置里按空间调整。",
    mentions: "有人 @ 你时会出现在这里。",
    following: "关注一篇帖子后，它的新评论会出现在这里。",
    moderation: "入群申请、举报和待审内容会出现在这里。",
    all: "暂时没有通知。",
  };
  return (
    <EmptyState
      icon={Bell}
      title="没有新通知"
      description={filter === "all" ? hint[tab] : `这个分类下暂时没有通知。`}
      action={
        <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/notifications" />}>
          调整通知设置
        </Button>
      }
    />
  );
}

function NotificationRow({ n, onDelete }: { n: Item; onDelete: () => void }) {
  return (
    <div className={cn("flex items-center", !n.readAt && "bg-accent/40")}>
      <NotificationDestination n={n} />
      <span className="pr-2">
        <Menu label="通知操作" trigger={<MoreHorizontal className="size-4" />}>
          <MenuItem danger onClick={onDelete}>
            <span className="flex items-center gap-2"><Trash2 className="size-4" />删除通知</span>
          </MenuItem>
        </Menu>
      </span>
    </div>
  );
}

function NotificationDestination({ n }: { n: Item }) {
  const postId = notificationPostId(n);
  const detail = [n.data.spaceName, n.data.name, n.data.excerpt, n.data.subject].find((v): v is string => typeof v === "string" && !!v);
  const text = (
    <span className="flex gap-3">
      {n.actor ? <ActorAvatar actor={n.actor} size={36} showLevel={false} /> : <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Bell className="size-4" /></span>}
      <span className="min-w-0 flex-1">
      <span className="font-semibold">{n.actor?.displayName ?? "有人"}</span>
      {n.actor?.kind === "agent" && <AgentBadge className="mx-1 align-middle" />} {notificationLabel(n.type, n.data)}
      {/* Event reminders sent by an agent say so. */}
      {typeof n.data.sentBy === "string" && <span className="ml-1 text-xs text-muted-foreground">由 {n.data.sentBy} 发送</span>}
      {n.preview?.postTitle && <span className="block truncate font-medium">{n.preview.postTitle}</span>}
      {n.preview?.excerpt ? <span className="line-clamp-2 text-muted-foreground">{n.preview.excerpt}</span> : !n.preview?.postTitle && detail && <span className="block truncate text-muted-foreground">{detail}</span>}
      {/* Rejections and warnings carry the moderator's note. */}
      {typeof n.data.note === "string" && n.data.note && <span className="block text-muted-foreground">{n.data.note}</span>}
      <span className="mt-0.5 block text-xs text-muted-foreground">{formatRelative(n.createdAt)}</span>
      </span>
      {!n.readAt && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" aria-label="未读" />}
    </span>
  );
  const className = "block flex-1 px-4 py-3.5 text-sm";
  const linked = `${className} hover:bg-muted/60`;
  if (n.type === "join.requested" || n.type === "space.join_requested") {
    return (
      <Link to="/admin/join" search={{ tab: n.type === "join.requested" ? undefined : "spaces" }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "space.join_approved" || n.type === "space.join_rejected" || n.type === "space.added") {
    return (
      <Link to="/spaces/$spaceId" params={{ spaceId: n.subjectId }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "report.created" || n.type === "review.pending" || n.type === "moderation.suggested") {
    return (
      <Link to="/admin/moderation" search={{ tab: undefined }} className={linked}>
        {text}
      </Link>
    );
  }
  if ((n.type === "assignment.submitted" || n.type === "assignment.feedback_drafted") && typeof n.data.courseId === "string") {
    return (
      <Link to="/courses/$courseId/submissions" params={{ courseId: n.data.courseId }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "quiz.failed" && typeof n.data.courseId === "string") {
    return (
      <Link to="/courses/$courseId/progress" params={{ courseId: n.data.courseId }} className={linked}>
        {text}
      </Link>
    );
  }
  if ((n.type === "assignment.feedback" || n.type === "assignment.due_soon") && typeof n.data.lessonId === "string") {
    return (
      <Link to="/lessons/$lessonId" params={{ lessonId: n.data.lessonId }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "course.certificate_issued" && typeof n.data.code === "string") {
    return (
      <Link to="/certificates/$code" params={{ code: n.data.code }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "course.granted" || n.type === "course.section_unlocked" || n.type === "course.nudge") {
    return (
      <Link to="/courses/$courseId" params={{ courseId: n.subjectId }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.subjectType === "event") {
    return (
      <Link to="/events/$eventId" params={{ eventId: n.subjectId }} className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "level.up") {
    return (
      <Link to="/leaderboard" className={linked}>
        {text}
      </Link>
    );
  }
  if (n.type === "profile.field_requested") {
    return (
      <Link to="/settings/profile" className={linked}>
        {text}
      </Link>
    );
  }
  const chat = notificationConversation(n);
  if (chat) {
    return (
      <Link to="/messages/$roomId" params={{ roomId: chat.roomId }} search={{ thread: chat.thread }} className={linked}>
        {text}
      </Link>
    );
  }
  return postId ? (
    // The first reply opens the post on that reply (key moment 3).
    <Link to="/posts/$postId" params={{ postId }} hash={n.data.firstReply ? `reply-${n.subjectId}` : undefined} className={linked}>
      {text}
    </Link>
  ) : (
    <div className={className}>{text}</div>
  );
}
