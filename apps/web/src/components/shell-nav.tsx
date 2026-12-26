import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  Award,
  Bell,
  BellRing,
  Bookmark,
  Bot,
  ChevronDown,
  CreditCard,
  Flag,
  Home,
  Hourglass,
  Inbox,
  Info,
  LayoutTemplate,
  Link2,
  ListChecks,
  Mail,
  MailCheck,
  Megaphone,
  MessagesSquare,
  Monitor,
  Moon,
  Plug,
  Plus,
  Radio,
  Receipt,
  ScrollText,
  Search,
  ServerCog,
  Settings2,
  Shapes,
  ShieldCheck,
  SmilePlus,
  Sparkles,
  Sun,
  Tags,
  Ticket,
  UserCheck,
  Users,
  Workflow,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentProps, useEffect, type ReactNode } from "react";
import { Menu, MenuItem, menuRow, MenuSeparator } from "@/components/ui/menu";
import { currentClass, currentLinkClass, sectionClass, selectedClass } from "@/components/ui/selected";
import { fitCount } from "@/lib/fit";
import { useMoreAtEnd, useScrolledPast } from "@/lib/scroll";
import { cn } from "@/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ActorAvatar } from "@/components/actor";
import { CommunitySwitcher } from "@/components/community-switcher";
import { UnreadBadge } from "@/components/chat";
import { buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { RowIcon } from "@/components/ui/row-icon";
import { authClient, orpc } from "@/lib/api";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { QueryState, Skeleton } from "@/components/ui/states";
import { signOut } from "@/lib/sign-out";

/** The parts of the shell that say where you are: the top bar, the sidebar and its drawer, the admin nav, the section row
 *  below 1024px, the phone's bottom tabs below 768px (`shell`), and the way back on a phone's detail screen. The layout that
 *  places them is routes/_app.tsx. */

/** A label that keeps the width of its bold form, so nothing moves when another item becomes the current one. */
export function NavLabel({ children }: { children: string }) {
  return (
    <span data-label={children} className="flex flex-col items-center after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)]">
      {children}
    </span>
  );
}

const holds = (root: string) => (pathname: string) => pathname.startsWith(root);

/** Which section a page is part of, for the top links and the section row alike. */
const within = {
  home: (pathname: string) => pathname === "/",
  // A post is in a space.
  spaces: (pathname: string) => pathname.startsWith("/spaces") || pathname.startsWith("/posts"),
  // A lesson is part of Courses, though its address is not under /courses.
  courses: (pathname: string) => pathname.startsWith("/courses") || pathname.startsWith("/lessons"),
  events: holds("/events"),
  members: holds("/members"),
  leaderboard: holds("/leaderboard"),
};

/** The community's sections, in the one order every screen shows them in. Spaces opens the drawer; the rest are pages. */
const SECTIONS = [
  { to: "/", label: msg`Home`, holds: within.home },
  { to: null, label: msg`Spaces`, holds: within.spaces },
  { to: "/courses", label: msg`Courses`, holds: within.courses },
  { to: "/events", label: msg`Events`, holds: within.events },
  { to: "/members", label: msg`Members`, holds: within.members },
  { to: "/leaderboard", label: msg`Leaderboard`, holds: within.leaderboard },
] as const;

const pill =
  "relative flex h-11 shrink-0 items-center justify-center gap-1 rounded-md px-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3 data-popup-open:text-foreground";

/**
 * The section row below 1024px: the same items, order and size on every screen that has it, starting with Home. What the
 * width cannot hold, in whatever language, goes into "More", which shows as current while the page is inside it.
 */
export function SectionNav({ pathname, spacesOpen, onOpenSpaces }: { pathname: string; spacesOpen: boolean; onOpenSpaces: () => void }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const row = useRef<HTMLDivElement>(null);
  // Every item and "More", drawn unseen: their widths decide how many show.
  const ruler = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<number>(SECTIONS.length);
  useLayoutEffect(() => {
    const box = row.current!;
    const measure = ruler.current!;
    const fit = () => {
      // Hidden from 1024px: nothing to fit, and what it showed last is what it shows until it is measured again.
      if (!box.clientWidth) return;
      const style = getComputedStyle(box);
      const widths = [...measure.children].map((el) => el.getBoundingClientRect().width);
      const more = widths.pop()!;
      setShown(fitCount(widths, more, parseFloat(style.columnGap) || 0, box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
    };
    fit();
    // The row's width, and the ruler's with another language or once the font has loaded.
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    observer.observe(measure);
    return () => observer.disconnect();
  }, []);

  const isCurrent = (section: (typeof SECTIONS)[number]) => section.holds(pathname) || (section.to === null && spacesOpen);
  const rest = SECTIONS.slice(shown);
  const moreLabel = (
    <>
      <NavLabel>{t`More`}</NavLabel>
      <ChevronDown className="size-4 shrink-0" aria-hidden />
    </>
  );
  return (
    // A short chat on a tablet or a phone on its side: the header keeps its bar (the way out) and gives up this row.
    <nav aria-label={t`Community navigation`} className="relative overflow-hidden border-b border-border bg-sidebar short-window:hidden lg:hidden">
      <div ref={row} className="flex h-11 min-w-0 items-center gap-0.5 px-2 sm:gap-1 sm:px-3">
        {SECTIONS.slice(0, shown).map((section) => {
          const on = isCurrent(section);
          const props = { className: cn(pill, on && sectionClass), "aria-current": holding(on, section.to ?? "", pathname) };
          return section.to === null ? (
            <button key="spaces" type="button" aria-expanded={spacesOpen} aria-haspopup="dialog" aria-controls="community-spaces" onClick={onOpenSpaces} {...props}>
              <NavLabel>{t(section.label)}</NavLabel>
            </button>
          ) : (
            <Link key={section.to} to={section.to} activeOptions={{ exact: true, includeSearch: false }} {...props}>
              <NavLabel>{t(section.label)}</NavLabel>
            </Link>
          );
        })}
        {rest.length > 0 && (
          <Menu label={t`More`} trigger={moreLabel} triggerClassName={cn(pill, rest.some(isCurrent) && sectionClass)} className="min-w-44">
            {rest.map((section) => (
              <MenuItem key={section.to ?? "spaces"} current={isCurrent(section)} onClick={() => (section.to === null ? onOpenSpaces() : void navigate({ to: section.to }))}>
                {t(section.label)}
              </MenuItem>
            ))}
          </Menu>
        )}
      </div>
      <div ref={ruler} aria-hidden inert className="invisible absolute top-0 left-0 flex w-max">
        {SECTIONS.map((section) => (
          <span key={section.to ?? "spaces"} className={pill}>
            <NavLabel>{t(section.label)}</NavLabel>
          </span>
        ))}
        <span className={pill}>{moreLabel}</span>
      </div>
    </nav>
  );
}

export type ShellCounts = { notifications: number; messages: number; moderation: number };

/**
 * On phones (below `shell`): four bottom tabs (Home / Notifications / Messages / Search), 56px plus the safe area. Labels are 12px, one
 * line, and do not ellipsize. Fixed over a scrolling page; `inFlow` on a chat screen, which gives them their own row.
 */
export function BottomTabs({ counts, inFlow, className }: { counts: ShellCounts; inFlow: boolean; className?: string }) {
  const { t } = useLingui();
  const label = "max-w-full whitespace-nowrap px-0.5 text-xs";
  const tab = "group flex min-h-14 min-w-0 flex-col items-center justify-center text-xs font-normal text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [&.active]:font-semibold [&.active]:text-accent-foreground";
  // Where you are: the accent tint behind the icon.
  const mark = "flex h-8 w-14 items-center justify-center rounded-full group-[.active]:bg-here";
  const badge = (n: number) =>
    n > 0 ? (
      <span className="absolute -top-2 left-4 flex min-h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-xs leading-4 font-semibold text-primary-foreground ring-2 ring-background">{n > 99 ? "99+" : n}</span>
    ) : null;
  return (
    <nav
      aria-label={t`Main navigation`}
      data-bottom-tabs
      className={cn(
        "z-30 grid grid-cols-4 border-t border-border bg-background pb-[env(safe-area-inset-bottom)] shell:hidden",
        inFlow ? "shrink-0 group-data-short/shell:group-has-[[data-editor-box]:focus-within]/shell:hidden" : "fixed inset-x-0 bottom-0",
        className,
      )}
    >
      <Link to="/" className={tab} activeOptions={{ exact: true, includeSearch: false }}>
        <span className={mark}>
          <Home className="size-6 shrink-0" />
        </span>
        <span className={label}>
          <Trans>Home</Trans>
        </span>
      </Link>
      <Link to="/notifications" search={{ tab: undefined }} className={tab}>
        <span className={mark}>
          <span className="relative">
            <Bell className="size-6" />
            {badge(counts.notifications)}
          </span>
        </span>
        <span className={label}>
          <Trans>Notifications</Trans>
        </span>
      </Link>
      <Link to="/messages" className={tab}>
        <span className={mark}>
          <span className="relative">
            <MessagesSquare className="size-6" />
            {badge(counts.messages)}
          </span>
        </span>
        <span className={label}>
          <Trans>Messages</Trans>
        </span>
      </Link>
      <Link to="/search" search={{ q: undefined, type: undefined }} className={tab}>
        <span className={mark}>
          <Search className="size-6 shrink-0" />
        </span>
        <span className={label}>
          <Trans>Search</Trans>
        </span>
      </Link>
    </nav>
  );
}

/** A column that scrolls on its own and fades its end while there is more below, rather than slicing a row. */
export function ScrollColumn({ className, ...props }: ComponentProps<"div">) {
  const [ref, more] = useMoreAtEnd("y");
  return (
    <div
      ref={ref}
      data-more={more || undefined}
      className={cn("flex min-h-0 flex-1 scroll-pb-10 flex-col overflow-y-auto data-more:[mask-image:linear-gradient(to_bottom,black_calc(100%-40px),transparent)]", className)}
      {...props}
    />
  );
}

export type Detail = { kind: "post" | "conversation" | "lesson" | "event" | "course"; id: string };

const navItem = cn(
  "group/row flex h-9 min-h-6 min-w-0 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
  currentLinkClass,
);
const topLink = "relative flex h-9 min-h-6 shrink-0 items-center rounded-md px-3 text-sm font-medium whitespace-nowrap text-foreground/85 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
/** A link that says it holds the page: "page" when it is that page, "true" when the page is inside it. */
const holding = (on: boolean, to: string, pathname: string) => (on ? (pathname === to ? ("page" as const) : ("true" as const)) : undefined);
const iconButton = cn(
  "relative flex size-11 min-h-6 items-center justify-center rounded-md text-agent-mark outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background lg:size-10",
  currentLinkClass,
);

/** Admin nav (desktop sidebar on /admin pages, the avatar menu, and a strip on phones). */
export const ADMIN_LINKS = [
  { to: "/admin/community", label: msg`Community settings`, icon: Settings2, admin: true },
  { to: "/admin/spaces", label: msg`Spaces and groups`, icon: Shapes, admin: true, search: { spaceId: undefined } },
  { to: "/admin/access-groups", label: msg`Access groups`, icon: ShieldCheck, admin: true },
  { to: "/admin/join", label: msg`Join requests`, icon: UserCheck, admin: false, search: { tab: undefined } },
  { to: "/admin/moderation", label: msg`Moderation`, icon: Flag, admin: false, search: { tab: undefined } },
  { to: "/admin/members", label: msg({ message: "Members", context: "admin nav" }), icon: Users, admin: true },
  { to: "/admin/profile-fields", label: msg`Profile fields`, icon: ListChecks, admin: true },
  { to: "/admin/member-tags", label: msg`Member tags`, icon: Tags, admin: true },
  { to: "/admin/invites", label: msg`Invites`, icon: Mail, admin: true },
  { to: "/admin/onboarding", label: msg`Onboarding`, icon: Sparkles, admin: true },
  { to: "/admin/notifications", label: msg`Notifications and digests`, icon: BellRing, admin: true, search: { tab: undefined } },
  { to: "/admin/gamification", label: msg`Points and levels`, icon: Award, admin: true },
  { to: "/admin/reactions", label: msg({ message: "Reactions", context: "admin nav" }), icon: SmilePlus, admin: true },
  { to: "/admin/agents", label: msg`Agent`, icon: Bot, admin: true },
  { to: "/admin/ai-inbox", label: msg`AI inbox`, icon: Inbox, admin: false, search: { status: undefined } },
  { to: "/admin/workflows", label: msg`Workflows`, icon: Workflow, admin: true },
  { to: "/admin/landing", label: msg`Landing page`, icon: LayoutTemplate, admin: true },
  { to: "/admin/waitlist", label: msg`Waitlist`, icon: Hourglass, admin: true },
  { to: "/admin/settings", label: msg`Instance settings`, icon: ServerCog, admin: true },
  { to: "/admin/payments", label: msg`Payments`, icon: CreditCard, admin: true },
  { to: "/admin/groups", label: msg`Group sales`, icon: Ticket, admin: true },
  { to: "/admin/orders", label: msg`Orders`, icon: Receipt, admin: true },
  { to: "/admin/subscribers", label: msg`Subscribers`, icon: MailCheck, admin: true },
  { to: "/admin/broadcasts", label: msg`Broadcasts`, icon: Megaphone, admin: true, search: { id: undefined } },
  { to: "/admin/connected-apps", label: msg`Connected apps`, icon: Plug, admin: true },
] as const;

export type AdminLink = (typeof ADMIN_LINKS)[number];

export function TopBar({
  counts,
  onSearch,
  onCompose,
  onGoLive,
  adminLinks,
  spacesOpen,
  onOpenSpaces,
  hidden,
}: {
  counts: ShellCounts;
  onSearch: () => void;
  /** A phone's "+": absent where the page has its own place to write or create (`pageCreates`). */
  onCompose?: () => void;
  onGoLive: () => void;
  adminLinks: AdminLink[];
  spacesOpen: boolean;
  onOpenSpaces: () => void;
  /** A detail screen: on phones it takes the whole window. */
  hidden?: boolean;
}) {
  const about = useQuery(orpc.community.about.queryOptions());
  const pinned = about.data?.topBarSpace;
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const pinnedPath = pinned && `/spaces/${pinned.id}`;
  const { t } = useLingui();
  const notifications = counts.notifications;
  const messages = counts.messages;
  return (
    // A short chat: a phone drops the header (its tabs stay); a wider window drops it only while the member types.
    <header
      className={cn(
        "sticky top-0 z-30 max-w-full shrink-0 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/85 lg:border-b",
        "max-shell:short-window:hidden shell:short-window:group-has-[[data-editor-box]:focus-within]/shell:hidden",
        hidden && "max-shell:hidden",
      )}
    >
      <div className="flex h-14 min-w-0 items-center gap-2 px-4 lg:gap-5">
        <div className="flex min-w-0 flex-1 items-center lg:max-w-56 lg:flex-none lg:shrink-0 [&_a]:min-w-0 [&_a]:max-w-full [&_button]:min-w-0 [&_button]:max-w-full">
          <CommunitySwitcher />
        </div>
        <nav aria-label={t`Community navigation`} className="hidden min-w-0 flex-1 items-center justify-center-safe gap-1 overflow-x-auto [scrollbar-width:none] lg:flex">
          {SECTIONS.map((section) => {
            // The spaces have the sidebar from 1024px.
            if (section.to === null) return null;
            // From 1024px the spaces are the sidebar's, beside the feed: they are part of Home. A pinned one has its own link.
            const on = section.holds(pathname) || (section.to === "/" && within.spaces(pathname) && pathname !== pinnedPath);
            return (
              <Link key={section.to} to={section.to} activeOptions={{ exact: true, includeSearch: false }} className={cn(topLink, on && sectionClass)} aria-current={holding(on, section.to, pathname)}>
                <NavLabel>{t(section.label)}</NavLabel>
              </Link>
            );
          })}
          {pinned && (
            <Link to="/spaces/$spaceId" params={{ spaceId: pinned.id }} className={cn(topLink, pathname === pinnedPath && sectionClass)}>
              <NavLabel>{pinned.name}</NavLabel>
            </Link>
          )}
        </nav>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={onSearch}
            title={t`Search (⌘K), or ask AI a question`}
            className="mr-1.5 hidden h-[38px] min-h-6 w-56 items-center gap-2 rounded-lg bg-muted px-3 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background shell:flex"
          >
            <Search className="size-[18px] shrink-0" strokeWidth={1.75} /> <span className="flex-1 truncate text-left"><Trans>Search</Trans></span>
            <kbd className="rounded-sm border border-input px-1.5 font-mono text-xs">⌘K</kbd>
          </button>
          <Link to="/notifications" search={{ tab: undefined }} className={cn(iconButton, "hidden shell:flex")} aria-label={notifications ? t`Notifications, ${notifications} unread` : t`Notifications`}>
            <span className="relative">
              <Bell className="size-5" />
              <CountDot count={counts.notifications} />
            </span>
          </Link>
          <Link to="/messages" className={cn(iconButton, "hidden shell:flex")} aria-label={messages ? t`Messages, ${messages} unread` : t`Messages`}>
            <span className="relative">
              <MessagesSquare className="size-5" />
              <CountDot count={counts.messages} />
            </span>
          </Link>
          <Link to="/saved" search={{ type: undefined }} className={cn(iconButton, "hidden shell:flex")} aria-label={t`Saved`}>
            <Bookmark className="size-5" />
          </Link>
          {/* Quiet: the page's own composer or button is the next step, where it has one. */}
          {onCompose && (
            <button type="button" onClick={onCompose} aria-label={t`New post`} className={cn(iconButton, "shell:hidden")}>
              <Plus className="size-6" />
            </button>
          )}
          <AccountMenu adminLinks={adminLinks} moderationCount={counts.moderation} onGoLive={onGoLive} />
        </div>
      </div>
      <SectionNav pathname={pathname} spacesOpen={spacesOpen} onOpenSpaces={onOpenSpaces} />
    </header>
  );
}

/**
 * On phones an event, a course or a lesson has no chrome: once its title has scrolled away, a 56px bar brings back the way
 * out and the name. At the top of the page the page's own back link does that job, so the two never show together.
 */
export function DetailBar({ detail }: { detail: Detail }) {
  const { t } = useLingui();
  const shown = useScrolledPast(() => document.querySelector("main h1"), 0);
  // The page's own queries, so nothing is fetched twice.
  const lesson = useQuery({ ...orpc.courses.lesson.queryOptions({ input: { lessonId: detail.id } }), enabled: detail.kind === "lesson", retry: false });
  const event = useQuery({ ...orpc.events.get.queryOptions({ input: { eventId: detail.id } }), enabled: detail.kind === "event", retry: false });
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId: detail.id } }), enabled: detail.kind === "course", retry: false });
  if (!shown) return null;
  const title = lesson.data?.title ?? event.data?.title ?? course.data?.name;
  const back = buttonVariants({ variant: "ghost", size: "icon", className: "-ml-2" });
  return (
    <div className="fixed inset-x-0 top-0 z-30 flex h-14 min-w-0 items-center gap-2 border-b bg-background px-4 shell:hidden">
      {detail.kind === "lesson" && lesson.data ? (
        <Link to="/courses/$courseId" params={{ courseId: lesson.data.courseId }} aria-label={t`Back to the course`} className={back}>
          <ArrowLeft />
        </Link>
      ) : detail.kind === "event" && event.data ? (
        <Link to="/spaces/$spaceId" params={{ spaceId: event.data.spaceId }} aria-label={t`Back to space`} className={back}>
          <ArrowLeft />
        </Link>
      ) : (
        <Link to="/courses" aria-label={t`Back to courses`} className={back}>
          <ArrowLeft />
        </Link>
      )}
      <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
    </div>
  );
}

/** Below lg, the sidebar (spaces, or the admin nav on admin pages) opens from "Spaces" in the section row. */
export function SpacesSheet({
  open,
  onOpenChange,
  admin,
  adminLinks,
  moderationCount,
  unread,
  onAsk,
  onGoLive,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  admin: boolean;
  adminLinks: AdminLink[];
  moderationCount: number;
  unread?: { space: { id: string } | null; unreadCount: number }[];
  onAsk: () => void;
  onGoLive: () => void;
}) {
  const { t } = useLingui();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={admin ? t`Admin` : t`Spaces`}
      className="top-0 left-0 h-dvh max-h-dvh w-[280px] max-w-[280px] translate-x-0 translate-y-0 gap-3 overflow-hidden rounded-none p-4 data-ending-style:scale-100 data-starting-style:scale-100"
    >
      <ScrollColumn id="community-spaces">
        {admin ? <AdminNav links={adminLinks} moderationCount={moderationCount} /> : <SpaceNav unread={unread} onAsk={onAsk} onGoLive={onGoLive} />}
      </ScrollColumn>
    </Dialog>
  );
}

const CountDot = ({ count }: { count: number }) =>
  count > 0 ? (
    <span className="absolute -top-2.5 left-3 flex min-h-[18px] min-w-[18px] items-center justify-center rounded-full bg-primary px-1 text-xs leading-4 font-semibold text-primary-foreground ring-2 ring-background">
      {count > 99 ? "99+" : count}
    </span>
  ) : null;

/** Avatar menu: my profile and settings, theme, the admin pages for staff, sign out ("Me" on phones). */
function AccountMenu({ adminLinks, moderationCount, onGoLive }: { adminLinks: AdminLink[]; moderationCount: number; onGoLive: () => void }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [theme, setTheme] = useTheme();
  const { t } = useLingui();
  if (!me.data) return <span className="size-11" />;
  const leave = async () => {
    if (!(await signOut())) return;
    queryClient.clear();
    navigate({ to: "/login" });
  };
  const go = (to: string) => navigate({ to });
  const themes: [ThemeChoice, string, ReactNode][] = [
    ["system", t({ message: "System", context: "theme" }), <Monitor key="s" className="size-4" />],
    ["light", t({ message: "Light", context: "theme" }), <Sun key="l" className="size-4" />],
    ["dark", t({ message: "Dark", context: "theme" }), <Moon key="d" className="size-4" />],
  ];
  return (
    <Menu
      label={t`My account menu`}
      triggerClassName="relative flex size-11 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      className="w-64"
      trigger={
        <>
          <ActorAvatar actor={me.data} size={32} />
          {moderationCount > 0 && <span className="absolute top-1.5 right-1.5 size-2.5 rounded-full bg-primary ring-2 ring-background" role="img" aria-label={t`Content waiting for review`} />}
        </>
      }
    >
      <div className="flex items-center gap-2.5 px-2.5 py-2">
        <ActorAvatar actor={me.data} size={36} />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{me.data.displayName}</p>
          <p className="truncate text-meta text-muted-foreground">@{me.data.handle}</p>
        </div>
      </div>
      <MenuSeparator />
      <MenuItem onClick={() => navigate({ to: "/members/$actorId", params: { actorId: me.data.id } })}>
        <Trans>My profile</Trans>
      </MenuItem>
      <MenuItem onClick={() => go("/settings")}>
        <Trans>Settings</Trans>
      </MenuItem>
      <MenuItem onClick={() => navigate({ to: "/saved", search: { type: undefined } })}>
        <Trans>My saved items</Trans>
      </MenuItem>
      <MenuItem onClick={() => navigate({ to: "/access", search: { actorId: undefined } })}>
        <Trans>My access</Trans>
      </MenuItem>
      <MenuItem onClick={() => go("/leaderboard")}>
        <Trans>Leaderboard</Trans>
      </MenuItem>
      <MenuItem onClick={onGoLive}>
        <Trans>Go live</Trans>
      </MenuItem>
      <MenuSeparator />
      <div className="flex gap-1 px-1.5 py-1" role="group" aria-label={t`Appearance`}>
        {themes.map(([value, label, icon]) => (
          <button
            key={value}
            type="button"
            aria-pressed={theme === value}
            onClick={() => setTheme(value)}
            className={cn("flex h-9 min-h-6 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1 text-meta text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background", theme === value && selectedClass)}
          >
            <span className="shrink-0">{icon}</span> <span className="truncate">{label}</span>
          </button>
        ))}
      </div>
      {adminLinks.length > 0 && (
        <>
          <MenuSeparator />
          <MenuItem className={menuRow} onClick={() => go(adminLinks[0]!.to)}>
            <RowIcon icon={Settings2} className="text-muted-foreground" /> <Trans>Admin</Trans>
            {moderationCount > 0 && <UnreadBadge count={moderationCount} />}
          </MenuItem>
        </>
      )}
      <MenuSeparator />
      <MenuItem className="text-muted-foreground" onClick={leave}>
        <Trans>Sign out</Trans>
      </MenuItem>
    </Menu>
  );
}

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

/** Something was said there since the viewer last looked: unread waits for them, so it is blue; a number is a message. */
function NewsDot() {
  const { t } = useLingui();
  return <span className="ml-auto size-2 shrink-0 rounded-full bg-primary" role="img" aria-label={t`New activity`} />;
}

/** The community sidebar: "Feed", the space groups with unread counts and locks, links, and "Ask AI" at the bottom. */
export function SpaceNav({ unread, onAsk, onGoLive }: { unread?: { space: { id: string } | null; unreadCount: number }[]; onAsk: () => void; onGoLive: () => void }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const [collapsed, toggleGroup] = useCollapsedGroups(me.data?.id);
  const sidebar = useQuery({ ...orpc.spaces.list.queryOptions(), refetchInterval: 60_000 });
  const links = useQuery(orpc.community.links.queryOptions());
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const postId = /^\/posts\/([^/]+)/.exec(pathname)?.[1];
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId: postId! } }), enabled: !!postId, retry: false });
  const activeSpaceId = post.data?.spaceId;
  const spaceUnread = new Map(unread?.filter((c) => c.space).map((c) => [c.space!.id, c.unreadCount]));
  const viewedSpaceId = activeSpaceId ?? /^\/spaces\/([^/]+)/.exec(pathname)?.[1];
  /** What is new in a space the viewer is not looking at. */
  const newIn = (space: { id: string; unreadCount: number }) => (space.id === viewedSpaceId ? 0 : (spaceUnread.get(space.id) ?? space.unreadCount));
  const spaceLinks = (groupId: string | null) =>
    sidebar.data?.spaces
      .filter((s) => s.inSidebar && s.groupId === groupId)
      .map((space) => {
        const count = newIn(space);
        const viewing = activeSpaceId === space.id;
        return (
          // News is weight and a dot (or a number); a space with nothing new keeps the normal ink.
          <Link key={space.id} to="/spaces/$spaceId" params={{ spaceId: space.id }} className={cn(navItem, count > 0 && "font-semibold", viewing && currentClass)} aria-current={viewing ? "true" : undefined}>
            {() => (
              <>
                <RowIcon emoji={space.emoji ?? (space.type === "course" ? "📘" : "#")} />
                <span className="min-w-0 truncate">{space.name}</span>
                {space.visibility === "private" && !space.isMember ? <LockIcon /> : space.type === "chat" ? <UnreadBadge count={count} /> : count > 0 && <NewsDot />}
              </>
            )}
          </Link>
        );
      });
  const ungrouped = spaceLinks(null);
  const { t } = useLingui();
  return (
    <>
      <nav aria-label={t`Spaces`} className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <Link to="/" className={navItem} activeOptions={{ exact: true, includeSearch: false }}>
            <RowIcon icon={Home} /> <span className="truncate"><Trans>Feed</Trans></span>
          </Link>
          {ungrouped}
        </div>
        {!sidebar.data && <QueryState compact query={sidebar} skeleton={<div className="space-y-2 px-2.5">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-5" />)}</div>} />}
        {sidebar.data?.groups
          .filter((g) => g.inSidebar)
          .map((group) => {
            const closed = collapsed.includes(group.id);
            const groupNews = sidebar.data!.spaces.some((sp) => sp.inSidebar && sp.groupId === group.id && newIn(sp) > 0);
            return (
              <div key={group.id} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  aria-expanded={!closed}
                  onClick={() => toggleGroup(group.id)}
                  className="group/header flex h-7 min-h-6 items-center gap-1 rounded-md px-2.5 text-left text-meta font-semibold text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <span className="truncate">{group.name}</span>
                  <ChevronDown strokeWidth={1.75} className={cn("size-3.5 shrink-0 opacity-0 transition-transform group-hover/header:opacity-100 focus-visible:opacity-100", closed ? "-rotate-90 opacity-100" : "")} aria-hidden />
                  {closed && groupNews && <NewsDot />}
                </button>
                {!closed && spaceLinks(group.id)}
              </div>
            );
          })}
        <div className="flex flex-col gap-0.5">
          <Link to="/spaces" className={cn(navItem, "text-muted-foreground")} activeOptions={{ exact: true }}>
            <RowIcon icon={Plus} /> <span className="truncate"><Trans>Browse spaces</Trans></span>
          </Link>
        </div>
        <div className="flex flex-col gap-0.5">
          <div className="flex h-7 items-center px-2.5 text-meta font-semibold text-foreground/80"><Trans>Links</Trans></div>
          <Link to="/rules" className={navItem}>
            <RowIcon icon={ScrollText} /> <span className="truncate"><Trans>Community rules</Trans></span>
          </Link>
          <a href="/about" className={navItem}>
            <RowIcon icon={Info} /> <span className="truncate"><Trans>About</Trans></span>
          </a>
          {links.data?.items.map((link) => (
            <a key={link.id} href={link.url} {...(link.url.startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })} className={navItem}>
              {link.emoji ? <RowIcon emoji={link.emoji} /> : <RowIcon icon={Link2} />}
              <span className="truncate">{link.label}</span>
            </a>
          ))}
        </div>
      </nav>
      <button type="button" onClick={onGoLive} className="mt-auto mb-2 flex min-h-6 shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <RowIcon icon={Radio} className="text-destructive" /> <Trans>Go live</Trans>
      </button>
      {/* The single member-facing entry to the community agent (design v0.4: bottom of the sidebar). */}
      <button type="button" onClick={onAsk} className="flex min-h-6 shrink-0 items-center gap-2.5 rounded-md border border-input bg-card p-2.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[28%] border-[1.5px] border-input bg-muted text-sm font-semibold text-agent-mark">{t({ message: "AI", comment: "One-glyph avatar of the community agent in the sidebar's Ask AI entry" })}</span>
        <span className="min-w-0">
          <span className="block text-meta font-semibold"><Trans>Ask AI</Trans></span>
          <span className="block text-meta text-muted-foreground"><Trans>Anything about the community</Trans></span>
        </span>
      </button>
    </>
  );
}

function LockIcon() {
  const { t } = useLingui();
  return (
    <svg viewBox="0 0 24 24" className="ml-auto size-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75" role="img" aria-label={t`Private`}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}

export function AdminNav({ links, moderationCount }: { links: AdminLink[]; moderationCount: number }) {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Admin`} className="flex flex-col gap-0.5">
      <Link to="/" className={cn(navItem, "mb-2 text-muted-foreground")}>
        <RowIcon icon={ArrowLeft} /> <span className="truncate"><Trans>Back to community</Trans></span>
      </Link>
      <div className="flex h-7 items-center px-2.5 text-meta font-semibold tracking-[0.02em] text-muted-foreground"><Trans>Admin</Trans></div>
      {links.map((l) => (
        <Link key={l.to} to={l.to} search={"search" in l ? l.search : undefined} className={navItem}>
          <RowIcon icon={l.icon} /> <span className="truncate">{t(l.label)}</span>
          {l.to === "/admin/moderation" && <UnreadBadge count={moderationCount} />}
        </Link>
      ))}
    </nav>
  );
}

/** Phones: admin pages scroll sideways at the top of the page. */
export function AdminStrip({ links }: { links: AdminLink[] }) {
  const { t } = useLingui();
  return (
    <nav aria-label={t`Admin`} className="-mx-4 mb-4 flex max-w-none gap-1 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:hidden">
      {links.map((l) => (
        <Link key={l.to} to={l.to} search={"search" in l ? l.search : undefined} className={cn(topLink, "border", currentLinkClass)}>
          {t(l.label)}
        </Link>
      ))}
    </nav>
  );
}
