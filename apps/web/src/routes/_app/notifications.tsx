import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { NOTIFICATION_FILTER_CHIPS, NOTIFICATION_TAB_LABELS, notificationConversation, notificationDetail, notificationLabel, notificationPostId, flatPages, pageOptions, type Client } from "@terminus/client";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Bell, Check, ChevronDown, MoreHorizontal, Settings, Trash2 } from "lucide-react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { Menu, MenuItem, menuRow, MenuSeparator } from "@/components/ui/menu";
import { EmptyState, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { formatRelative } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { orpc } from "@/lib/api";
import { chipClass } from "@/components/ui/chip";
import { UnreadBadge } from "@/components/chat";
import { askToConfirm } from "@/components/ui/confirm-dialog";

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

/** The tabs worth a chip of their own. The other tabs and every type filter wait in the "Filter" menu. */
const PRIMARY_TABS: readonly Tab[] = ["inbox", "mentions", "all", "moderation"];
const MENU_TABS: readonly Tab[] = ["content", "following"];

/** The notification center: Inbox, Mentions and All (plus Moderation for admins and moderators), each with its unread count. */
function Notifications() {
  const { t, i18n } = useLingui();
  const label = (l: string | MessageDescriptor) => (typeof l === "string" ? l : i18n._(l));
  const { tab: tabParam, filter = "all" } = Route.useSearch();
  // A filter chip looks across every tab (mentions are not in Inbox), so it takes the All tab.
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
        toast({ message: t`Notification deleted` });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const removeRead = useMutation(
    orpc.notifications.deleteRead.mutationOptions({
      onSuccess: async ({ count }) => {
        await queryClient.invalidateQueries({ queryKey: orpc.notifications.key() });
        toast({ message: plural(count, { one: "Deleted # read notification", other: "Deleted # read notifications" }) });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const items = list.data?.items ?? [];
  const tabs = PRIMARY_TABS.filter((key) => key !== "moderation" || isStaff);
  const types = NOTIFICATION_FILTER_CHIPS.filter((c) => c.key !== "all" && c.key !== "mentions");
  // What the menu has selected, so its button can say so.
  const narrowed =
    types.find((c) => c.key === filter)?.label ?? (filter === "all" && MENU_TABS.includes(tab) ? label(NOTIFICATION_TAB_LABELS[tab]) : undefined);
  const option = (key: string, name: string, count: number, active: boolean, onClick: () => void) => (
    <MenuItem key={key} className={cn(menuRow, "justify-between")} onClick={onClick}>
      <span className="flex min-w-0 items-center gap-2">
        <Check className={cn("size-4 shrink-0", !active && "invisible")} aria-hidden />
        <span className="truncate">{name}</span>
      </span>
      {count > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count > 99 ? "99+" : count}</span>}
    </MenuItem>
  );
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-sans font-semibold text-title"><Trans>Notifications</Trans></h1>
        <div className="flex items-center gap-1">
          {items.some((n) => !n.readAt) && (
            <Button variant="ghost" size="sm" onClick={() => markRead.mutate({ tab, filter })}>
              <Trans>Mark all as read</Trans>
            </Button>
          )}
          <Menu label={t`More notification actions`} trigger={<MoreHorizontal className="size-4" />}>
            <MenuItem danger onClick={async () => (await askToConfirm({ title: t`Delete all read notifications?`, description: t`This can't be undone.`, action: t`Delete all read` })) && removeRead.mutate({})}>
              <span className="flex items-center gap-2"><Trash2 className="size-4 shrink-0" /><Trans>Delete read notifications</Trans></span>
            </MenuItem>
          </Menu>
          <Button variant="ghost" size="icon" aria-label={t`Notification settings`} nativeButton={false} render={<Link to="/settings/notifications" />}>
            <Settings />
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t`Notification categories`}>
        {tabs.map((key) => (
          <FilterChip
            key={key}
            active={filter === "all" && tab === key}
            count={counts.data?.[key] ?? 0}
            onClick={() => navigate({ search: { tab: key === "inbox" ? undefined : key } })}
          >
            {label(NOTIFICATION_TAB_LABELS[key])}
          </FilterChip>
        ))}
        <Menu
          label={t`Filter notifications`}
          align="start"
          triggerClassName={cn(chipClass(!!narrowed), "inline-flex h-8 shrink-0 items-center gap-1.5 px-3 text-sm whitespace-nowrap")}
          trigger={
            <>
              {narrowed ?? <Trans>Filter</Trans>} <ChevronDown className="size-4 shrink-0" aria-hidden />
            </>
          }
        >
          {MENU_TABS.map((key) => option(key, label(NOTIFICATION_TAB_LABELS[key]), counts.data?.[key] ?? 0, filter === "all" && tab === key, () => navigate({ search: { tab: key } })))}
          <MenuSeparator />
          {types.map((c) => option(c.key, label(c.label), counts.data?.filters[c.key] ?? 0, filter === c.key, () => navigate({ search: { tab: "all", filter: c.key } })))}
        </Menu>
      </div>
      <QueryState query={list} isEmpty={(d) => d.items.length === 0} empty={<EmptyTab tab={tab} filter={filter} />}>
        {() => (
          <div className="divide-y overflow-hidden rounded-xl border bg-card">
            {items.map((n) => (
              <NotificationRow key={n.id} n={n} onDelete={async () => (await askToConfirm({ title: t`Delete this notification?`, action: t`Delete notification` })) && remove.mutate({ id: n.id })} />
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
      aria-pressed={active}
      className={cn(chipClass(active), "inline-flex h-8 shrink-0 items-center gap-1.5 px-3 text-sm whitespace-nowrap")}
      onClick={onClick}
    >
      {children}
      <UnreadBadge count={count} className="ml-0" />
    </button>
  );
}

const EMPTY_HINTS: Record<Tab, MessageDescriptor> = {
  inbox: msg`Replies, likes and direct messages to you show up here.`,
  content: msg`New posts in spaces you've joined show up here. You can adjust this per space in notification settings.`,
  mentions: msg`When someone @mentions you, it shows up here.`,
  following: msg`New comments on posts you follow show up here.`,
  moderation: msg`Join requests, reports and content awaiting review show up here.`,
  all: msg`No notifications yet.`,
};

function EmptyTab({ tab, filter }: { tab: Tab; filter: Filter }) {
  const { t } = useLingui();
  return (
    <EmptyState
      icon={Bell}
      title={t`No new notifications`}
      description={filter === "all" ? t(EMPTY_HINTS[tab]) : t`No notifications in this category yet.`}
      action={
        <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/notifications" />}>
          <Trans>Adjust notification settings</Trans>
        </Button>
      }
    />
  );
}

function NotificationRow({ n, onDelete }: { n: Item; onDelete: () => void }) {
  const { t } = useLingui();
  return (
    <div className={cn("flex items-center", !n.readAt && "bg-accent/40")}>
      <NotificationDestination n={n} />
      <span className="pr-2">
        <Menu label={t`Notification actions`} trigger={<MoreHorizontal className="size-4" />}>
          <MenuItem danger onClick={onDelete}>
            <span className="flex items-center gap-2"><Trash2 className="size-4 shrink-0" /><Trans>Delete notification</Trans></span>
          </MenuItem>
        </Menu>
      </span>
    </div>
  );
}

function NotificationDestination({ n }: { n: Item }) {
  const { t } = useLingui();
  const sender = typeof n.data.sentBy === "string" ? n.data.sentBy : null;
  const postId = notificationPostId(n);
  const detail = notificationDetail(n.data);
  const text = (
    <span className="flex gap-3">
      {n.actor ? <ActorAvatar actor={n.actor} size={36} /> : <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Bell className="size-4" /></span>}
      <span className="min-w-0 flex-1">
      <span className="font-semibold">{n.actor?.displayName ?? t`Someone`}</span>
      {n.actor?.kind === "agent" && <AgentBadge className="mx-1 align-middle" />} {notificationLabel(n.type, n.data)}
      {/* Event reminders sent by an agent say so. */}
      {sender && <span className="ml-1 text-meta text-muted-foreground"><Trans>Sent by {sender}</Trans></span>}
      {n.preview?.postTitle && <span className="block truncate font-medium">{n.preview.postTitle}</span>}
      {n.preview?.excerpt ? <span className="line-clamp-2 text-muted-foreground">{n.preview.excerpt}</span> : !n.preview?.postTitle && detail && <span className="block truncate text-muted-foreground">{detail}</span>}
      {/* Rejections and warnings carry the moderator's note. */}
      {typeof n.data.note === "string" && n.data.note && <span className="block text-muted-foreground">{n.data.note}</span>}
      <span className="mt-0.5 block text-meta text-muted-foreground">{formatRelative(n.createdAt)}</span>
      </span>
      {!n.readAt && <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" role="img" aria-label={t`Unread`} />}
    </span>
  );
  const className = "block min-w-0 flex-1 px-4 py-3.5 text-sm wrap-anywhere";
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
