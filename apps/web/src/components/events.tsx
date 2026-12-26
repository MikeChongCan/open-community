import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useNavigate, useRouterState } from "@tanstack/react-router";
import { CalendarDays, CalendarPlus, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, List, Lock, MoreHorizontal, Plus, Rss, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { msg, plural, t } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { addDays, addMonths, calendarDays, calendarRange, dayNumber, dayOf, dayStart, deviceTimeZone, eventsByDay, formatDay, formatDayRange, intlTag, mondayIndex, monthStart, monthTitle, sameMonth, today, viewerTimeZone, zonedInstant, type CalendarDay } from "@terminus/client";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { TopicChips } from "@/components/topic-picker";
import { ImageUploadField } from "@/components/uploads";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast, undoToast } from "@/components/ui/toast";
import { Dialog } from "@/components/ui/dialog";
import { Menu, MenuItem, menuRow } from "@/components/ui/menu";
import { FieldError } from "@/components/ui/field-error";
import { EmptyState, ErrorState, PageSkeleton, SkeletonList, QueryState } from "@/components/ui/states";
import { client, orpc } from "@/lib/api";
import {
  AUDIENCE_LABELS,
  COMMON_TIME_ZONES,
  dateBlock,
  eventParts,
  byMyPlace,
  fromWallInput,
  hm,
  locationLabel,
  offsetLabel,
  ruleLabel,
  RSVP_LABELS,
  toWallInput,
  WEEKDAYS,
  type EventDetail,
  type EventReminder,
  type EventSummary,
  type Recurrence,
} from "@/lib/events";
import { RichTextEditor } from "@/components/editor";
import { EMPTY_DOC, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";
import { chipClass } from "@/components/ui/chip";
import { PageHead } from "@/components/ui/page-head";
import { selectedClass } from "@/components/ui/selected";
import { Badge } from "@/components/ui/badge";

export { inputClass } from "@/components/ui/input";

/** Whether the viewer can make an event anywhere: it needs an event space they may post in (checked again on save). */
export function useCanCreateEvent() {
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const role = useQuery(orpc.me.get.queryOptions()).data?.role;
  return !!sidebar.data?.spaces.some((s) => s.type === "events" && (s.isMember || role === "admin") && (s.postSettings.membersCanPost || role !== "member"));
}

/** Month, day and weekday on a card. Neutral tile: going does not fill it. It grows with large text rather than cutting "Every Sun". */
export function EventDateBlock({ event, className }: { event: Pick<EventSummary, "startsAt" | "series">; className?: string }) {
  const b = dateBlock(event);
  return (
    <div className={cn("flex shrink-0 flex-col items-center justify-start rounded-lg border bg-muted px-px pt-1 text-center", className, "min-h-14 min-w-14")}>
      <span className="text-xs font-semibold text-muted-foreground uppercase">{b.month}</span>
      <span className="text-h2 leading-5 font-bold">{b.day}</span>
      <span className="text-xs font-semibold text-muted-foreground uppercase">{b.week}</span>
    </div>
  );
}

function goingText(e: EventSummary) {
  const going = e.goingCount;
  const left = e.capacity !== null ? e.capacity - e.goingCount : 0;
  const waitlist = e.waitlistCount;
  const parts = [plural(going, { one: "# going", other: "# going" })];
  if (e.capacity !== null) parts.push(e.full ? t({ message: "Full", context: "event capacity" }) : plural(left, { one: "# spot left", other: "# spots left" }));
  if (waitlist) parts.push(plural(waitlist, { one: "# on the waitlist", other: "# on the waitlist" }));
  return parts.join(" · ");
}

/** "Alex, Sam and Jo": names in the active language's list style. */
const listNames = (names: string[]) => new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(names);

/** The one line that heads a day of events: "Tomorrow · Friday, December 25". */
function DayHeading({ day, as: Heading = "h2" }: { day: CalendarDay; as?: "h2" | "h3" }) {
  const { t } = useLingui();
  const now = today();
  const date = formatDay(day, { weekday: "long", month: "long", day: "numeric", ...(day.slice(0, 4) === now.slice(0, 4) ? {} : { year: "numeric" }) });
  const near = day === now ? t`Today` : day === addDays(now, 1) ? t`Tomorrow` : null;
  return <Heading className="text-sm font-semibold">{near ? `${near} · ${date}` : date}</Heading>;
}

/**
 * The member's answer to one event, from a row or from its page. The server decides at the press, so what it says back
 * is what gets told, with Undo (design §5 rule 6): a place, the waitlist, or the waitlist because the last spot went.
 */
export function useRsvp(event: Pick<EventSummary, "id" | "full">) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries();
  return useMutation(
    orpc.events.rsvp.mutationOptions({
      // What the button offered, before the refetch changes it.
      onMutate: () => ({ offeredWaitlist: event.full }),
      onSuccess: async ({ status }, { eventId }, before) => {
        // Pending until the new state is in, so the control changes once, in place.
        await refresh();
        if (status === "not_going") return;
        const message = status === "going" ? t`You're going` : before?.offeredWaitlist ? t`Joined the waitlist` : t`The last spot was just taken. You're on the waitlist.`;
        undoToast(message, () => client.events.rsvp({ eventId, status: "not_going" }).then(refresh));
      },
    }),
  );
}

/**
 * The one next step on a list row, and where it stands afterwards. It shows what the RSVP call would allow
 * (`viewer.rsvpGate`): a button, my place with the way out in a menu, or why there is no button.
 */
function RowRsvp({ event: e, titleId }: { event: EventSummary; titleId: string }) {
  const { t } = useLingui();
  const rsvp = useRsvp(e);
  const slot = useRef<HTMLDivElement>(null);
  const keepFocus = useRef(false);
  const mine = e.viewer.rsvp;
  const gate = e.viewer.rsvpGate;
  const answer = (status: "going" | "not_going") => {
    keepFocus.current = !!slot.current?.contains(document.activeElement) || status === "not_going";
    rsvp.mutate({ eventId: e.id, status }, { onError: (error) => toast({ message: error.message, tone: "error" }) });
  };
  // The control that was pressed is replaced by the next one; a keyboard stays on it.
  useEffect(() => {
    if (rsvp.isPending || !keepFocus.current) return;
    keepFocus.current = false;
    slot.current?.querySelector("button")?.focus();
  }, [rsvp.isPending, mine]);

  const signedUp = mine === "going" || mine === "waitlist";
  // An ended event keeps only the record that I went. Without a place, only an open event gets a button.
  if (signedUp ? e.ended && mine !== "going" : e.ended || gate !== null || e.viewer.authorBlocked) return null;
  // 44px on phones; a long translation wraps inside it rather than leaving a narrow screen.
  const size = "h-auto min-h-11 max-w-full shrink py-1 whitespace-normal md:min-h-9";
  const Icon = mine === "going" ? Check : Clock;
  // What I did is blue (design §1); a waitlist place is not yet mine.
  const look = mine === "going" ? "border-transparent bg-accent text-accent-foreground" : "border-transparent bg-muted text-foreground";
  const state = signedUp && (
    <>
      <Icon className="size-4" aria-hidden /> {RSVP_LABELS[mine]}
    </>
  );
  return (
    <div ref={slot} className="relative z-10 ml-auto flex max-w-full items-center">
      {!signedUp ? (
        <Button variant="outline" className={cn(size, "min-w-24")} aria-describedby={titleId} pending={rsvp.isPending} onClick={() => answer("going")}>
          {e.full ? <Trans>Join waitlist</Trans> : <Trans>RSVP</Trans>}
        </Button>
      ) : !e.ended && gate === null ? (
        <Menu label={`${RSVP_LABELS[mine]}: ${e.title}`} triggerClassName={cn(buttonVariants({ variant: "outline" }), size, look, "hover:bg-muted data-popup-open:bg-muted", mine === "going" && "hover:bg-accent/80 data-popup-open:bg-accent/80", rsvp.isPending && "opacity-50")} trigger={<>{state}<ChevronDown className="size-4" aria-hidden /></>}>
          <MenuItem onClick={() => answer("not_going")}>{mine === "going" ? <Trans>Cancel RSVP</Trans> : <Trans>Leave waitlist</Trans>}</MenuItem>
        </Menu>
      ) : (
        <span className={cn("inline-flex items-center gap-2 rounded-md px-3 text-sm font-medium", size, look)}>{state}</span>
      )}
    </div>
  );
}

/**
 * An event in a list. Below `md` it is a compact row for comparing: date block (left out where a heading already says the
 * day), title, time and place, people and a small picture. From `md` it is a card under its day's heading, with its hosts
 * and a wide cover. The whole row opens the event through the title's link; the RSVP control sits above it, not inside.
 */
export function EventListItem({ event: e, dated = true }: { event: EventSummary; dated?: boolean }) {
  const { t } = useLingui();
  const titleId = useId();
  const [broken, setBroken] = useState<string | null>(null);
  const cover = e.coverUrl && e.coverUrl !== broken ? e.coverUrl : null;
  const hosts = listNames(e.hosts.map((h) => h.displayName));
  // Why there is no button, quietly; "ended" and "not published" the row already shows.
  const gate = e.viewer.rsvpGate;
  const reason = !e.viewer.rsvp || e.viewer.rsvp === "not_going" ? (gate && gate.code !== "ended" && gate.code !== "not_published" ? gate.reason : null) : null;
  // The date block has no year, so a row from another one says it.
  const year = dayOf(e.startsAt).slice(0, 4);
  return (
    <div className="relative flex gap-3 rounded-xl border bg-card p-3 hover:border-input has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring has-[a:focus-visible]:ring-offset-2 has-[a:focus-visible]:ring-offset-background md:gap-4 md:p-4">
      {dated && <EventDateBlock event={e} className="self-start md:hidden" />}
      <div className={cn("grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_1fr] gap-y-1", cover && "gap-x-3 md:gap-x-4")}>
        <div className="flex min-w-0 flex-col gap-1">
          <p className="line-clamp-2 text-body font-semibold wrap-anywhere md:text-h2">
            {e.viewer.authorBlocked ? (
              <span id={titleId}>{e.title}</span>
            ) : (
              <Link id={titleId} to="/events/$eventId" params={{ eventId: e.id }} className="outline-none after:absolute after:inset-0 after:rounded-xl">
                {e.title}
              </Link>
            )}
          </p>
          <p className="text-meta text-muted-foreground wrap-anywhere md:-order-1">
            {year !== today().slice(0, 4) && <span className="md:hidden">{year} · </span>}
            <span className="font-medium text-foreground">{eventParts(e).range}</span> · {locationLabel(e)}
            {e.series && <span className="max-md:hidden"> · {t`Recurring`}</span>}
          </p>
          {e.hosts.length > 0 && (
            <p className="flex min-w-0 items-center gap-2 pt-1 text-meta text-muted-foreground max-md:hidden">
              <span className="flex shrink-0 -space-x-1.5">
                {e.hosts.slice(0, 3).map((h) => (
                  <ActorAvatar key={h.id} actor={h} size={24} className="rounded-full ring-2 ring-card" />
                ))}
              </span>
              <span className="min-w-0 truncate">{t`Hosted by ${hosts}`}</span>
            </p>
          )}
        </div>
        {cover && <img src={cover} onError={() => setBroken(cover)} alt="" loading="lazy" className="col-start-2 row-start-1 size-16 self-start rounded-lg object-cover md:row-span-2 md:aspect-video md:h-auto md:w-56" />}
        {/* One line with the control: its states differ in width, not in height, so the row stays where it is. */}
        <div className={cn("col-span-2 row-start-2 flex min-h-11 flex-wrap items-center gap-2 self-end md:min-h-9", cover && "md:col-span-1")}>
          <div className="flex flex-1 basis-20 flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-meta text-muted-foreground">{goingText(e)}</p>
            {e.status !== "published" && <Badge>{e.status === "draft" ? t`Draft` : e.status === "scheduled" ? t`Scheduled` : t`Pending review`}</Badge>}
            {e.viewer.authorBlocked && (
              <p className="basis-full text-meta text-muted-foreground">
                <Trans>From someone you blocked</Trans>
              </p>
            )}
            {reason && (
              <p className="flex basis-full items-start gap-1.5 text-meta text-muted-foreground">
                <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 wrap-anywhere">{reason}</span>
              </p>
            )}
          </div>
          <RowRsvp event={e} titleId={titleId} />
        </div>
      </div>
    </div>
  );
}

/**
 * The page of an event closed by a block, reached from a notice or the home row: the place I hold in it, to give up.
 * Anything else that is not found says so.
 */
export function MissingEvent({ eventId }: { eventId: string }) {
  // Asked anew: a list kept from before may not have the place yet.
  const held = useQuery({ ...orpc.events.list.queryOptions({ input: { filter: "going", limit: 100 } }), refetchOnMount: "always" });
  const event = held.data?.items.find((e) => e.id === eventId && e.viewer.authorBlocked);
  const [shown, setShown] = useState(false);
  if (event && !shown) setShown(true);
  if (held.isLoading || (!event && !shown && held.isFetching)) return <PageSkeleton />;
  if (event) return <EventListItem event={event} />;
  // Given up: there is nothing left here, and saying it does not exist would be about something else.
  if (shown) return <Navigate to="/events" replace />;
  return (
    <p className="text-sm text-muted-foreground">
      <Trans>This event doesn't exist or was cancelled.</Trans>
    </p>
  );
}

/** Events in the order given, under one heading for each day they start on (in the viewer's zone). Where the column is wide
 *  enough the day stands beside its events. On a phone each row's date block says the day, so the heading is only spoken. */
function EventDays({ events, headingAs }: { events: EventSummary[]; headingAs?: "h2" | "h3" }) {
  const days = new Map<CalendarDay, EventSummary[]>();
  for (const e of events) {
    const day = dayOf(e.startsAt);
    const list = days.get(day);
    if (list) list.push(e);
    else days.set(day, [e]);
  }
  return (
    <div className="@container">
      <div className="space-y-2 md:space-y-6">
        {[...days].map(([day, list]) => (
          <section key={day} className="space-y-2 @4xl:grid @4xl:grid-cols-[12rem_minmax(0,1fr)] @4xl:items-start @4xl:gap-x-6 @4xl:space-y-0">
            <div className="max-md:sr-only @4xl:pt-4">
              <DayHeading day={day} as={headingAs} />
            </div>
            <div className="space-y-2">
              {list.map((e) => (
                <EventListItem key={e.id} event={e} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

/** "My events": the places I hold and the ones I am waiting for, apart, each day by day. */
function MyEvents({ events }: { events: EventSummary[] }) {
  const { going, waitlist } = byMyPlace(events);
  return (
    <div className="space-y-6">
      {(
        [
          [RSVP_LABELS.going, going],
          [t({ message: "Waitlist", context: "my events" }), waitlist],
        ] as const
      ).map(
        ([heading, list]) =>
          list.length > 0 && (
            <section key={heading} className="space-y-2">
              <h2 className="text-body font-semibold">{heading}</h2>
              <EventDays events={list} headingAs="h3" />
            </section>
          ),
      )}
    </div>
  );
}

type Tab = "upcoming" | "going" | "past";
type View = "list" | "calendar";
type CalendarMode = "month" | "week";
const TABS: Record<Tab, MessageDescriptor> = { upcoming: msg`Upcoming`, going: msg`My events`, past: msg`Past` };

/** Where the calendar is: month or week, the period shown, and the day tapped on a phone (cleared by paging). */
function useCalendarState() {
  const [mode, setMode] = useState<CalendarMode>("month");
  const [anchor, setAnchor] = useState<CalendarDay>(() => today());
  const [picked, setPicked] = useState<CalendarDay | null>(null);
  const show = (next: CalendarDay) => (setAnchor(next), setPicked(null));
  return {
    mode,
    anchor,
    picked,
    setPicked,
    setMode: (next: CalendarMode) => (setMode(next), setPicked(null)),
    move: (dir: number) => show(mode === "month" ? addMonths(monthStart(anchor), dir) : addDays(anchor, dir * 7)),
    toToday: () => show(today()),
  };
}
type CalendarState = ReturnType<typeof useCalendarState>;

/**
 * The events directory (design v0.4 "Events" and "Event calendar"): what is next, day by day, as upcoming / mine / past,
 * or a month or week calendar (`?view=calendar`), filtered by topic in a space. Times are in the viewer's time zone.
 * With a title (the events page) the title shares its row with the tabs; a space embeds this without one.
 */
export function EventsView({ spaceId, canCreate, title }: { spaceId?: string; canCreate: boolean; title?: ReactNode }) {
  const { t } = useLingui();
  const zone = viewerTimeZone();
  // From the location, not a route: a space's page embeds this view too.
  const view: View = useRouterState({ select: (s) => (s.location.search as { view?: string }).view }) === "calendar" ? "calendar" : "list";
  const navigate = useNavigate();
  const setView = (next: View) => void navigate({ to: ".", search: (prev: object) => ({ ...prev, view: next === "calendar" ? next : undefined }), replace: true } as never);
  const [tab, setTab] = useState<Tab>("upcoming");
  const [topicId, setTopicId] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);
  const [feedsOpen, setFeedsOpen] = useState(false);
  const calendar = useCalendarState();
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: spaceId! } }), enabled: !!spaceId });
  const list = useQuery({ ...orpc.events.list.queryOptions({ input: { spaceId, filter: tab, topicId, limit: 100 } }), enabled: view === "list" });
  const items = list.data?.items ?? [];
  const emptyUpcoming = view === "list" && tab === "upcoming" && !!list.data && items.length === 0;
  const views = [
    ["list", List, t`List`],
    ["calendar", CalendarDays, t`Calendar`],
  ] as const;
  const seeUpcoming = (
    <Button size="sm" variant="outline" onClick={() => setTab("upcoming")}>
      <Trans>See upcoming events</Trans>
    </Button>
  );
  const empty = {
    upcoming: {
      title: t`No upcoming events right now`,
      description: canCreate ? t`Host a talk or an in-person meetup, and everyone gets an invitation.` : t`You'll be notified when there's a new event.`,
      action: canCreate ? (
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus /> <Trans>Create the first event</Trans>
        </Button>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setTab("past")}>
          <Trans>See past events</Trans>
        </Button>
      ),
    },
    going: { title: t`You haven't registered for any upcoming events`, description: t`Pick something that interests you in "Upcoming" and register.`, action: seeUpcoming },
    past: { title: t`No past events yet`, description: t`Events move here once they are over.`, action: seeUpcoming },
  }[tab];
  return (
    <div className="space-y-4">
      <PageHead
        title={title}
        // The calendar is past and future at once, so the tabs belong to the list.
        tabs={
          view === "list" &&
          (Object.keys(TABS) as Tab[]).map((key) => (
            <Button key={key} size="sm" role="tab" aria-selected={tab === key} variant={tab === key ? "selected" : "ghost"} onClick={() => setTab(key)}>
              {t(TABS[key])}
            </Button>
          ))
        }
        actions={
          <>
            <ViewToggle view={view} views={views} label={t`View`} onChange={setView} />
            <Menu label={t`More`} trigger={<MoreHorizontal className="size-4" />}>
              {view === "calendar" && (
                <>
                  <MenuItem className="sm:hidden" onClick={calendar.toToday}>
                    <Trans>Today</Trans>
                  </MenuItem>
                  <MenuItem className="sm:hidden" onClick={() => calendar.setMode("month")}>
                    <Trans>Month</Trans>
                  </MenuItem>
                  <MenuItem className="sm:hidden" onClick={() => calendar.setMode("week")}>
                    <Trans>Week</Trans>
                  </MenuItem>
                </>
              )}
              <MenuItem className={menuRow} onClick={() => setFeedsOpen(true)}>
                <Rss className="size-4 shrink-0" /> <Trans>Subscribe</Trans>
              </MenuItem>
            </Menu>
            {/* An empty "Upcoming" offers it in the middle of the page: one way to create per screen. */}
            {canCreate && !emptyUpcoming && (
              <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
                <Plus />
                <span className="sm:hidden">
                  <Trans>Create</Trans>
                </span>
                <span className="max-sm:hidden">
                  <Trans>Create event</Trans>
                </span>
              </Button>
            )}
          </>
        }
      />
      {!!topics.data?.items.length && <TopicChips topics={topics.data.items} selected={topicId ? [topicId] : []} onChange={(ids) => setTopicId(ids[0])} />}
      {view === "calendar" ? (
        <div>
          <EventCalendar spaceId={spaceId} topicId={topicId} calendar={calendar} />
          <p className="mt-3 hidden text-meta text-muted-foreground md:block"><Trans>Shown in your time zone ({zone})</Trans></p>
        </div>
      ) : !list.data ? (
        <QueryState query={list} skeleton={<SkeletonList variant="rows" />} />
      ) : items.length === 0 ? (
        <EmptyState compact icon={CalendarDays} {...empty} />
      ) : tab === "going" ? (
        <MyEvents events={items} />
      ) : (
        <EventDays events={items} />
      )}
      {creating && <EventFormDialog open onOpenChange={setCreating} spaceId={spaceId} />}
      {feedsOpen && <CalendarFeedsDialog open onOpenChange={setFeedsOpen} />}
    </div>
  );
}

/** List or calendar: one control in the tabs' shape. Each half is a 44px target without a taller row. */
function ViewToggle({
  view,
  views,
  label,
  onChange,
}: {
  view: View;
  views: readonly (readonly ["list" | "calendar", typeof List, string])[];
  label: string;
  onChange: (view: View) => void;
}) {
  return (
    <div className="mr-1 flex h-8 items-center rounded-md border border-input bg-card" role="group" aria-label={label}>
      {views.map(([v, Icon, name]) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          aria-label={name}
          title={name}
          className="group relative inline-flex h-full w-11 shrink-0 items-center justify-center rounded-md p-0.5 outline-none after:absolute after:-inset-y-2 after:inset-x-0 after:content-[''] focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onChange(v)}
        >
          <span className={cn("flex size-full items-center justify-center rounded-sm", view === v ? selectedClass : "text-muted-foreground group-hover:bg-muted")}>
            <Icon className="size-4" />
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Month or week calendar. From sm up each day lists its events. Phones get a compact grid with a dot per event and the
 * events of one day under it: the day tapped, else today or the next day that has something on it.
 */
function EventCalendar({ spaceId, topicId, calendar }: { spaceId?: string; topicId?: string; calendar: CalendarState }) {
  const { t } = useLingui();
  const { mode, anchor, picked, setPicked, setMode, move, toToday } = calendar;
  const { start, end, days } = calendarRange(anchor, mode);
  const list = useQuery(orpc.events.list.queryOptions({ input: { spaceId, topicId, from: dayStart(start).toISOString(), to: dayStart(end).toISOString(), filter: "all", limit: 500 } }));
  const byDay = eventsByDay(list.data?.items ?? [], start, end);
  const todayDay = today();
  const cells = calendarDays(start, days);
  const title = mode === "month" ? monthTitle(anchor) : formatDayRange(start, cells[6]!, intlTag());
  // The days of the period itself, without the neighbouring months' days that fill the grid.
  const period = cells.filter((d) => mode === "week" || sameMonth(d, anchor));
  const planned = (d: CalendarDay) => !!byDay.get(d)?.length;
  const open = picked ?? period.find((d) => d >= todayDay && planned(d)) ?? (period.includes(todayDay) ? todayDay : (period.find(planned) ?? period[0]!));
  const agenda = byDay.get(open) ?? [];
  const stepButton = "relative size-7 rounded-md border border-border after:absolute after:-inset-2 after:content-[''] focus-visible:z-10 sm:size-8 sm:after:hidden";
  return (
    <div className="space-y-4">
      {list.data && !period.some(planned) && (
        <p className="text-sm text-muted-foreground">{mode === "month" ? <Trans>Nothing planned this month</Trans> : <Trans>Nothing planned this week</Trans>}</p>
      )}
      {!list.data && !!list.error && <ErrorState compact error={list.error} onRetry={() => list.refetch()} />}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex h-11 items-center gap-2 border-b border-border px-3 sm:h-14 sm:px-5">
          <h2 className="flex-1 whitespace-nowrap text-left text-body font-semibold leading-[normal]">{title}</h2>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="icon" variant="ghost" className={stepButton} aria-label={t`Previous`} onClick={() => move(-1)}>
              <ChevronLeft />
            </Button>
            <Button size="icon" variant="ghost" className={stepButton} aria-label={t`Next`} onClick={() => move(1)}>
              <ChevronRight />
            </Button>
            <div className="ml-2 hidden items-center gap-2 sm:flex">
              <Button size="sm" variant="outline" onClick={toToday}>
                <Trans>Today</Trans>
              </Button>
              <div className="flex shrink-0 gap-1">
                {(["month", "week"] as const).map((m) => (
                  <Button key={m} size="sm" variant={mode === m ? "selected" : "ghost"} aria-pressed={mode === m} onClick={() => setMode(m)}>
                    {m === "month" ? t`Month` : t`Week`}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-7 text-xs">
          {cells.slice(0, 7).map((d, i) => (
            <div key={i} className="flex h-8 min-w-0 items-center justify-center border-b bg-card px-0.5 text-center text-xs font-medium text-muted-foreground sm:px-1">
              <span className="sm:hidden">{formatDay(d, { weekday: "narrow" })}</span>
              <span className="hidden truncate sm:inline">{formatDay(d, { weekday: "short" })}</span>
            </div>
          ))}
          {cells.map((d, i) => {
            const inMonth = mode === "week" || sameMonth(d, anchor);
            const isToday = d === todayDay;
            const isPast = d < todayDay;
            const events = byDay.get(d) ?? [];
            const number = cn("inline-flex text-xs", isToday ? "size-[2em] items-center justify-center rounded-full bg-foreground font-semibold text-background" : "font-medium", !inMonth && !isToday && "text-muted-foreground");
            const dayName = formatDay(d, { month: "long", day: "numeric" });
            return (
              <div key={i} className={cn("min-w-0 border-b border-l sm:min-h-[76px] sm:space-y-1 sm:p-1.5 xl:min-h-[120px] xl:p-2 [&:nth-child(7n+8)]:border-l-0 [&:nth-last-child(-n+7)]:border-b-0", isPast && "bg-background")}>
                <button
                  type="button"
                  aria-pressed={open === d}
                  aria-label={plural(events.length, { 0: dayName, one: `${dayName}, # event`, other: `${dayName}, # events` })}
                  className="flex h-11 w-full flex-col items-center justify-center gap-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:hidden"
                  onClick={() => setPicked(d)}
                >
                  <span className={cn(number, "size-[2em] items-center justify-center rounded-full", open === d && !isToday && "bg-control-selected font-semibold text-foreground")}>{dayNumber(d)}</span>
                  <span className="flex h-1 gap-0.5" aria-hidden>
                    {events.slice(0, 3).map((e) => (
                      <span key={e.id} className={cn("size-1 rounded-full", e.viewer.rsvp === "going" ? "bg-primary" : "bg-muted-foreground")} />
                    ))}
                  </span>
                </button>
                <span className={cn(number, "max-sm:hidden")}>{dayNumber(d)}</span>
                {events.map((e) => {
                  // The month shows your plans: only events you are going to take the brand fill.
                  const going = e.viewer.rsvp === "going";
                  return (
                    <Link
                      key={e.id}
                      to="/events/$eventId"
                      params={{ eventId: e.id }}
                      title={`${hm(e.startsAt)} ${e.title}`}
                      aria-label={going ? `${e.title} (${RSVP_LABELS.going})` : e.title}
                      className={cn(
                        "flex min-h-6 min-w-0 items-start gap-1 rounded-sm px-1 py-1 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background max-sm:hidden xl:px-1.5",
                        going ? "bg-accent text-accent-foreground" : "bg-muted text-foreground",
                      )}
                    >
                      {going && <Check className="mt-0.5 size-3 shrink-0 max-lg:hidden" aria-hidden />}
                      <span className="line-clamp-3 min-w-0 wrap-break-word hyphens-auto xl:line-clamp-2">{e.title}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {list.data && (
        <section className="space-y-2 sm:hidden" aria-live="polite">
          <DayHeading day={open} />
          {agenda.map((e) => (
            <EventListItem key={e.id} event={e} dated={false} />
          ))}
          {agenda.length === 0 && <p className="text-meta text-muted-foreground">{t`No events on this day`}</p>}
        </section>
      )}
    </div>
  );
}

/** iCalendar subscriptions: my events, or each event space; resetting the secret link ends old subscriptions. */
export function CalendarFeedsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const feeds = useQuery(orpc.events.calendarFeeds.queryOptions());
  const reset = useMutation(orpc.events.resetCalendarFeeds.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.events.calendarFeeds.queryKey(), data) }));
  const [copied, setCopied] = useState<string | null>(null);
  const url = (path: string) => `${window.location.origin}${path}`;
  const copy = (path: string) => {
    navigator.clipboard?.writeText(url(path));
    setCopied(path);
  };
  const row = (label: string, path: string) => (
    <div key={path} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm">
      <span className="min-w-0 truncate">{label}</span>
      <div className="flex shrink-0 flex-wrap gap-1">
        <a className="rounded-md px-2 py-1 text-accent-foreground hover:bg-muted" href={url(path).replace(/^https?:/, "webcal:")}>
          <Trans>Open in calendar</Trans>
        </a>
        <Button size="sm" variant="outline" onClick={() => copy(path)}>
          {copied === path ? t`Copied` : t`Copy link`}
        </Button>
      </div>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Subscribe to calendar`}
      description={t`Add a link to Google Calendar, Apple Calendar or Outlook and events sync automatically. The links are yours alone; please don't share them.`} className="w-[34rem]">
      {feeds.data && (
        <div className="space-y-2">
          {row(t`My events (registered, invited and hosting)`, feeds.data.personal)}
          {feeds.data.spaces.map((s) => row(`${s.emoji ?? "📅"} ${t`All events in ${s.name}`}`, s.path))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={reset.isPending} onClick={() => reset.mutate({})}>
          <Trans>Reset links</Trans>
        </Button>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Done</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

// --- Create and edit -----------------------------------------------------------------------------

type ReminderDraft = { key: string; subject: string; body: string; anchor: "start" | "end"; offsetMinutes: number; audience: "going" | "not_going" | "invited" };
const UNITS = [1, 60, 1440] as const;
const unitOf = (m: number) => (m % 1440 === 0 && m !== 0 ? 1440 : m % 60 === 0 && m !== 0 ? 60 : 1);

/** One reminder's when / who / what, used by the form (drafts) and the reminder list (saved ones). */
function ReminderFields({ value, onChange }: { value: Omit<ReminderDraft, "key">; onChange: (v: Omit<ReminderDraft, "key">) => void }) {
  const { t } = useLingui();
  const unit = unitOf(Math.abs(value.offsetMinutes));
  const amount = Math.abs(value.offsetMinutes) / unit;
  const after = value.offsetMinutes < 0;
  const set = (patch: Partial<Omit<ReminderDraft, "key">>) => onChange({ ...value, ...patch });
  const offset = (a: number, u: number, isAfter: boolean) => (isAfter ? -1 : 1) * a * u;
  const unitName = (u: number) =>
    u === 1 ? plural(amount, { one: "minute", other: "minutes" }) : u === 60 ? plural(amount, { one: "hour", other: "hours" }) : plural(amount, { one: "day", other: "days" });
  const select = "rounded-lg border border-input bg-transparent px-1.5 py-1";
  // Separate controls in one sentence, so each language can put them in its own order.
  const anchorField = (
    <select className={select} aria-label={t`Start or end`} value={value.anchor} onChange={(e) => set({ anchor: e.target.value as "start" | "end" })}>
      <option value="start">{t({ message: "start", context: "reminder anchor" })}</option>
      <option value="end">{t({ message: "end", context: "reminder anchor" })}</option>
    </select>
  );
  const directionField = (
    <select className={select} aria-label={t`Before or after`} value={after ? "after" : "before"} onChange={(e) => set({ offsetMinutes: offset(amount, unit, e.target.value === "after") })}>
      <option value="before">{t`before`}</option>
      <option value="after">{t`after`}</option>
    </select>
  );
  const amountField = (
    <input
      type="number"
      min={0}
      aria-label={t`Amount`}
      className="w-16 rounded-lg border border-input bg-transparent px-1.5 py-1"
      value={amount}
      onChange={(e) => set({ offsetMinutes: offset(Math.max(0, Number(e.target.value) || 0), unit, after) })}
    />
  );
  const unitField = (
    <select className={select} aria-label={t`Unit`} value={unit} onChange={(e) => set({ offsetMinutes: offset(amount, Number(e.target.value), after) })}>
      {UNITS.map((u) => (
        <option key={u} value={u}>
          {unitName(u)}
        </option>
      ))}
    </select>
  );
  const audienceField = (
    <select className={select} aria-label={t`Recipients`} value={value.audience} onChange={(e) => set({ audience: e.target.value as ReminderDraft["audience"] })}>
      {Object.entries(AUDIENCE_LABELS).map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
    </select>
  );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <Trans>
          {amountField} {unitField} {directionField} {anchorField}, send to {audienceField}
        </Trans>
      </div>
      <input aria-label={t`Subject`} className={inputClass} placeholder={t`Subject`} value={value.subject} onChange={(e) => set({ subject: e.target.value })} />
      <textarea aria-label={t`Message`} className={cn(inputClass, "min-h-20")} placeholder={t`Body`} value={value.body} onChange={(e) => set({ body: e.target.value })} />
    </div>
  );
}

const sameRule = (a: Recurrence | null, b: Recurrence | null) =>
  a === b ||
  (!!a &&
    !!b &&
    a.freq === b.freq &&
    (a.interval ?? 1) === (b.interval ?? 1) &&
    (a.byWeekday ?? []).join() === (b.byWeekday ?? []).join() &&
    (a.count ?? null) === (b.count ?? null) &&
    (a.until ?? null) === (b.until ?? null));

/** Template variables the server fills in for each recipient (see REMINDER_VARIABLES in core). */
const V = { name: "{name}", event: "{event}", start: "{start}", timezone: "{timezone}", link: "{link}" };
const VARIABLES = "{name} {event} {start} {end} {timezone} {location} {link}";

/** A new reminder's starting text, in the active language; the braces stay as they are for the server to fill in. */
function newReminder() {
  const { name, event, start, timezone, link } = V;
  return {
    subject: t({ message: `${event} is starting soon`, comment: "Default reminder subject; {event} is a template variable, keep it as is" }),
    body: t({ message: `${name}, "${event}" starts at ${start} (${timezone}).\n${link}`, comment: "Default reminder body; the braces are template variables, keep them as they are" }),
    anchor: "start" as const,
    offsetMinutes: 60,
    audience: "going" as const,
  };
}

/** Saved reminders of an event (hosts): edit, delete, add. Agent-sent ones are labelled "Sent by X". */
function SavedReminders({ eventId, reminders }: { eventId: string; reminders: EventReminder[] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<ReminderDraft, "key">>(newReminder);
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: () => (setEditing(null), setError(null), queryClient.invalidateQueries({ queryKey: orpc.events.get.key({ input: { eventId } }) })), onError: (e: Error) => setError(e.message) };
  const create = useMutation(orpc.events.createReminder.mutationOptions(opts));
  const update = useMutation(orpc.events.updateReminder.mutationOptions(opts));
  const remove = useMutation(orpc.events.deleteReminder.mutationOptions(opts));
  return (
    <div className="space-y-2">
      {reminders.map((r) =>
        editing === r.id ? (
          <div key={r.id} className="space-y-2 rounded-xl border p-3">
            <ReminderFields value={draft} onChange={setDraft} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button size="sm" disabled={update.isPending} onClick={() => update.mutate({ reminderId: r.id, ...draft })}>
                <Trans>Save</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <div key={r.id} className="flex items-start justify-between gap-2 rounded-xl border p-3 text-sm">
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">
                {t`${offsetLabel(r)} · To: ${AUDIENCE_LABELS[r.audience]}`}
                {r.isDefault && (
                  <span className="ml-1.5 text-meta text-muted-foreground">
                    <Trans>Default</Trans>
                  </span>
                )}
              </p>
              <p className="truncate text-muted-foreground">{r.subject}</p>
              <p className="flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground">
                {r.sender && <>{t`Sent by ${r.sender.displayName}`} {r.sender.kind === "agent" && <AgentBadge />}</>}
                {r.updatedBy && r.updatedBy.id !== r.sender?.id && <> · {t`Edited by ${r.updatedBy.displayName}`}</>}
                {r.sentCount > 0 && <> · {plural(r.sentCount, { one: "Sent to # person", other: "Sent to # people" })}</>}
              </p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="sm" variant="ghost" onClick={() => (setEditing(r.id), setDraft({ subject: r.subject, body: r.body, anchor: r.anchor, offsetMinutes: r.offsetMinutes, audience: r.audience }))}>
                <Trans>Edit</Trans>
              </Button>
              <Button size="icon" variant="ghost" aria-label={t`Delete reminder`} onClick={() => remove.mutate({ reminderId: r.id })}>
                <Trash2 />
              </Button>
            </div>
          </div>
        ),
      )}
      {editing === "new" ? (
        <div className="space-y-2 rounded-xl border p-3">
          <ReminderFields value={draft} onChange={setDraft} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button size="sm" disabled={create.isPending} onClick={() => create.mutate({ eventId, ...draft })}>
              <Trans>Add</Trans>
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={() => (setEditing("new"), setDraft(newReminder()))}>
          <Plus /> <Trans>Add a reminder or follow-up note</Trans>
        </Button>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/**
 * Create or edit an event: what, when (in a chosen time zone), where (in person or an external link; no live
 * streaming), repeat (daily / weekly / monthly / yearly, ending on a date or after N times), capacity, who may
 * RSVP, public RSVP, and reminders. Editing a repeating event asks whether it applies to this one or the following.
 */
export function EventFormDialog({ open, onOpenChange, spaceId, event }: { open: boolean; onOpenChange: (open: boolean) => void; spaceId?: string; event?: EventDetail }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sidebar = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: !spaceId && !event });
  const groups = useQuery({ ...orpc.accessGroups.list.queryOptions(), retry: false });
  const eventSpaces = (sidebar.data?.spaces ?? []).filter((s) => s.type === "events");
  const [space, setSpace] = useState(spaceId ?? event?.spaceId ?? "");
  const chosenSpace = space || eventSpaces[0]?.id || "";
  const [timezone, setTimezone] = useState(() => event?.timezone ?? viewerTimeZone());
  // Tomorrow evening, a common time for community events.
  const defaultStart = useMemo(() => zonedInstant(addDays(today(), 1), 19, 0), []);
  const [title, setTitle] = useState(event?.title ?? "");
  const [body, setBody] = useState<Doc>(event?.post.body ?? EMPTY_DOC);
  const [uploading, setUploading] = useState(false);
  const [coverUrl, setCoverUrl] = useState(event?.coverUrl ?? "");
  const [starts, setStarts] = useState(toWallInput(event?.startsAt ?? defaultStart, timezone));
  const [ends, setEnds] = useState(toWallInput(event?.endsAt ?? new Date(defaultStart.getTime() + 3_600_000), timezone));
  const [locationType, setLocationType] = useState<"in_person" | "online" | "tbd">(event?.location.type ?? "online");
  const [address, setAddress] = useState(event?.location.address ?? "");
  const [url, setUrl] = useState(event?.location.url ?? "");
  const [capacity, setCapacity] = useState(event?.capacity ? String(event.capacity) : "");
  const [recordingUrl, setRecordingUrl] = useState(event?.recordingUrl ?? "");
  const [restrictGroups, setRestrictGroups] = useState<string[]>(event?.rsvpRestriction?.accessGroups.map((g) => g.id) ?? []);
  const [minLevel, setMinLevel] = useState(event?.rsvpRestriction?.minLevel ?? 1);
  const [publicRsvp, setPublicRsvp] = useState(event?.publicRsvp ?? false);
  const [repeat, setRepeat] = useState<Recurrence["freq"] | "none">(((event?.series?.rule as Recurrence | undefined)?.freq ?? "none") as Recurrence["freq"] | "none");
  const rule0 = event?.series?.rule as Recurrence | undefined;
  const [interval, setInterval] = useState(rule0?.interval ?? 1);
  const [weekdays, setWeekdays] = useState<number[]>(rule0?.byWeekday ?? []);
  const [endKind, setEndKind] = useState<"count" | "until">(rule0?.until ? "until" : "count");
  const [count, setCount] = useState(rule0?.count ?? 4);
  const [until, setUntil] = useState(rule0?.until ?? "");
  const [scope, setScope] = useState<"this" | "following">("this");
  const [defaultReminder, setDefaultReminder] = useState(true);
  const [reminders, setReminders] = useState<ReminderDraft[]>([]);
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const done = (saved: EventDetail) => {
    queryClient.invalidateQueries();
    onOpenChange(false);
    if (!event) navigate({ to: "/events/$eventId", params: { eventId: saved.id } });
  };
  const create = useMutation(orpc.events.create.mutationOptions({ onSuccess: done, onError: (e) => setError(e.message) }));
  const update = useMutation(orpc.events.update.mutationOptions({ onSuccess: done, onError: (e) => setError(e.message) }));

  const recurrence: Recurrence | null =
    repeat === "none" ? null : { freq: repeat, interval, ...(repeat === "weekly" && weekdays.length ? { byWeekday: weekdays } : {}), ...(endKind === "count" ? { count } : { until }) };
  const fields = () => ({
    startsAt: fromWallInput(starts, timezone).toISOString(),
    endsAt: fromWallInput(ends, timezone).toISOString(),
    timezone,
    location: { type: locationType, address: locationType === "in_person" ? address || null : null, url: locationType === "online" ? url || null : null },
    capacity: capacity ? Number(capacity) : null,
    rsvpRestriction: restrictGroups.length || minLevel > 1 ? { accessGroupIds: restrictGroups, minLevel: minLevel > 1 ? minLevel : null } : null,
    publicRsvp,
    title: title.trim(),
    body,
    coverUrl: coverUrl.trim() || null,
  });
  const submit = () => {
    setError(null);
    if (event) {
      // A new rule replaces this and the following occurrences; a single event becomes a series the same way.
      const changed = !sameRule(recurrence, rule0 ?? null) && (scope === "following" || !event.series);
      const recording = recordingUrl.trim() || null;
      update.mutate({
        eventId: event.id,
        ...fields(),
        ...(changed ? { scope: "following" as const, recurrence } : { scope }),
        ...(recording !== (event.recordingUrl ?? null) ? { recordingUrl: recording } : {}),
      });
    } else {
      create.mutate({ spaceId: chosenSpace, ...fields(), recurrence, defaultReminder, reminders: reminders.map(({ key: _, ...r }) => r), draft: draft || undefined });
    }
  };
  const pending = create.isPending || update.isPending || uploading;
  // The API's validation problems, shown under their fields.
  const failed = create.error ?? update.error;
  const zones = [...new Set([viewerTimeZone(), deviceTimeZone() ?? timezone, timezone, ...COMMON_TIME_ZONES])];
  const label = "min-w-0 space-y-1 text-sm";
  const hint = "text-muted-foreground";
  // The weekday of the date typed, which is the day in the event's own zone.
  const startDay = starts ? WEEKDAYS[mondayIndex(starts.slice(0, 10))] : undefined;
  const intervalUnit =
    repeat === "daily"
      ? plural(interval, { one: "day", other: "days" })
      : repeat === "weekly"
        ? plural(interval, { one: "week", other: "weeks" })
        : repeat === "monthly"
          ? plural(interval, { one: "month", other: "months" })
          : plural(interval, { one: "year", other: "years" });
  const intervalField = (
    <input aria-label={t`Repeat every`} type="number" min={1} max={52} className="w-16 rounded-lg border border-input bg-transparent px-1.5 py-1" value={interval} onChange={(e) => setInterval(Math.max(1, Number(e.target.value) || 1))} />
  );
  const countField = (
    <input aria-label={t`Number of times`} type="number" min={1} max={100} className="w-16 rounded-lg border border-input bg-transparent px-1.5 py-1" value={count} onChange={(e) => setCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} />
  );
  const untilField = (
    <input aria-label={t`End date`} type="date" className="rounded-lg border border-input bg-transparent px-1.5 py-1" value={until} onChange={(e) => (setUntil(e.target.value), setEndKind("until"))} />
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={event ? t`Edit event` : t`Create event`} className="w-[40rem]">
      {!spaceId && !event && (
        <label className={label}>
          <span className={hint}>
            <Trans>Events space</Trans>
          </span>
          <select className={inputClass} value={chosenSpace} onChange={(e) => setSpace(e.target.value)}>
            {eventSpaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.emoji} {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <input aria-label={t`Event name`} className={cn(inputClass, "text-h2 font-semibold")} placeholder={t`Event name`} value={title} onChange={(e) => setTitle(e.target.value)} />
      <FieldError error={failed} name="title" />
      <RichTextEditor
        value={event?.post.body}
        onChange={setBody}
        onUploadingChange={setUploading}
        placeholder={t`Tell people about this event`}
        label={t`Event description`}
        uploads={chosenSpace ? { image: { purpose: "post_image", spaceId: chosenSpace }, file: { purpose: "post_attachment", spaceId: chosenSpace } } : undefined}
        contentClassName="min-h-24"
      />
      {chosenSpace && (
        <div className={label}>
          <span className={hint}>
            <Trans>Cover (optional)</Trans>
          </span>
          <ImageUploadField value={coverUrl} onChange={setCoverUrl} target={{ purpose: "cover", spaceId: chosenSpace }} shape="wide" hint={t`2:1 recommended, up to 10 MB`} />
        </div>
      )}

      <section className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          <span className={hint}>
            <Trans>Starts</Trans>
          </span>
          <input type="datetime-local" className={inputClass} value={starts} onChange={(e) => setStarts(e.target.value)} />
          <FieldError error={failed} name="startsAt" />
        </label>
        <label className={label}>
          <span className={hint}>
            <Trans>Ends</Trans>
          </span>
          <input type="datetime-local" className={inputClass} value={ends} onChange={(e) => setEnds(e.target.value)} />
          <FieldError error={failed} name="endsAt" />
        </label>
        <label className={cn(label, "sm:col-span-2")}>
          <span className={hint}>
            <Trans>Time zone (members see times in their own time zone)</Trans>
          </span>
          <select className={inputClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="space-y-2">
        <div className="flex flex-wrap gap-3 text-sm">
          {(
            [
              ["online", t`Online (external link)`],
              ["in_person", t`In person`],
              ["tbd", t`To be decided`],
            ] as const
          ).map(([v, l]) => (
            <label key={v} className="flex items-center gap-1.5">
              <input type="radio" name="location" checked={locationType === v} onChange={() => setLocationType(v)} /> {l}
            </label>
          ))}
        </div>
        {locationType === "online" && <input aria-label={t`Meeting link`} className={inputClass} placeholder={t`Meeting link, e.g. Zoom or Google Meet (visible after registering)`} value={url} onChange={(e) => setUrl(e.target.value)} />}
        <FieldError error={failed} name={["location.url", "location.address"]} />
        {locationType === "in_person" && <input aria-label={t`Address`} className={inputClass} placeholder={t`Address`} value={address} onChange={(e) => setAddress(e.target.value)} />}
      </section>

      {(!event || event.series || scope === "following") && (
        <section className="space-y-2 text-sm">
          <label className={label}>
            <span className={hint}>
              <Trans>Repeat</Trans>
            </span>
            <select className={inputClass} value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)} disabled={!!event && scope === "this" && !!event.series}>
              <option value="none">{t`Does not repeat`}</option>
              <option value="daily">{t`Daily`}</option>
              <option value="weekly">{t`Weekly`}</option>
              <option value="monthly">{t`Monthly`}</option>
              <option value="yearly">{t`Yearly`}</option>
            </select>
          </label>
          {repeat !== "none" && (
            <div className="space-y-2 rounded-xl border p-3">
              <label className="flex flex-wrap items-center gap-2">
                <Trans>
                  Every {intervalField} {intervalUnit}
                </Trans>
              </label>
              {repeat === "weekly" && (
                <div className="flex flex-wrap gap-1">
                  {WEEKDAYS.map((w, i) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={weekdays.includes(i)}
                      className={cn(chipClass(weekdays.includes(i)), "px-2.5 py-1 text-meta")}
                      onClick={() => setWeekdays(weekdays.includes(i) ? weekdays.filter((d) => d !== i) : [...weekdays, i].sort())}
                    >
                      {w}
                    </button>
                  ))}
                  {weekdays.length === 0 && <span className="self-center text-meta text-muted-foreground">{t`If none are selected, the start day (${startDay}) is used`}</span>}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={endKind === "count"} onChange={() => setEndKind("count")} />
                  <Trans>After {countField} occurrences</Trans>
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={endKind === "until"} onChange={() => setEndKind("until")} />
                  <Trans>Until {untilField}</Trans>
                </label>
              </div>
              {recurrence && <p className="text-meta text-muted-foreground">{t`${ruleLabel(recurrence)}. Each occurrence is its own event, with its own registrations and comments.`}</p>}
            </div>
          )}
        </section>
      )}

      {event && (
        <label className={label}>
          <span className={hint}>
            <Trans>Replay link (after the event ends, "Join" on the event card becomes "Watch replay")</Trans>
          </span>
          <input className={inputClass} placeholder="https://…" value={recordingUrl} onChange={(e) => setRecordingUrl(e.target.value)} />
          <FieldError error={failed} name="recordingUrl" />
        </label>
      )}

      <section className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          <span className={hint}>
            <Trans>Spots (leave empty for no limit)</Trans>
          </span>
          <input type="number" min={1} className={inputClass} value={capacity} onChange={(e) => setCapacity(e.target.value)} placeholder={t`No limit`} />
          <FieldError error={failed} name="capacity" />
        </label>
        <label className={label}>
          <span className={hint}>
            <Trans>Level required to register (hosts and invitees are exempt)</Trans>
          </span>
          <select className={inputClass} value={minLevel} onChange={(e) => setMinLevel(Number(e.target.value))}>
            <option value={1}>{t`All members`}</option>
            {[2, 3, 4, 5, 6, 7, 8, 9].map((l) => (
              <option key={l} value={l}>
                {t`Level ${l} and above`}
              </option>
            ))}
          </select>
        </label>
        {!!groups.data?.items.length && (
          <div className="space-y-1 text-sm sm:col-span-2">
            <span className={hint}>
              <Trans>Only members of these access groups can register (none selected means anyone; meeting either this or the level is enough)</Trans>
            </span>
            <div className="flex flex-wrap gap-1">
              {groups.data.items.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={restrictGroups.includes(g.id)}
                  className={cn(chipClass(restrictGroups.includes(g.id)), "px-2.5 py-1 text-meta")}
                  onClick={() => setRestrictGroups(restrictGroups.includes(g.id) ? restrictGroups.filter((x) => x !== g.id) : [...restrictGroups, g.id])}
                >
                  {g.name}
                </button>
              ))}
            </div>
          </div>
        )}
        <label className="flex items-start gap-2 text-sm sm:col-span-2">
          <input type="checkbox" className="mt-1" checked={publicRsvp} onChange={(e) => setPublicRsvp(e.target.checked)} disabled={event ? !event.publicRsvpAvailable : false} />
          <span>
            <Trans>Let non-members register (public registration)</Trans>
            <span className="block text-meta text-muted-foreground">
              <Trans>Free events only. Visitors register on the public page with their name and email. Not available in secret spaces.</Trans>
            </span>
          </span>
        </label>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">
          <Trans>Reminders</Trans>
        </h3>
        <p className="text-meta text-muted-foreground">
          <Trans>Variables: {VARIABLES}. Times are filled in using each member's own time zone.</Trans>
        </p>
        {event ? (
          event.reminders && <SavedReminders eventId={event.id} reminders={event.reminders} />
        ) : (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={defaultReminder} onChange={(e) => setDefaultReminder(e.target.checked)} /> <Trans>Remind people who registered 24 hours before it starts</Trans>
            </label>
            {reminders.map((r) => (
              <div key={r.key} className="space-y-2 rounded-xl border p-3">
                <ReminderFields value={r} onChange={(v) => setReminders(reminders.map((x) => (x.key === r.key ? { ...v, key: r.key } : x)))} />
                <div className="flex justify-end">
                  <Button size="sm" variant="ghost" onClick={() => setReminders(reminders.filter((x) => x.key !== r.key))}>
                    <Trash2 /> <Trans>Delete</Trans>
                  </Button>
                </div>
              </div>
            ))}
            <Button size="wrap" variant="outline" onClick={() => setReminders([...reminders, { ...newReminder(), key: crypto.randomUUID() }])}>
              <Plus /> <Trans>Add a custom reminder</Trans>
            </Button>
          </>
        )}
      </section>

      {event?.series && (
        <section className="space-y-1 text-sm">
          <span className={hint}>
            <Trans>This is a recurring event. Apply changes to</Trans>
          </span>
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={scope === "this"} onChange={() => setScope("this")} /> <Trans>This event only</Trans>
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={scope === "following"} onChange={() => setScope("following")} /> <Trans>This and following events</Trans>
            </label>
          </div>
        </section>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!event && (
          <label className="mr-auto flex items-center gap-1.5 text-sm text-muted-foreground">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> <Trans>Save as a draft first (invitations go out when it's published)</Trans>
          </label>
        )}
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button disabled={!title.trim() || !starts || !ends || (!event && !chosenSpace) || pending} onClick={submit}>
          <CalendarPlus /> {event ? t`Save` : draft ? t`Save draft` : t`Publish event`}
        </Button>
      </div>
    </Dialog>
  );
}
