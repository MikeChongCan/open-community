import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  ArrowLeft,
  Award,
  Bell,
  BellRing,
  Bookmark,
  Bot,
  ChevronDown,
  Flag,
  Home,
  Inbox,
  Link2,
  ListChecks,
  Mail,
  MessagesSquare,
  Monitor,
  Moon,
  Plus,
  Radio,
  Search,
  Settings2,
  Shapes,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  Sun,
  Tags,
  UserCheck,
  Users,
  Workflow,
} from "lucide-react";
import { ActorAvatar } from "@/components/actor";
import { CommunitySwitcher } from "@/components/community-switcher";
import { AssistantPanel } from "@/components/assistant";
import { UnreadBadge } from "@/components/chat";
import { NewPostDialog } from "@/components/composer";
import { StartLiveDialog } from "@/components/start-live";
import { EventDateBlock } from "@/components/events";
import { useModerationCount } from "@/components/moderation";
import { CommandSearch, useCommandKey } from "@/components/search";
import { Toaster } from "@/components/ui/toast";
import { authClient, client, errorCode, orpc } from "@/lib/api";
import { useChatEvents } from "@/lib/chat";
import { hm } from "@/lib/events";
import { useBrandColor, useTheme, type ThemeChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const { data, error } = await authClient.getSession().catch((e: unknown) => ({ data: null, error: e }));
    // Not signed out (401) but unreachable: keep the shell if the person is already loaded, otherwise show the retry
    // screen (a full reload while offline) rather than sending them to sign in.
    if (error && (error as { status?: number }).status !== 401) {
      if (context.queryClient.getQueryData(orpc.me.get.queryKey())) return;
      throw error;
    }
    // Back to the page that was opened (a shared post link) after signing in.
    if (!data) throw redirect({ to: "/login", search: { redirect: location.href === "/" ? undefined : location.href } });
    // Links in notification emails name the recipient's community: open them there, then drop the parameter.
    const target = (location.search as { community?: unknown }).community;
    if (typeof target === "string") {
      const mine = await client.me.communities().catch(() => null);
      if (mine && mine.activeCommunityId !== target && mine.items.some((c) => c.id === target)) {
        await client.me.switchCommunity({ communityId: target });
        context.queryClient.clear();
      }
      const rest = new URLSearchParams(location.searchStr);
      rest.delete("community");
      const query = rest.toString();
      throw redirect({ href: `${location.pathname}${query ? `?${query}` : ""}${location.hash ? `#${location.hash}` : ""}`, replace: true });
    }
    // People waiting for approval (or banned) see only the pending screen.
    const me = await context.queryClient.ensureQueryData(orpc.me.get.queryOptions()).catch((e: unknown) => {
      if (errorCode(e) === "BANNED") throw redirect({ to: "/pending" });
      throw e;
    });
    if (me.status === "pending") throw redirect({ to: "/pending" });
  },
  component: AppLayout,
});

/*
 * The shell (design system v0.3/v0.4 §4): a 56px top bar (community, top links, search,
 * notifications, messages, bookmarks, avatar menu), a 260px sidebar with 动态 and the space groups, the content
 * column (feed 680, post 760) and a 320px right rail from 1280px. Phones get the community bar with "+", a
 * scrollable tab strip and four bottom tabs (首页 / 通知 / 消息 / 搜索). Admin pages swap the sidebar for the admin nav.
 */

const navItem =
  "flex h-9 min-w-0 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm text-foreground/90 hover:bg-muted [&.active]:bg-accent [&.active]:font-semibold [&.active]:text-accent-foreground";
const topLink =
  "flex h-9 shrink-0 items-center rounded-md px-3 text-sm font-medium text-foreground/85 hover:bg-muted [&.active]:bg-accent [&.active]:font-semibold [&.active]:text-accent-foreground";
const iconButton = "relative flex size-11 items-center justify-center rounded-[10px] text-agent-mark hover:bg-muted [&.active]:bg-accent [&.active]:text-accent-foreground";

/** Admin nav (desktop sidebar on /admin pages, the avatar menu, and a strip on phones). */
const ADMIN_LINKS = [
  { to: "/admin/community", label: "社区设置", icon: Settings2, admin: true },
  { to: "/admin/spaces", label: "空间与空间组", icon: Shapes, admin: true, search: { spaceId: undefined } },
  { to: "/admin/access-groups", label: "访问组", icon: ShieldCheck, admin: true },
  { to: "/admin/join", label: "入群审批", icon: UserCheck, admin: false, search: { tab: undefined } },
  { to: "/admin/moderation", label: "内容审核", icon: Flag, admin: false, search: { tab: undefined } },
  { to: "/admin/members", label: "成员管理", icon: Users, admin: true },
  { to: "/admin/profile-fields", label: "资料字段", icon: ListChecks, admin: true },
  { to: "/admin/member-tags", label: "成员标签", icon: Tags, admin: true },
  { to: "/admin/invites", label: "邀请", icon: Mail, admin: true },
  { to: "/admin/onboarding", label: "新人引导", icon: Sparkles, admin: true },
  { to: "/admin/notifications", label: "通知与摘要", icon: BellRing, admin: true, search: { tab: undefined } },
  { to: "/admin/gamification", label: "积分与等级", icon: Award, admin: true },
  { to: "/admin/reactions", label: "回应表情", icon: SmilePlus, admin: true },
  { to: "/admin/agents", label: "Agent", icon: Bot, admin: true },
  { to: "/admin/ai-inbox", label: "AI 收件箱", icon: Inbox, admin: false, search: { status: undefined } },
  { to: "/admin/workflows", label: "工作流", icon: Workflow, admin: true },
] as const;

/** Being in a space marks it read; the sidebar count and the community dot catch up. */
function useMarkSpaceRead(pathname: string, communityId?: string) {
  const queryClient = useQueryClient();
  const spaceId = communityId ? /^\/spaces\/([0-9a-f-]{36})$/.exec(pathname)?.[1] : undefined;
  useEffect(() => {
    if (!spaceId) return;
    let live = true;
    client.spaces
      .markRead({ spaceId })
      .then(() => {
        if (live) void Promise.all([queryClient.invalidateQueries({ queryKey: orpc.spaces.list.key() }), queryClient.invalidateQueries({ queryKey: orpc.me.communities.key() })]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [spaceId, communityId]);
}

function AppLayout() {
  const me = useQuery(orpc.me.get.queryOptions());
  const about = useQuery(orpc.community.about.queryOptions());
  const isAdmin = me.data?.role === "admin";
  const isStaff = isAdmin || me.data?.role === "moderator";
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  useChatEvents(me.data?.communityId);
  useMarkSpaceRead(pathname, me.data?.communityId);
  useBrandColor(about.data?.brandColor);
  // Event times and reminders use the member's time zone: report the browser's when it differs.
  const setTimezone = useMutation(orpc.me.setTimezone.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.me.get.key() }) }));
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  useEffect(() => {
    if (me.data && me.data.timezone !== browserZone && !setTimezone.isPending && !setTimezone.isError) setTimezone.mutate({ timezone: browserZone });
  }, [me.data?.timezone, browserZone]);
  const moderationCount = useModerationCount(isStaff);
  // ⌘K search (which can also ask) and the single member-facing "问知了" entry (design v0.4).
  const [searchOpen, setSearchOpen] = useState(false);
  const [ask, setAsk] = useState<{ open: boolean; q?: string }>({ open: false });
  const [composing, setComposing] = useState(false);
  const [goingLive, setGoingLive] = useState(false);
  useCommandKey(useCallback(() => setSearchOpen(true), []));
  const inbox = useQuery({ ...orpc.chat.conversations.queryOptions({ input: { filter: "all" } }), enabled: !!me.data });
  const notificationCounts = useQuery({ ...orpc.notifications.counts.queryOptions(), enabled: !!me.data, refetchInterval: 60_000 });
  const admin = pathname.startsWith("/admin");
  const counts = { notifications: notificationCounts.data?.all ?? 0, messages: inbox.data?.unreadTotal ?? 0, moderation: moderationCount };
  const adminLinks = ADMIN_LINKS.filter((l) => isAdmin || (isStaff && !l.admin));
  // Messages fill the space under the bars edge to edge.
  const flush = pathname.startsWith("/messages");
  const rail = !admin && (pathname === "/" || pathname.startsWith("/posts/"));

  return (
    <div className="min-h-dvh bg-background">
      <TopBar counts={counts} onSearch={() => setSearchOpen(true)} onCompose={() => setComposing(true)} onGoLive={() => setGoingLive(true)} adminLinks={adminLinks} />
      <div className="flex">
        <aside className="sticky top-14 hidden h-[calc(100dvh-56px)] w-sidebar shrink-0 flex-col overflow-y-auto border-r bg-sidebar px-3 pt-3 pb-4 md:flex">
          {admin ? <AdminNav links={adminLinks} moderationCount={moderationCount} /> : <SpaceNav unread={inbox.data?.items} onAsk={() => setAsk({ open: true })} onGoLive={() => setGoingLive(true)} />}
        </aside>
        <div className={cn("flex min-w-0 flex-1 justify-center gap-8", flush ? "p-0" : "px-4 pt-4 pb-24 md:px-8 md:pt-8 md:pb-12")}>
          <main className={cn("w-full min-w-0", contentWidth(pathname))}>
            {admin && <AdminStrip links={adminLinks} />}
            <Outlet />
          </main>
          {rail && <RightRail postId={pathname.startsWith("/posts/") ? pathname.split("/")[2] : undefined} />}
        </div>
      </div>
      <BottomTabs counts={counts} />
      <Toaster />
      <CommandSearch open={searchOpen} onOpenChange={setSearchOpen} onAsk={(q) => setAsk({ open: true, q })} />
      <AssistantPanel open={ask.open} initial={ask.q} onOpenChange={(open) => setAsk((a) => ({ ...a, open }))} />
      {composing && <NewPostDialog open onOpenChange={setComposing} />}
      {goingLive && <StartLiveDialog onOpenChange={setGoingLive} />}
    </div>
  );
}

/** Feed 680, post 760, wide pages (lessons, calendars, admin tables, progress) 1040, the rest 720. */
const WIDE = /^\/(lessons|events$|runs|courses\/[^/]+\/(progress|submissions)|admin\/(agents|members|moderation|spaces|notifications|workflows|ai-inbox))/;
function contentWidth(pathname: string) {
  if (pathname.startsWith("/messages")) return "max-w-none";
  if (pathname === "/") return "max-w-feed";
  if (pathname.startsWith("/posts/")) return "max-w-post";
  return WIDE.test(pathname) ? "max-w-[1040px]" : "max-w-[720px]";
}

type Counts = { notifications: number; messages: number; moderation: number };

function TopBar({ counts, onSearch, onCompose, onGoLive, adminLinks }: { counts: Counts; onSearch: () => void; onCompose: () => void; onGoLive: () => void; adminLinks: (typeof ADMIN_LINKS)[number][] }) {
  const about = useQuery(orpc.community.about.queryOptions());
  const pinned = about.data?.topBarSpace;
  return (
    <header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85">
      <div className="flex h-14 items-center gap-2 px-3 md:gap-5 md:px-4">
        <CommunitySwitcher />
        <nav aria-label="社区导航" className="hidden items-center gap-0.5 md:flex">
          <Link to="/" className={topLink} activeOptions={{ exact: true }}>
            首页
          </Link>
          <Link to="/courses" className={topLink}>
            课程
          </Link>
          <Link to="/events" className={topLink}>
            活动
          </Link>
          <Link to="/members" className={topLink} activeOptions={{ exact: true }}>
            成员
          </Link>
          <Link to="/leaderboard" className={topLink}>
            排行榜
          </Link>
          {pinned && (
            <Link to="/spaces/$spaceId" params={{ spaceId: pinned.id }} className={topLink}>
              {pinned.name}
            </Link>
          )}
        </nav>
        <div className="ml-auto flex items-center gap-0.5">
          <button
            type="button"
            onClick={onSearch}
            aria-label="搜索（⌘K），也可以向知了提问"
            className="mr-1.5 hidden h-[38px] w-56 items-center gap-2 rounded-[10px] bg-muted px-3 text-sm text-muted-foreground hover:text-foreground lg:flex"
          >
            <Search className="size-[18px]" /> <span className="flex-1 text-left">搜索</span>
            <kbd className="rounded-[5px] border border-input px-1.5 font-mono text-xs">⌘K</kbd>
          </button>
          <button type="button" onClick={onSearch} aria-label="搜索" className={cn(iconButton, "hidden md:flex lg:hidden")}>
            <Search className="size-5" />
          </button>
          <Link to="/notifications" search={{ tab: undefined }} className={cn(iconButton, "hidden md:flex")} aria-label={`通知${counts.notifications ? `，${counts.notifications} 条未读` : ""}`}>
            <Bell className="size-5" />
            <CountDot count={counts.notifications} />
          </Link>
          <Link to="/messages" className={cn(iconButton, "hidden md:flex")} aria-label={`私信${counts.messages ? `，${counts.messages} 条未读` : ""}`}>
            <MessagesSquare className="size-5" />
            <CountDot count={counts.messages} />
          </Link>
          <Link to="/saved" search={{ type: undefined }} className={cn(iconButton, "hidden md:flex")} aria-label="收藏">
            <Bookmark className="size-5" />
          </Link>
          <button type="button" onClick={onCompose} aria-label="发帖" className={cn(iconButton, "md:hidden")}>
            <Plus className="size-6" />
          </button>
          <AccountMenu adminLinks={adminLinks} moderationCount={counts.moderation} onGoLive={onGoLive} />
        </div>
      </div>
      {/* Phones: the scrollable strip of top links under the community bar. */}
      <nav aria-label="社区导航" className="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none] md:hidden">
        <Link to="/" className={topLink} activeOptions={{ exact: true, includeSearch: false }}>
          首页
        </Link>
        <Link to="/spaces" className={topLink} activeOptions={{ exact: true }}>
          空间
        </Link>
        <Link to="/courses" className={topLink}>
          课程
        </Link>
        <Link to="/events" className={topLink}>
          活动
        </Link>
        <Link to="/members" className={topLink} activeOptions={{ exact: true }}>
          成员
        </Link>
        <Link to="/leaderboard" className={topLink}>
          排行榜
        </Link>
        {pinned && (
          <Link to="/spaces/$spaceId" params={{ spaceId: pinned.id }} className={topLink}>
            {pinned.name}
          </Link>
        )}
      </nav>
    </header>
  );
}

const CountDot = ({ count }: { count: number }) =>
  count > 0 ? (
    <span className="absolute top-1.5 right-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-xs leading-none font-semibold text-destructive-foreground ring-2 ring-background">
      {count > 99 ? "99+" : count}
    </span>
  ) : null;

const menuItem = "flex min-h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none select-none data-highlighted:bg-accent";

/** Avatar menu: my profile and settings, theme, the admin pages for staff, sign out ("我的" on phones). */
function AccountMenu({ adminLinks, moderationCount, onGoLive }: { adminLinks: (typeof ADMIN_LINKS)[number][]; moderationCount: number; onGoLive: () => void }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [theme, setTheme] = useTheme();
  if (!me.data) return <span className="size-11" />;
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
    navigate({ to: "/login" });
  };
  const go = (to: string) => navigate({ to });
  const themes: [ThemeChoice, string, ReactNode][] = [
    ["system", "跟随系统", <Monitor key="s" className="size-4" />],
    ["light", "浅色", <Sun key="l" className="size-4" />],
    ["dark", "深色", <Moon key="d" className="size-4" />],
  ];
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger aria-label="我的账号菜单" className="relative flex size-11 items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ActorAvatar actor={me.data} size={32} showLevel={false} />
        {moderationCount > 0 && <span className="absolute top-1.5 right-1.5 size-2.5 rounded-full bg-destructive ring-2 ring-background" aria-label="有待审核内容" />}
      </MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner className="z-50 outline-none" sideOffset={6} align="end">
          <MenuPrimitive.Popup className="max-h-[var(--available-height)] w-64 overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg outline-none">
            <div className="flex items-center gap-2.5 px-2.5 py-2">
              <ActorAvatar actor={me.data} size={36} showLevel={false} />
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold">{me.data.displayName}</p>
                <p className="truncate text-xs text-muted-foreground">@{me.data.handle}</p>
              </div>
            </div>
            <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />
            <MenuPrimitive.Item className={menuItem} onClick={() => navigate({ to: "/members/$actorId", params: { actorId: me.data.id } })}>
              我的资料
            </MenuPrimitive.Item>
            <MenuPrimitive.Item className={menuItem} onClick={() => go("/settings")}>
              设置
            </MenuPrimitive.Item>
            <MenuPrimitive.Item className={menuItem} onClick={() => navigate({ to: "/", search: { saved: true } })}>
              我的收藏
            </MenuPrimitive.Item>
            <MenuPrimitive.Item className={menuItem} onClick={() => navigate({ to: "/access", search: { actorId: undefined } })}>
              我的访问权限
            </MenuPrimitive.Item>
            <MenuPrimitive.Item className={menuItem} onClick={() => go("/leaderboard")}>
              排行榜
            </MenuPrimitive.Item>
            <MenuPrimitive.Item className={menuItem} onClick={onGoLive}>
              开始直播
            </MenuPrimitive.Item>
            <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />
            <div className="flex gap-1 px-1.5 py-1" role="group" aria-label="外观">
              {themes.map(([value, label, icon]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={theme === value}
                  onClick={() => setTheme(value)}
                  className={cn("flex h-9 flex-1 items-center justify-center gap-1 rounded-md text-xs text-muted-foreground hover:bg-muted", theme === value && "bg-accent font-semibold text-accent-foreground")}
                >
                  {icon} {label}
                </button>
              ))}
            </div>
            {adminLinks.length > 0 && (
              <>
                <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />
                <MenuPrimitive.Item className={menuItem} onClick={() => go(adminLinks[0]!.to)}>
                  <Settings2 className="size-4 text-muted-foreground" /> 管理后台
                  {moderationCount > 0 && <UnreadBadge count={moderationCount} />}
                </MenuPrimitive.Item>
              </>
            )}
            <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />
            <MenuPrimitive.Item className={cn(menuItem, "text-muted-foreground")} onClick={signOut}>
              退出登录
            </MenuPrimitive.Item>
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}

/** The community sidebar: 动态, the space groups with unread counts and locks, links, and 问知了 at the bottom. */
function useCollapsedGroups(userId?: string) {
  const key = userId ? `terminus.sidebar.collapsed.${userId}` : undefined;
  const [collapsed, setCollapsed] = useState<string[]>([]);
  useEffect(() => {
    try {
      const raw = key ? localStorage.getItem(key) : null;
      setCollapsed(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      setCollapsed([]);
    }
  }, [key]);
  const toggle = (groupId: string) =>
    setCollapsed((prev) => {
      const next = prev.includes(groupId) ? prev.filter((g) => g !== groupId) : [...prev, groupId];
      try {
        if (key) localStorage.setItem(key, JSON.stringify(next));
      } catch {}
      return next;
    });
  return [collapsed, toggle] as const;
}

function SpaceNav({ unread, onAsk, onGoLive }: { unread?: { space: { id: string } | null; unreadCount: number }[]; onAsk: () => void; onGoLive: () => void }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const [collapsed, toggleGroup] = useCollapsedGroups(me.data?.id);
  const sidebar = useQuery({ ...orpc.spaces.list.queryOptions(), refetchInterval: 60_000 });
  const links = useQuery(orpc.community.links.queryOptions());
  const spaceUnread = new Map(unread?.filter((c) => c.space).map((c) => [c.space!.id, c.unreadCount]));
  const spaceLinks = (groupId: string | null) =>
    sidebar.data?.spaces
      .filter((s) => s.inSidebar && s.groupId === groupId)
      .map((space) => {
        const count = spaceUnread.get(space.id) ?? space.unreadCount;
        return (
          <Link key={space.id} to="/spaces/$spaceId" params={{ spaceId: space.id }} className={navItem}>
            <span className="w-5 shrink-0 text-center" aria-hidden>
              {space.emoji ?? (space.type === "course" ? "📘" : "#")}
            </span>
            <span className={cn("truncate", count > 0 && "font-semibold")}>{space.name}</span>
            {space.visibility === "private" && !space.isMember ? <LockIcon /> : <UnreadBadge count={count} />}
          </Link>
        );
      });
  const ungrouped = spaceLinks(null);
  return (
    <>
      <nav aria-label="空间" className="flex flex-col gap-4">
        <div className="flex flex-col gap-0.5">
          <Link to="/" className={navItem} activeOptions={{ exact: true, includeSearch: false }}>
            <Home className="size-[18px]" /> 动态
          </Link>
          {ungrouped}
        </div>
        {sidebar.isPending && <div className="space-y-2 px-2.5">{[0, 1, 2, 3].map((i) => <div key={i} className="h-5 animate-pulse rounded bg-muted" />)}</div>}
        {sidebar.data?.groups
          .filter((g) => g.inSidebar)
          .map((group) => {
            const closed = collapsed.includes(group.id);
            const groupUnread = sidebar.data!.spaces.filter((sp) => sp.inSidebar && sp.groupId === group.id).reduce((n, sp) => n + (spaceUnread.get(sp.id) ?? sp.unreadCount), 0);
            return (
              <div key={group.id} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  aria-expanded={!closed}
                  onClick={() => toggleGroup(group.id)}
                  className="group/header flex h-7 items-center gap-1 rounded-md px-2.5 text-left text-xs font-semibold tracking-[0.02em] text-muted-foreground hover:bg-muted"
                >
                  <span className="truncate">{group.name}</span>
                  <ChevronDown className={cn("size-3.5 shrink-0 opacity-0 transition-transform group-hover/header:opacity-100 focus-visible:opacity-100", closed ? "-rotate-90 opacity-100" : "")} aria-hidden />
                  {closed && <UnreadBadge count={groupUnread} />}
                </button>
                {!closed && spaceLinks(group.id)}
              </div>
            );
          })}
        <div className="flex flex-col gap-0.5">
          <Link to="/spaces" className={cn(navItem, "text-muted-foreground")} activeOptions={{ exact: true }}>
            <Plus className="size-[18px]" /> 浏览空间
          </Link>
        </div>
        <div className="flex flex-col gap-0.5">
          <div className="flex h-7 items-center px-2.5 text-xs font-semibold tracking-[0.02em] text-muted-foreground">链接</div>
          <Link to="/rules" className={navItem}>
            <span className="w-5 text-center">📜</span> 社区规则
          </Link>
          <a href="/about" className={navItem}>
            <span className="w-5 text-center">ℹ️</span> 关于
          </a>
          {links.data?.items.map((link) => (
            <a key={link.id} href={link.url} {...(link.url.startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })} className={navItem}>
              {link.emoji ? <span className="w-5 text-center">{link.emoji}</span> : <Link2 className="size-[18px]" />}
              <span className="truncate">{link.label}</span>
            </a>
          ))}
        </div>
      </nav>
      <button type="button" onClick={onGoLive} className="mt-auto mb-2 flex shrink-0 items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left text-sm font-medium hover:bg-muted">
        <Radio className="size-[18px] text-destructive" /> 开始直播
      </button>
      {/* The single member-facing entry to the community agent (design v0.4: bottom of the sidebar). */}
      <button type="button" onClick={onAsk} className="flex shrink-0 items-center gap-2.5 rounded-[10px] border border-input bg-background p-2.5 text-left hover:bg-muted">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[9px] bg-foreground text-sm font-semibold text-background">知</span>
        <span>
          <span className="block text-meta font-semibold">问知了</span>
          <span className="block text-xs text-muted-foreground">社区里的任何问题</span>
        </span>
      </button>
    </>
  );
}

const LockIcon = () => (
  <svg viewBox="0 0 24 24" className="ml-auto size-3.5 shrink-0 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="2" aria-label="私密">
    <rect x="5" y="11" width="14" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

function AdminNav({ links, moderationCount }: { links: (typeof ADMIN_LINKS)[number][]; moderationCount: number }) {
  return (
    <nav aria-label="管理后台" className="flex flex-col gap-0.5">
      <Link to="/" className={cn(navItem, "mb-2 text-muted-foreground")}>
        <ArrowLeft className="size-[18px]" /> 返回社区
      </Link>
      <div className="flex h-7 items-center px-2.5 text-xs font-semibold tracking-[0.02em] text-muted-foreground">管理后台</div>
      {links.map((l) => (
        <Link key={l.to} to={l.to} search={"search" in l ? l.search : undefined} className={navItem}>
          <l.icon className="size-[18px]" /> {l.label}
          {l.to === "/admin/moderation" && <UnreadBadge count={moderationCount} />}
        </Link>
      ))}
    </nav>
  );
}

/** Phones: admin pages scroll sideways at the top of the page. */
function AdminStrip({ links }: { links: (typeof ADMIN_LINKS)[number][] }) {
  return (
    <nav aria-label="管理后台" className="-mx-4 mb-4 flex gap-1 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:hidden">
      {links.map((l) => (
        <Link key={l.to} to={l.to} search={"search" in l ? l.search : undefined} className={cn(topLink, "border")}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}

/** Right rail from 1280px: upcoming events and trending posts next to the feed; the space's pinned posts next to a post. */
function RightRail({ postId }: { postId?: string }) {
  const events = useQuery(orpc.events.list.queryOptions({ input: { filter: "upcoming", limit: 3 } }));
  const featured = useQuery(orpc.feed.trending.queryOptions({ input: { limit: 5 } }));
  // Posts the admins pinned to the trending list first; otherwise the most reactions + comments in the last 7 days.
  const top = useQuery({ ...orpc.feed.home.queryOptions({ input: { sort: "top_7d", limit: 5 } }), enabled: featured.isSuccess && !featured.data.items.length });
  const trendingItems = featured.data?.items.length ? featured.data.items : (top.data?.items.filter((p) => p.commentCount > 0 || p.reactions.some((r) => r.count > 0)) ?? []);
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId: postId! } }), enabled: !!postId, retry: false });
  const spaceId = post.data?.spaceId;
  const siblings = useQuery({ ...orpc.posts.list.queryOptions({ input: { spaceId: spaceId ?? "", limit: 10 } }), enabled: !!spaceId, retry: false });
  const spaces = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: !!postId });
  const spaceName = spaces.data?.spaces.find((s) => s.id === spaceId)?.name;
  const others = siblings.data?.items.filter((p) => p.id !== postId) ?? [];
  const pinnedPosts = others.filter((p) => p.pinnedAt);
  const morePosts = others.filter((p) => !p.pinnedAt).slice(0, 5);
  // On a post with nothing to show beside it, the column goes away and the post sits centered.
  const settled = post.isError || siblings.isSuccess || siblings.isError;
  if (postId && settled && !pinnedPosts.length && !morePosts.length) return null;
  const postLink = (p: (typeof others)[number]) => (
    <Link key={p.id} to="/posts/$postId" params={{ postId: p.id }} className="block rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
      <span className="line-clamp-2">{p.title ?? p.bodyText.slice(0, 60)}</span>
      <span className="text-xs text-muted-foreground">{p.author.displayName} · {p.commentCount} 条评论</span>
    </Link>
  );
  return (
    <aside className="sticky top-22 hidden w-rail shrink-0 space-y-6 self-start xl:block">
      {postId ? (
        <>
          {pinnedPosts.length > 0 && <RailSection title="置顶帖子">{pinnedPosts.map(postLink)}</RailSection>}
          {morePosts.length > 0 && (
            <RailSection title={spaceName ? `${spaceName} 里的更多帖子` : "更多帖子"} more={spaceId ? { to: "/spaces/$spaceId", params: { spaceId }, label: "全部" } : undefined}>
              {morePosts.map(postLink)}
            </RailSection>
          )}
        </>
      ) : (
        <>
          {!!events.data?.items.length && (
            <RailSection title="即将开始的活动" more={{ to: "/events", label: "全部" }}>
              {events.data.items.map((e) => (
                <Link key={e.id} to="/events/$eventId" params={{ eventId: e.id }} className="flex items-center gap-3 rounded-lg p-1.5 hover:bg-muted">
                  <EventDateBlock event={e} className="w-12 py-1" />
                  <span className="min-w-0">
                    <span className="line-clamp-2 text-sm font-medium">{e.title}</span>
                    <span className="text-xs text-muted-foreground">{hm(e.startsAt)}</span>
                  </span>
                </Link>
              ))}
            </RailSection>
          )}
          {!!trendingItems.length && (
            <RailSection title="热门帖子">
              {trendingItems.map((p) => (
                <Link key={p.id} to="/posts/$postId" params={{ postId: p.id }} className="block rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                  <span className="line-clamp-2">{p.title ?? p.bodyText.slice(0, 60)}</span>
                  <span className="text-xs text-muted-foreground">{p.author.displayName} · {p.reactions.reduce((n, r) => n + r.count, 0)} 赞 · {p.commentCount} 条评论</span>
                </Link>
              ))}
            </RailSection>
          )}
        </>
      )}
    </aside>
  );
}

function RailSection({ title, more, children }: { title: string; more?: { to: "/events"; label: string } | { to: "/spaces/$spaceId"; params: { spaceId: string }; label: string }; children: ReactNode }) {
  return (
    <section className="rounded-2xl border p-4">
      <div className="mb-2 flex items-center justify-between px-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        {more &&
          (more.to === "/events" ? (
            <Link to="/events" className="text-xs text-muted-foreground hover:underline">
              {more.label}
            </Link>
          ) : (
            <Link to="/spaces/$spaceId" params={more.params} className="text-xs text-muted-foreground hover:underline">
              {more.label}
            </Link>
          ))}
      </div>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

/** Phones: four bottom tabs (首页 / 通知 / 消息 / 搜索), 56px plus the safe area; the minimum label size is 12px. */
function BottomTabs({ counts }: { counts: Counts }) {
  const tab = "flex h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium text-muted-foreground [&.active]:font-semibold [&.active]:text-primary";
  const badge = (n: number) =>
    n > 0 ? (
      <span className="absolute -top-1 -right-2.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-destructive px-1 text-xs leading-none font-semibold text-destructive-foreground">{n > 99 ? "99+" : n}</span>
    ) : null;
  return (
    <nav aria-label="主导航" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden">
      <Link to="/" className={tab} activeOptions={{ exact: true, includeSearch: false }}>
        <Home className="size-6" /> 首页
      </Link>
      <Link to="/notifications" search={{ tab: undefined }} className={tab}>
        <span className="relative">
          <Bell className="size-6" />
          {badge(counts.notifications)}
        </span>
        通知
      </Link>
      <Link to="/messages" className={tab}>
        <span className="relative">
          <MessagesSquare className="size-6" />
          {badge(counts.messages)}
        </span>
        消息
      </Link>
      <Link to="/search" search={{ q: undefined, type: undefined }} className={tab}>
        <Search className="size-6" /> 搜索
      </Link>
    </nav>
  );
}

