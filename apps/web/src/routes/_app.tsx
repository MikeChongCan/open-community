import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { createFileRoute, Link, Outlet, redirect, useRouterState } from "@tanstack/react-router";
import { deviceTimeZone } from "@terminus/client";
import { AssistantPanel } from "@/components/assistant";
import { ADMIN_LINKS, AdminNav, AdminStrip, BottomTabs, type Detail, DetailBar, ScrollColumn, SpaceNav, SpacesSheet, TopBar } from "@/components/shell-nav";
import { NewPostDialog } from "@/components/composer";
import { StartLiveDialog } from "@/components/start-live";
import { useModerationCount } from "@/components/moderation";
import { CommunityRail, RailPost, RailSection, useCommunityRail } from "@/components/right-rail";
import { CommandSearch, useCommandKey } from "@/components/search";
import { useCanCreateEvent } from "@/components/events";
import { pageCreates, SIDEBAR_QUERY } from "@/lib/shell";
import { PublicHome } from "@/components/public-home";
import { publicApi, publicKeys, useCommerceEnabled } from "@/lib/commerce";
import { useNewsletterEnabled } from "@/lib/newsletter";
import { siteInfoQuery } from "@/lib/waitlist";
import { checkingSignIn } from "@/lib/post-draft";
import { useVisibleViewport } from "@/lib/viewport";
import { authClient, client, errorCode, orpc } from "@/lib/api";
import { isChatScreen, useChatEvents } from "@/lib/chat";
import { switchLocale } from "@/lib/i18n";
import { useBrandColor } from "@/lib/theme";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const openDrafts = checkingSignIn();
    const { data, error } = await authClient.getSession().catch((e: unknown) => ({ data: null, error: e }));
    // Not signed out (401) but unreachable: keep the shell if the person is already loaded, otherwise show the retry
    // screen (a full reload while offline) rather than sending them to sign in.
    if (error && (error as { status?: number }).status !== 401) {
      if (context.queryClient.getQueryData(orpc.me.get.queryKey())) return { publicHome: false };
      throw error;
    }
    if (!data) {
      // Signed-out visitors at "/" get the brand landing page when the community sells or shows public courses, or when
      // the site is in waitlist mode (the page then carries the waitlist form). A published admin landing page is served
      // by the API before the app loads, so reaching this point means there is none.
      if (location.pathname === "/") {
        const [courses, site] = await Promise.all([
          context.queryClient.fetchQuery({ queryKey: publicKeys.courses, queryFn: publicApi.courses, staleTime: 60_000 }).catch(() => null),
          context.queryClient.fetchQuery(siteInfoQuery).catch(() => null),
        ]);
        if (courses?.items.length || site?.launchMode === "waitlist") return { publicHome: true };
      }
      // Back to the page that was opened (a shared post link) after signing in.
      throw redirect({ to: "/login", search: { redirect: location.href === "/" ? undefined : location.href } });
    }
    void openDrafts(data.user.id);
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
    return { publicHome: false };
  },
  component: AppRoute,
});

/** The signed-in shell, or the public landing page for visitors at "/" (no queries that need a session run then). */
function AppRoute() {
  const { publicHome } = Route.useRouteContext();
  return publicHome ? <PublicHome /> : <AppLayout />;
}

/*
 * The shell. From `shell` (768px) the header holds search, notifications, messages, saved and the avatar, with one row of
 * sections under it (Home first, what does not fit in "More") until lg (1024px), where the sections move into the header
 * and a 260px sidebar appears; below lg the sidebar is a 280px spaces drawer. A phone (below `shell`) has logo, name,
 * avatar and, on a page with nothing of its own to write with, a "+"; four bottom tabs hold Home, Notifications,
 * Messages and Search.
 *
 * A detail screen (a post, a conversation, a lesson, an event, a course) is the thing the member opened, so on a phone it
 * gets the screen: no header, and no tabs where there is a field to type in (post, conversation, lesson). A post and a
 * conversation draw their own bar; the others get one with the way back once their title has scrolled away. From `shell`
 * they keep the header like any page.
 *
 * The spaces sidebar stays from lg only on the feed, a space, or a post; every other top-nav page (lessons, members,
 * events, courses, leaderboard, search, notifications, saved, messages, settings, welcome) drops it so the content is
 * one centred column (max 1100px, at least 32px gutters) with no empty sidebar gap. Home, a space and a post keep the
 * sidebar and share one max-680 column, so its left edge stays put when a post opens; the other sidebar pages use
 * max-720. From xl a page with a rail gets its own track and the column+rail group centres right of the sidebar with
 * matched gutters. Admin pages swap the sidebar for the admin nav.
 *
 * A chat screen (Messages, a chat space) fits the visible viewport instead of scrolling the page: the shell is a fixed
 * column, the bottom tabs take their place in it, and every box down to the conversation passes the height on. So the
 * composer is in view whatever the names and pinned messages above it take, with or without the on-screen keyboard.
 * When the visible height is short (`short-window`), a phone drops the header, and hides the tabs while the member types;
 * a wider window below lg drops the section row, and the header only while the member types.
 */

const DETAIL_ROUTES = { posts: "post", messages: "conversation", lessons: "lesson", events: "event", courses: "course" } as const;

function detailScreen(pathname: string): Detail | null {
  const [, section, id] = /^\/(posts|messages|lessons|events|courses)\/([^/]+)$/.exec(pathname) ?? [];
  // The thread list is a section of Messages, not a conversation.
  if (!section || !id || id === "threads") return null;
  return { kind: DETAIL_ROUTES[section as keyof typeof DETAIL_ROUTES], id };
}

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
  const browserZone = deviceTimeZone() ?? "UTC";
  useEffect(() => {
    if (me.data && me.data.timezone !== browserZone && !setTimezone.isPending && !setTimezone.isError) setTimezone.mutate({ timezone: browserZone });
  }, [me.data?.timezone, browserZone]);
  // The member's own language drives the UI; without one, the language chosen at boot (query, cookie, browser) stays.
  const memberLanguage = me.data?.memberLanguage;
  useEffect(() => {
    if (memberLanguage) void switchLocale(memberLanguage);
  }, [memberLanguage]);
  const moderationCount = useModerationCount(isStaff);
  // ⌘K search (which can also ask) and the single member-facing "Ask AI" entry (design v0.4).
  const [searchOpen, setSearchOpen] = useState(false);
  const [ask, setAsk] = useState<{ open: boolean; q?: string }>({ open: false });
  const [composing, setComposing] = useState(false);
  const [goingLive, setGoingLive] = useState(false);
  const [spacesOpen, setSpacesOpen] = useState(false);
  useCommandKey(useCallback(() => setSearchOpen(true), []));
  const canCreateEvent = useCanCreateEvent();
  const inbox = useQuery({ ...orpc.chat.conversations.queryOptions({ input: { filter: "all" } }), enabled: !!me.data });
  const notificationCounts = useQuery({ ...orpc.notifications.counts.queryOptions(), enabled: !!me.data, refetchInterval: 60_000 });
  const admin = pathname.startsWith("/admin");
  // A number means someone is waiting for the viewer: messages sent to them, not what was said in chat spaces.
  const waiting = inbox.data?.items.reduce((n, c) => n + (c.kind !== "space" && !c.muted ? c.unreadCount : 0), 0) ?? 0;
  const counts = { notifications: notificationCounts.data?.all ?? 0, messages: waiting, moderation: moderationCount };
  // Payments, group sales and orders only when this deployment sells (hidden while that is unknown).
  const commerceEnabled = useCommerceEnabled();
  // Subscribers and broadcasts only with the mailing list module.
  const newsletterEnabled = useNewsletterEnabled();
  const adminLinks = ADMIN_LINKS.filter(
    (l) =>
      (isAdmin || (isStaff && !l.admin)) &&
      (commerceEnabled === true || (l.to !== "/admin/payments" && l.to !== "/admin/groups" && l.to !== "/admin/orders")) &&
      (newsletterEnabled === true || (l.to !== "/admin/subscribers" && l.to !== "/admin/broadcasts")),
  );
  // Messages fill the space under the bars edge to edge.
  const flush = pathname.startsWith("/messages");
  // Same query as the space page: a chat space is a chat screen once it is known to be one.
  const openSpaceId = /^\/spaces\/([0-9a-f-]{36})$/.exec(pathname)?.[1];
  const openSpace = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: openSpaceId! } }), enabled: !!openSpaceId, retry: false });
  const chatSpace = !!openSpaceId && isChatScreen(openSpace.data);
  const fit = flush || chatSpace;
  const visible = useVisibleViewport();
  const box = fit ? visible : null;
  // The spaces sidebar shows only beside the feed, a space or a post. Admin keeps its own nav; a lesson has its outline.
  const spacesSidebar = pathname === "/" || pathname.startsWith("/spaces") || pathname.startsWith("/posts");
  const showSidebar = admin || spacesSidebar;
  const detail = detailScreen(pathname);
  const postDetail = detail?.kind === "post";
  // Home's rail and a post's share the shell's track. A space renders its own rail inside its two-column grid.
  const rail = !admin && (pathname === "/" || postDetail);
  const hasOwnCreate = pageCreates(pathname, { admin: isAdmin, canCreateEvent }, openSpace.data);
  // A route change (a space picked in the drawer) and a desktop width both put the drawer away.
  useEffect(() => {
    setSpacesOpen(false);
  }, [pathname]);
  useEffect(() => {
    const wide = window.matchMedia(SIDEBAR_QUERY);
    const close = () => {
      if (wide.matches) setSpacesOpen(false);
    };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);

  return (
    <div
      data-short={box?.short || undefined}
      className={cn("bg-background", fit ? "group/shell fixed inset-x-0 top-0 flex h-dvh flex-col overflow-hidden" : "min-h-dvh")}
      style={box ? { top: box.top, height: box.height } : undefined}
    >
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
        className="sr-only rounded-md bg-background text-sm font-medium shadow-float outline-none focus:not-sr-only focus:fixed focus:px-4 focus:py-3 focus:top-2 focus:left-2 focus:z-50 focus:ring-2 focus:ring-ring"
      >
        <Trans>Skip to content</Trans>
      </a>
      <TopBar
        counts={counts}
        onSearch={() => setSearchOpen(true)}
        onCompose={hasOwnCreate ? undefined : () => setComposing(true)}
        onGoLive={() => setGoingLive(true)}
        adminLinks={adminLinks}
        spacesOpen={spacesOpen}
        onOpenSpaces={() => setSpacesOpen((open) => !open)}
        hidden={!!detail}
      />
      <div className={cn("flex", fit ? "min-h-0 flex-1" : !showSidebar && "lg:block")}>
        {showSidebar && (
          <aside className={cn("hidden w-sidebar shrink-0 flex-col border-r bg-sidebar lg:flex", !fit && "sticky top-14 h-[calc(100dvh-56px)]")}>
            <ScrollColumn className="px-3 pt-3 pb-4">
              {admin ? <AdminNav links={adminLinks} moderationCount={moderationCount} /> : <SpaceNav unread={inbox.data?.items} onAsk={() => setAsk({ open: true })} onGoLive={() => setGoingLive(true)} />}
            </ScrollColumn>
          </aside>
        )}
        {/* On phones the bottom padding clears the fixed 56px tab bar, the safe area, and 32px of air, so the last row is never under it.
            Beside the sidebar the grid centres one column between equal side tracks (32px padding is the minimum gutter):
            680px on Home, a space and a post, 720px on the other sidebar pages.
            Without the sidebar the column is wider (max 1100px) and still centred, so there is no empty sidebar-sized gap.
            At xl a rail page gets a fourth track: gutter / column (flexible, max 680 or 720) / rail+24px gap / gutter.
            The two 0-min side tracks split the leftover equally on top of the 32px padding, so the whole column+rail
            group centres in the area right of the sidebar (left gap = right gap), and below ~1330px the flexible
            column gives up width instead of overflowing as the old fixed 680px track did. */}
        <div
          className={cn(
            "flex min-w-0 flex-1",
            fit ? "min-h-0 items-stretch" : "items-start",
            flush
              ? "p-0"
              : chatSpace
                ? // Edge to edge on phones; the feed's columns from lg, one row as tall as the window.
                  "p-0 sm:px-4 sm:py-4 short-window:py-0 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,680px)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:px-8 lg:py-6 xl:has-[[data-rail]]:[grid-template-columns:minmax(0,1fr)_minmax(0,680px)_calc(300px+1.5rem)_minmax(0,1fr)]"
              : showSidebar
                ? pathname === "/" || pathname.startsWith("/spaces/") || postDetail
                  ? // Home, a space and a post: one grid, so the column does not move when a post opens. The 300px track
                    // exists only while there is a rail to put in it: Home's and a post's are the shell's own aside, a
                    // space's is inside its page grid, so main then spans the column and the rail track.
                    cn(
                      "gap-8 px-4 pt-4 pb-[calc(3.5rem+env(safe-area-inset-bottom)+2rem)] shell:pb-12 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,680px)_minmax(0,1fr)] lg:gap-0 lg:px-8 lg:pt-6 xl:has-[[data-rail]]:[grid-template-columns:minmax(0,1fr)_minmax(0,680px)_calc(300px+1.5rem)_minmax(0,1fr)]",
                      // A post has no bottom tabs on a phone, so its padding clears only the safe area and air.
                      postDetail && "max-shell:pt-0 max-shell:pb-[calc(env(safe-area-inset-bottom)+1.5rem)]",
                    )
                  : "gap-8 px-4 pt-4 pb-[calc(3.5rem+env(safe-area-inset-bottom)+2rem)] shell:pb-12 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,720px)_minmax(0,1fr)] lg:gap-0 lg:px-8 lg:pt-8"
                : cn(
                    "gap-8 px-4 pt-4 pb-[calc(3.5rem+env(safe-area-inset-bottom)+2rem)] shell:pb-12 lg:mx-auto lg:block lg:w-full lg:max-w-[calc(1100px+4rem)] lg:px-8 lg:pt-8",
                    // No bottom tabs on a phone's lesson.
                    detail?.kind === "lesson" && "max-shell:pb-[env(safe-area-inset-bottom)]",
                  ),
          )}
        >
          {/* A space with a rail spans the two middle tracks at xl (its rail lives in its page grid):
              col-start-2 col-end-4 = column + rail track, 1004px at full width;
              col-start/col-end, because col-span's shorthand would reset col-start-2. */}
          <main id="main" tabIndex={-1} className={cn("w-full min-w-0 outline-none", fit && "flex min-h-0 flex-col", showSidebar && "lg:col-start-2", !admin && pathname.startsWith("/spaces/") && "xl:has-[[data-rail]]:col-end-4")}>
            {admin && <AdminStrip links={adminLinks} />}
            <Outlet />
          </main>
          {rail && <RightRail postId={postDetail ? pathname.split("/")[2] : undefined} />}
        </div>
      </div>
      <SpacesSheet
        open={spacesOpen}
        onOpenChange={setSpacesOpen}
        admin={admin}
        adminLinks={adminLinks}
        moderationCount={moderationCount}
        unread={inbox.data?.items}
        onAsk={() => {
          setSpacesOpen(false);
          setAsk({ open: true });
        }}
        onGoLive={() => {
          setSpacesOpen(false);
          setGoingLive(true);
        }}
      />
      {(detail?.kind === "lesson" || detail?.kind === "event" || detail?.kind === "course") && <DetailBar key={pathname} detail={detail} />}
      {detail?.kind !== "post" && detail?.kind !== "lesson" && detail?.kind !== "conversation" && <BottomTabs counts={counts} inFlow={fit} />}
      <CommandSearch open={searchOpen} onOpenChange={setSearchOpen} onAsk={(q) => setAsk({ open: true, q })} />
      <AssistantPanel open={ask.open} initial={ask.q} onOpenChange={(open) => setAsk((a) => ({ ...a, open }))} />
      {composing && <NewPostDialog open onOpenChange={setComposing} spaceId={openSpace.data?.type === "posts" && openSpace.data.isMember && openSpace.data.canPost ? openSpaceId : undefined} />}
      {goingLive && <StartLiveDialog onOpenChange={setGoingLive} />}
    </div>
  );
}

/** Right rail from 1280px: the community's rail next to the feed; the space's pinned posts and more posts next to a post. */
function RightRail({ postId }: { postId?: string }) {
  if (postId) return <PostRail postId={postId} />;
  return <CommunityRail welcome className="sticky top-20 self-start xl:col-start-3 xl:ml-6" />;
}

/**
 * Beside a post. The track is there exactly when Home has one, filled or not, so the article's left edge is the feed
 * column's and nothing moves sideways when a post opens.
 */
function PostRail({ postId }: { postId: string }) {
  const community = useCommunityRail(true);
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), retry: false });
  const spaceId = post.data?.spaceId;
  const siblings = useQuery({ ...orpc.posts.list.queryOptions({ input: { spaceId: spaceId ?? "", limit: 10 } }), enabled: !!spaceId, retry: false });
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const spaceName = spaces.data?.spaces.find((s) => s.id === spaceId)?.name;
  const others = siblings.data?.items.filter((p) => p.id !== postId) ?? [];
  const pinnedPosts = others.filter((p) => p.pinnedAt);
  const morePosts = others.filter((p) => !p.pinnedAt).slice(0, 5);
  const { t } = useLingui();
  if (!community.show) return null;
  const postLink = (p: (typeof others)[number]) => <RailPost key={p.id} post={p} />;
  return (
    // Below the "Back to" line, so its top is level with the article's.
    <aside data-rail className="sticky top-20 hidden w-[300px] shrink-0 space-y-4 self-start xl:col-start-3 xl:ml-6 xl:block xl:pt-10">
      {pinnedPosts.length > 0 && <RailSection title={t`Pinned posts`}>{pinnedPosts.map(postLink)}</RailSection>}
      {morePosts.length > 0 && (
        <RailSection title={spaceName ? t`More posts in ${spaceName}` : t`More posts`} more={spaceId ? { to: "/spaces/$spaceId", params: { spaceId }, label: t`See all` } : undefined}>
          {morePosts.map(postLink)}
        </RailSection>
      )}
    </aside>
  );
}
