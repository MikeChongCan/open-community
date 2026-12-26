import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import { BookOpen, CalendarCheck, CalendarDays, Check, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { CourseProgress } from "@/components/course-progress";
import { EventDateBlock } from "@/components/events";
import { GetStarted, useGetStarted } from "@/components/onboarding";
import { hm } from "@/lib/events";
import { orpc } from "@/lib/api";
import type { Post } from "@/lib/posts";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Skeleton } from "@/components/ui/states";
import { textActionClass } from "@/components/ui/text-action";
import { cn } from "@/lib/utils";
import { comingSoon, homeNextText, nextCourse, notificationLabel, pageOptions, previewText, railQueries, titleText, visibleMeta, waitingDiscussions, type Client, type HomeNext, type Waiting } from "@terminus/client";

/** A row of a rail list: the title in it takes the underline under the pointer. */
export const railItemClass = "rounded-md px-2 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const moreClass = cn("flex min-h-6 shrink-0 items-center text-meta", textActionClass);

/** A list beside the page, on the same quiet card as the feed's posts. */
export function RailSection({ title, more, children }: { title: string; more?: { to: "/events"; label: string } | { to: "/spaces/$spaceId"; params: { spaceId: string }; label: string }; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-3">
      <div className="mb-1 flex items-center justify-between gap-2 px-2">
        <h2 className="min-w-0 text-sm font-semibold wrap-anywhere text-foreground">{title}</h2>
        {more &&
          (more.to === "/events" ? (
            <Link to="/events" className={moreClass}>
              {more.label}
            </Link>
          ) : (
            <Link to="/spaces/$spaceId" params={more.params} className={moreClass}>
              {more.label}
            </Link>
          ))}
      </div>
      <div className="space-y-0.5">{children}</div>
    </section>
  );
}

/** "Ana · 3 likes · 2 comments" under a rail link: a part the viewer may not see is left out with its dot. */
export function PostMeta({ post, likes = false, className }: { post: Post; likes?: boolean; className?: string }) {
  const meta = visibleMeta(post);
  const parts = [
    meta.author?.displayName,
    likes && meta.likes !== null && plural(meta.likes, { one: "# like", other: "# likes" }),
    meta.comments !== null && plural(meta.comments, { one: "# comment", other: "# comments" }),
  ].filter(Boolean);
  return parts.length ? <span className={className}>{parts.join(" · ")}</span> : null;
}

/** A post in a rail: its title, then a quiet line with who wrote it and how many comments (nothing where hidden). */
export function RailPost({ post }: { post: Post }) {
  return (
    <Link to="/posts/$postId" params={{ postId: post.id }} className={cn("group block min-h-6", railItemClass)}>
      <span className="line-clamp-2 text-sm font-medium wrap-anywhere group-hover:underline">{titleText(post.title ?? previewText(post.bodyText).slice(0, 60))}</span>
      <PostMeta post={post} className="block text-meta text-muted-foreground" />
    </Link>
  );
}

type Event = Awaited<ReturnType<Client["events"]["list"]>>["items"][number];

/**
 * What waits for this member on Home, in the order of the shared rule: new replies to them, events they signed up for
 * that start soon, and their next lesson. The rail shows at most two of the three groups.
 */
export function useYourRail(enabled: boolean) {
  const queries = railQueries(orpc);
  const notifications = useQuery({ ...queries.notifications, enabled });
  const going = useQuery({ ...queries.going, enabled });
  const courses = useQuery({ ...queries.courses, enabled });
  const waiting = waitingDiscussions(notifications.data?.items ?? []);
  const events = comingSoon(going.data?.items ?? []);
  const course = nextCourse(courses.data?.items ?? []);
  const lessonShown = !!course && (waiting.length ? 1 : 0) + (events.length ? 1 : 0) < 2;
  const detail = useQuery({ ...queries.course(course?.id ?? ""), enabled: enabled && lessonShown });
  const lesson = lessonShown ? detail.data?.sections.flatMap((s) => s.lessons).find((l) => l.id === course.nextLessonId) : undefined;
  return {
    // `isLoading`, not `isPending`: a query that is off has nothing to wait for.
    loading: notifications.isLoading || going.isLoading || courses.isLoading || detail.isLoading,
    waiting,
    events,
    next: lesson && course ? { course, lesson } : null,
  };
}

/** A post nobody has answered or liked is not trending. */
const engaged = (posts: Post[]) => posts.filter((p) => p.commentCount > 0 || !!p.likeCount);

/**
 * What the community's rail has to show on Home (`welcome`) or a space. Home puts what is the member's own first; with
 * none of that, and in a space, it is upcoming events and trending posts. `show` is false once that is all empty; while
 * loading it is true, so the column does not move.
 */
export function useCommunityRail(welcome: boolean) {
  const yours = useYourRail(welcome);
  const personal = yours.waiting.length > 0 || yours.events.length > 0 || !!yours.next;
  const general = !welcome || (!yours.loading && !personal);
  const events = useQuery({ ...orpc.events.list.queryOptions({ input: { filter: "upcoming", limit: 3 } }), enabled: general });
  const featured = useQuery({ ...orpc.feed.trending.queryOptions({ input: { limit: 5 } }), enabled: general });
  const pinned = engaged(featured.data?.items ?? []);
  // Posts the admins pinned to the trending list first; otherwise the most reactions + comments in the last 7 days.
  const top = useQuery({ ...orpc.feed.home.queryOptions({ input: { sort: "top_7d", limit: 5 } }), enabled: general && featured.isSuccess && !pinned.length, ...pageOptions });
  const trending = general ? (pinned.length ? pinned : engaged(top.data?.items ?? [])) : [];
  const unfinished = useGetStarted();
  const getStarted = welcome && unfinished;
  const upcoming = general ? (events.data?.items ?? []) : [];
  const loading = yours.loading || events.isLoading || featured.isLoading || top.isLoading;
  return { yours, loading, events: upcoming, trending, getStarted, show: loading || personal || upcoming.length > 0 || trending.length > 0 || getStarted };
}

/** Where in the post the reply is. The first reply to a new member opens with quick responses. */
const replyHash = ({ latest }: Waiting) =>
  latest.data.firstReply ? `reply-${latest.subjectId}` : latest.subjectType === "comment" ? `comment-${latest.subjectId}` : "comments";

/** Who did what, in a waiting discussion. */
function useAsked() {
  const { t } = useLingui();
  return ({ latest }: Waiting) => `${latest.actor?.displayName ?? t`Someone`} ${notificationLabel(latest.type, latest.data)}`;
}

/** What is waiting: the post, who did what, and the blue dot of something unread. Opening the post marks it read. */
function WaitingRow({ item }: { item: Waiting }) {
  const { t } = useLingui();
  const asked = useAsked();
  return (
    <Link to="/posts/$postId" params={{ postId: item.postId }} hash={replyHash(item)} className={cn("group flex min-h-6 items-start gap-2", railItemClass)}>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium wrap-anywhere group-hover:underline">{titleText(item.title)}</span>
        <span className="block text-meta wrap-anywhere text-muted-foreground">{asked(item)}</span>
      </span>
      <span className="mt-1.5 size-2 shrink-0 rounded-full bg-primary" role="img" aria-label={t`Unread`} />
    </Link>
  );
}

const nextClass =
  "flex min-h-10 min-w-0 items-center gap-2 rounded-md px-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

/**
 * Where the rail does not show: only the most important thing, on one light row. One press goes there; several waiting
 * discussions open their list first.
 */
export function HomeNextRow({ next, className }: { next: HomeNext; className?: string }) {
  const navigate = useNavigate();
  const asked = useAsked();
  const { title, detail } = homeNextText(next);
  const going = next.kind === "event" && next.event.viewer.rsvp === "going";
  const Icon = next.kind === "lesson" ? BookOpen : going ? CalendarCheck : CalendarDays;
  const body = (
    <>
      {next.kind === "discussions" ? (
        <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden />
      ) : (
        <Icon className={cn("size-4 shrink-0 max-sm:hidden", going ? "text-primary" : "text-muted-foreground")} aria-hidden />
      )}
      <span className="min-w-0">
        <span className={cn("text-sm leading-5 font-medium wrap-anywhere", detail ? "line-clamp-1" : "line-clamp-2")}>{title}</span>
        {detail && <span className="line-clamp-1 text-meta leading-4 wrap-anywhere text-muted-foreground">{detail}</span>}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </>
  );
  const linkClass = cn(nextClass, className);
  if (next.kind === "lesson")
    return (
      <Link to="/lessons/$lessonId" params={{ lessonId: next.lesson.id }} className={linkClass}>
        {body}
      </Link>
    );
  if (next.kind === "event")
    return (
      <Link to="/events/$eventId" params={{ eventId: next.event.id }} className={linkClass}>
        {body}
      </Link>
    );
  const [first, ...more] = next.waiting;
  const open = (item: Waiting) => navigate({ to: "/posts/$postId", params: { postId: item.postId }, hash: replyHash(item) });
  if (!more.length)
    return (
      <Link to="/posts/$postId" params={{ postId: first!.postId }} hash={replyHash(first!)} className={linkClass}>
        {body}
      </Link>
    );
  return (
    <Menu trigger={body} label={title} triggerClassName={linkClass} className="w-80">
      {next.waiting.map((item) => (
        <MenuItem key={item.postId} hint={asked(item)} onClick={() => void open(item)}>
          <span className="line-clamp-2 wrap-anywhere">{titleText(item.title)}</span>
        </MenuItem>
      ))}
    </Menu>
  );
}

/** An event in the rail. One the member is going to has the blue chip and a check; a waitlist place says so. */
function RailEvent({ event }: { event: Event }) {
  const { rsvp } = event.viewer;
  const going = rsvp === "going";
  return (
    <Link to="/events/$eventId" params={{ eventId: event.id }} className={cn("group flex min-h-6 items-center gap-3", railItemClass)}>
      <EventDateBlock event={event} className={going ? "border-transparent bg-accent *:text-accent-foreground" : undefined} />
      <span className="min-w-0">
        <span className="line-clamp-2 text-sm font-medium wrap-anywhere group-hover:underline">{event.title}</span>
        <span className="flex flex-wrap items-center gap-x-1.5 text-meta text-muted-foreground">
          {hm(event.startsAt)}
          {going && (
            <span className="inline-flex items-center gap-1 text-primary">
              <Check className="size-3.5" aria-hidden />
              <Trans context="rsvp">Going</Trans>
            </span>
          )}
          {rsvp === "waitlist" && (
            <span>
              · <Trans>On the waitlist</Trans>
            </span>
          )}
        </span>
      </span>
    </Link>
  );
}

/**
 * The rail of Home and of a space, and on Home the Get Started row. With nothing to show there is no rail at all, so the
 * page centres its column.
 */
export function CommunityRail({ welcome = false, className }: { welcome?: boolean; className?: string }) {
  const { t } = useLingui();
  const { yours, loading, events, trending, getStarted, show } = useCommunityRail(welcome);
  if (!show) return null;
  const sections = loading ? (
    <>
      <Skeleton className="h-40 rounded-xl" />
      <Skeleton className="h-32 rounded-xl" />
    </>
  ) : (
    <>
      {yours.waiting.length > 0 && (
        <RailSection title={t`Waiting for you`}>
          {yours.waiting.slice(0, 3).map((item) => (
            <WaitingRow key={item.postId} item={item} />
          ))}
        </RailSection>
      )}
      {yours.events.length > 0 && (
        <RailSection title={t`Your events`} more={{ to: "/events", label: t`See all` }}>
          {yours.events.map((e) => (
            <RailEvent key={e.id} event={e} />
          ))}
        </RailSection>
      )}
      {yours.next && (
        <RailSection title={t`Continue learning`}>
          <Link to="/lessons/$lessonId" params={{ lessonId: yours.next.lesson.id }} className={cn("group block min-h-6", railItemClass)}>
            <span className="line-clamp-2 text-sm font-medium wrap-anywhere group-hover:underline">{yours.next.lesson.title}</span>
            <span className="block truncate text-meta text-muted-foreground">{yours.next.course.name}</span>
            <CourseProgress progress={yours.next.course.progress} className="mt-2" />
          </Link>
        </RailSection>
      )}
      {events.length > 0 && (
        <RailSection title={t`Upcoming events`} more={{ to: "/events", label: t`See all` }}>
          {events.map((e) => (
            <RailEvent key={e.id} event={e} />
          ))}
        </RailSection>
      )}
      {trending.length > 0 && (
        <RailSection title={t`Trending posts`}>
          {trending.map((p) => (
            <RailPost key={p.id} post={p} />
          ))}
        </RailSection>
      )}
    </>
  );
  return (
    <aside data-rail aria-busy={loading || undefined} className={cn("hidden w-[300px] shrink-0 space-y-4 xl:block", className)}>
      {getStarted && <GetStarted />}
      {sections}
    </aside>
  );
}
