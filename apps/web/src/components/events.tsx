import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, LayoutGrid, List, Plus, Rss, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { AgentBadge } from "@/components/actor";
import { TopicChips } from "@/components/topic-picker";
import { ImageUploadField } from "@/components/uploads";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field-error";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import {
  AUDIENCE_LABELS,
  browserTimeZone,
  calendarRange,
  COMMON_TIME_ZONES,
  dateBlock,
  dayKey,
  eventWhen,
  fromWallInput,
  hm,
  locationLabel,
  offsetLabel,
  ruleLabel,
  RSVP_LABELS,
  toWallInput,
  WEEKDAYS,
  weekdayOf,
  type EventDetail,
  type EventReminder,
  type EventSummary,
  type Recurrence,
} from "@/lib/events";
import { RichTextEditor } from "@/components/editor";
import { EMPTY_DOC, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";
import { inputClass } from "@/components/ui/input";

export { inputClass } from "@/components/ui/input";

/** Month, day and weekday on a card (design v0.4: the month in the event colour). */
export function EventDateBlock({ event, className }: { event: Pick<EventSummary, "startsAt" | "series">; className?: string }) {
  const b = dateBlock(event);
  return (
    <div className={cn("flex w-14 shrink-0 flex-col items-center rounded-xl border bg-background py-1.5", className)}>
      <span className="text-xs font-semibold text-event">{b.month}</span>
      <span className="font-heading text-title-sm">{b.day}</span>
      <span className="text-xs text-muted-foreground">{b.week}</span>
    </div>
  );
}

function goingText(e: EventSummary) {
  const seats = e.capacity !== null ? (e.full ? " · 已满" : `，剩 ${e.capacity - e.goingCount} 个名额`) : "";
  return `${e.goingCount} 人报名${seats}${e.waitlistCount ? ` · ${e.waitlistCount} 人候补` : ""}`;
}

/** An event in the list view: date block, title, time and place, how many are going, and my RSVP. */
export function EventListItem({ event: e }: { event: EventSummary }) {
  return (
    <Link
      to="/events/$eventId"
      params={{ eventId: e.id }}
      className={cn("flex items-center gap-4 rounded-2xl border p-4 hover:bg-muted", e.viewer.rsvp === "going" && "border-accent-foreground/30 bg-accent/50")}
    >
      <EventDateBlock event={e} />
      {e.coverUrl && <img src={e.coverUrl} alt="" loading="lazy" className="aspect-video w-16 shrink-0 rounded-lg border object-cover sm:w-28" />}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate font-heading text-h2">{e.title}</p>
        <p className="truncate text-meta text-muted-foreground">
          {hm(e.startsAt)} · {locationLabel(e)}
          {e.hosts[0] && ` · 主持 ${e.hosts.map((h) => h.displayName).join("、")}`}
          {e.series && " · 重复活动"}
        </p>
        <p className="text-meta text-muted-foreground">{goingText(e)}</p>
      </div>
      {e.viewer.rsvp && e.viewer.rsvp !== "not_going" && (
        <span className={cn("shrink-0 rounded-md px-2 py-1 text-xs font-medium", e.viewer.rsvp === "going" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>{RSVP_LABELS[e.viewer.rsvp]}</span>
      )}
      {e.status !== "published" && <span className="shrink-0 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{e.status === "draft" ? "草稿" : e.status === "scheduled" ? "定时发布" : "待审核"}</span>}
    </Link>
  );
}

/** An event in the thumbnail view: cover (16:9), date and title. */
function EventThumb({ event: e }: { event: EventSummary }) {
  return (
    <Link to="/events/$eventId" params={{ eventId: e.id }} className="overflow-hidden rounded-2xl border hover:bg-muted">
      <div className="flex aspect-video items-center justify-center bg-muted text-muted-foreground">
        {e.coverUrl ? <img src={e.coverUrl} alt="" className="size-full object-cover" /> : <CalendarDays className="size-8" />}
      </div>
      <div className="space-y-1 p-3">
        <p className="text-xs font-medium text-event">{eventWhen(e, { zone: false })}</p>
        <p className="line-clamp-2 font-heading">{e.title}</p>
        <p className="text-xs text-muted-foreground">{goingText(e)}</p>
      </div>
    </Link>
  );
}

type Tab = "upcoming" | "going" | "past";
type View = "list" | "thumbnail" | "calendar";
const TABS: Record<Tab, string> = { upcoming: "即将开始", going: "我报名的", past: "往期" };

/**
 * The events directory (design v0.4 "活动" and "活动日历"): upcoming / mine / past, as a list, thumbnails or a
 * month or week calendar, filtered by topic in a space. Times are in the viewer's time zone.
 */
export function EventsView({ spaceId, canCreate }: { spaceId?: string; canCreate: boolean }) {
  const [tab, setTab] = useState<Tab>("upcoming");
  const [view, setView] = useState<View>("list");
  const [topicId, setTopicId] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);
  const [feedsOpen, setFeedsOpen] = useState(false);
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: spaceId! } }), enabled: !!spaceId });
  const list = useQuery({ ...orpc.events.list.queryOptions({ input: { spaceId, filter: tab, topicId, limit: 100 } }), enabled: view !== "calendar" });
  const items = list.data?.items ?? [];
  const tabClass = (on: boolean) => cn("inline-flex min-h-9 items-center whitespace-nowrap rounded-md px-2.5 py-1 text-sm sm:min-h-0", on ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {view === "calendar" ? (
          <span className="text-sm text-muted-foreground">按你的时区（{browserTimeZone()}）显示</span>
        ) : (
          <div className="flex gap-1" role="tablist">
            {(Object.keys(TABS) as Tab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={tabClass(tab === t)} onClick={() => setTab(t)}>
                {TABS[t]}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              ["list", List, "列表"],
              ["thumbnail", LayoutGrid, "卡片"],
              ["calendar", CalendarDays, "日历"],
            ] as const
          ).map(([v, Icon, label]) => (
            <button key={v} type="button" aria-pressed={view === v} className={cn(tabClass(view === v), "gap-1")} onClick={() => setView(v)}>
              <Icon className="size-4" /> {label}
            </button>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setFeedsOpen(true)}>
            <Rss /> 订阅
          </Button>
          {canCreate && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> 创建活动
            </Button>
          )}
        </div>
      </div>
      {!!topics.data?.items.length && <TopicChips topics={topics.data.items} selected={topicId ? [topicId] : []} onChange={(ids) => setTopicId(ids[0])} />}
      {view === "calendar" ? (
        <EventCalendar spaceId={spaceId} topicId={topicId} />
      ) : list.isPending ? (
        <SkeletonList variant={view === "list" ? "rows" : "tiles"} />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={CalendarDays}
          title={tab === "going" ? "你还没有报名即将开始的活动" : tab === "past" ? "还没有往期活动" : "暂时没有即将开始的活动"}
          description={tab === "going" ? "在「即将开始」里挑一个感兴趣的报名吧。" : canCreate ? "办一场分享或线下聚会，大家会收到邀请。" : "有新活动时会通知你。"}
          action={
            tab === "going" ? (
              <Button size="sm" variant="outline" onClick={() => setTab("upcoming")}>
                看看即将开始的活动
              </Button>
            ) : (
              canCreate &&
              tab === "upcoming" && (
                <Button size="sm" onClick={() => setCreating(true)}>
                  <Plus /> 创建第一个活动
                </Button>
              )
            )
          }
        />
      ) : view === "list" ? (
        <div className="space-y-3">
          {items.map((e) => (
            <EventListItem key={e.id} event={e} />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {items.map((e) => (
            <EventThumb key={e.id} event={e} />
          ))}
        </div>
      )}
      {creating && <EventFormDialog open onOpenChange={setCreating} spaceId={spaceId} />}
      {feedsOpen && <CalendarFeedsDialog open onOpenChange={setFeedsOpen} />}
    </div>
  );
}

const CHIP_COLORS = ["bg-accent text-accent-foreground", "bg-success-surface text-success", "bg-event-surface text-event-foreground", "bg-muted text-foreground"];

/** Month or week calendar: single-day events as chips, multi-day ones as bars across their days. */
function EventCalendar({ spaceId, topicId }: { spaceId?: string; topicId?: string }) {
  const [mode, setMode] = useState<"month" | "week">("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const { start, end, days } = calendarRange(anchor, mode);
  const list = useQuery(orpc.events.list.queryOptions({ input: { spaceId, topicId, from: start.toISOString(), to: end.toISOString(), filter: "all", limit: 500 } }));
  const colorOf = useMemo(() => {
    const ids = [...new Set((list.data?.items ?? []).map((e) => e.spaceId))];
    return (spaceId: string) => CHIP_COLORS[ids.indexOf(spaceId) % CHIP_COLORS.length]!;
  }, [list.data]);
  const byDay = new Map<string, EventSummary[]>();
  for (const e of list.data?.items ?? []) {
    const d = new Date(e.startsAt.getFullYear(), e.startsAt.getMonth(), e.startsAt.getDate());
    while (d < e.endsAt && d < end) {
      if (d >= start) byDay.set(dayKey(d), [...(byDay.get(dayKey(d)) ?? []), e]);
      d.setDate(d.getDate() + 1);
    }
    if (e.endsAt.getTime() === e.startsAt.getTime()) byDay.set(dayKey(e.startsAt), [...(byDay.get(dayKey(e.startsAt)) ?? []), e]);
  }
  const move = (dir: number) => {
    const next = new Date(anchor);
    if (mode === "month") next.setMonth(anchor.getMonth() + dir, 1);
    else next.setDate(anchor.getDate() + dir * 7);
    setAnchor(next);
  };
  const today = new Date();
  const cells = Array.from({ length: days }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const title = mode === "month" ? `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月` : `${start.getMonth() + 1}月${start.getDate()}日 – ${cells[6]!.getMonth() + 1}月${cells[6]!.getDate()}日`;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="icon" variant="ghost" aria-label="上一页" onClick={() => move(-1)}>
          <ChevronLeft />
        </Button>
        <h2 className="min-w-36 text-center font-heading text-h2">{title}</h2>
        <Button size="icon" variant="ghost" aria-label="下一页" onClick={() => move(1)}>
          <ChevronRight />
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())}>
          今天
        </Button>
        <div className="ml-auto flex gap-1 text-sm">
          {(["month", "week"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} className={cn("rounded-md px-2.5 py-1", mode === m ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")} onClick={() => setMode(m)}>
              {m === "month" ? "月" : "周"}
            </button>
          ))}
        </div>
      </div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[42rem] grid-cols-7 overflow-hidden rounded-2xl border">
          {WEEKDAYS.map((w) => (
            <div key={w} className="border-b bg-sidebar px-2 py-1.5 text-xs font-medium text-muted-foreground">
              {w}
            </div>
          ))}
          {cells.map((d, i) => {
            const inMonth = mode === "week" || d.getMonth() === anchor.getMonth();
            const isToday = dayKey(d) === dayKey(today);
            return (
              <div key={i} className={cn("space-y-1 border-b border-l p-1.5 [&:nth-child(7n+8)]:border-l-0", mode === "month" ? "min-h-24" : "min-h-56", !inMonth && "bg-muted/40")}>
                <span className={cn("flex size-[26px] items-center justify-center rounded-full text-meta font-medium", isToday && "bg-primary font-semibold text-primary-foreground", !inMonth && "text-muted-foreground")}>
                  {d.getDate()}
                </span>
                {(byDay.get(dayKey(d)) ?? []).map((e) => {
                  const multi = dayKey(e.startsAt) !== dayKey(new Date(e.endsAt.getTime() - 1));
                  return (
                    <Link
                      key={e.id}
                      to="/events/$eventId"
                      params={{ eventId: e.id }}
                      title={`${eventWhen(e, { zone: false })} ${e.title}`}
                      className={cn("block truncate px-1.5 py-0.5 text-xs font-medium", multi ? "-mx-1.5 rounded-sm bg-event text-background" : `rounded-md ${colorOf(e.spaceId)}`)}
                    >
                      {multi ? e.title : `${hm(e.startsAt)} ${e.title}`}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** iCalendar subscriptions: my events, or each event space; resetting the secret link ends old subscriptions. */
export function CalendarFeedsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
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
    <div key={path} className="flex items-center justify-between gap-2 rounded-xl border p-3 text-sm">
      <span className="min-w-0 truncate">{label}</span>
      <div className="flex shrink-0 gap-1">
        <a className="rounded-md px-2 py-1 text-accent-foreground hover:bg-muted" href={url(path).replace(/^https?:/, "webcal:")}>
          用日历打开
        </a>
        <Button size="sm" variant="outline" onClick={() => copy(path)}>
          {copied === path ? "已复制" : "复制链接"}
        </Button>
      </div>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="订阅日历" description="把链接添加到 Google 日历、Apple 日历或 Outlook，活动会自动同步。链接只属于你，请不要分享。" className="w-[34rem]">
      {feeds.data && (
        <div className="space-y-2">
          {row("我的活动（报名、受邀和主持的）", feeds.data.personal)}
          {feeds.data.spaces.map((s) => row(`${s.emoji ?? "📅"} ${s.name}的全部活动`, s.path))}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={reset.isPending} onClick={() => reset.mutate({})}>
          重置链接
        </Button>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          完成
        </Button>
      </div>
    </Dialog>
  );
}

// --- Create and edit -----------------------------------------------------------------------------

type ReminderDraft = { key: string; subject: string; body: string; anchor: "start" | "end"; offsetMinutes: number; audience: "going" | "not_going" | "invited" };
const UNITS = { 1: "分钟", 60: "小时", 1440: "天" } as const;
const unitOf = (m: number) => (m % 1440 === 0 && m !== 0 ? 1440 : m % 60 === 0 && m !== 0 ? 60 : 1);

/** One reminder's when / who / what, used by the form (drafts) and the reminder list (saved ones). */
function ReminderFields({ value, onChange }: { value: Omit<ReminderDraft, "key">; onChange: (v: Omit<ReminderDraft, "key">) => void }) {
  const unit = unitOf(Math.abs(value.offsetMinutes));
  const amount = Math.abs(value.offsetMinutes) / unit;
  const after = value.offsetMinutes < 0;
  const set = (patch: Partial<Omit<ReminderDraft, "key">>) => onChange({ ...value, ...patch });
  const offset = (a: number, u: number, isAfter: boolean) => (isAfter ? -1 : 1) * a * u;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-sm">
        <select className="rounded-md border border-input bg-transparent px-1.5 py-1" value={value.anchor} onChange={(e) => set({ anchor: e.target.value as "start" | "end" })}>
          <option value="start">开始</option>
          <option value="end">结束</option>
        </select>
        <select className="rounded-md border border-input bg-transparent px-1.5 py-1" value={after ? "after" : "before"} onChange={(e) => set({ offsetMinutes: offset(amount, unit, e.target.value === "after") })}>
          <option value="before">前</option>
          <option value="after">后</option>
        </select>
        <input
          type="number"
          min={0}
          className="w-16 rounded-md border border-input bg-transparent px-1.5 py-1"
          value={amount}
          onChange={(e) => set({ offsetMinutes: offset(Math.max(0, Number(e.target.value) || 0), unit, after) })}
        />
        <select className="rounded-md border border-input bg-transparent px-1.5 py-1" value={unit} onChange={(e) => set({ offsetMinutes: offset(amount, Number(e.target.value), after) })}>
          {Object.entries(UNITS).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground">发给</span>
        <select className="rounded-md border border-input bg-transparent px-1.5 py-1" value={value.audience} onChange={(e) => set({ audience: e.target.value as ReminderDraft["audience"] })}>
          {Object.entries(AUDIENCE_LABELS).map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <input className={inputClass} placeholder="主题" value={value.subject} onChange={(e) => set({ subject: e.target.value })} />
      <textarea className={cn(inputClass, "min-h-20")} placeholder="正文" value={value.body} onChange={(e) => set({ body: e.target.value })} />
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

const NEW_REMINDER = { subject: "{活动} 快开始了", body: "{名字}，「{活动}」将在 {开始时间} 开始（{时区}）。\n{链接}", anchor: "start" as const, offsetMinutes: 60, audience: "going" as const };
const VARIABLES_HINT = "可用变量：{名字} {活动} {开始时间} {结束时间} {时区} {地点} {链接}；时间按每位成员自己的时区填写。";

/** Saved reminders of an event (hosts): edit, delete, add. Agent-sent ones are labelled "由 X 发送". */
function SavedReminders({ eventId, reminders }: { eventId: string; reminders: EventReminder[] }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<ReminderDraft, "key">>(NEW_REMINDER);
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
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                取消
              </Button>
              <Button size="sm" disabled={update.isPending} onClick={() => update.mutate({ reminderId: r.id, ...draft })}>
                保存
              </Button>
            </div>
          </div>
        ) : (
          <div key={r.id} className="flex items-start justify-between gap-2 rounded-xl border p-3 text-sm">
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">
                {offsetLabel(r)} · 发给{AUDIENCE_LABELS[r.audience]}
                {r.isDefault && <span className="ml-1.5 text-xs text-muted-foreground">默认</span>}
              </p>
              <p className="truncate text-muted-foreground">{r.subject}</p>
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                由 {r.sender.displayName} 发送 {r.sender.kind === "agent" && <AgentBadge />}
                {r.updatedBy && r.updatedBy.id !== r.sender.id && ` · ${r.updatedBy.displayName} 修改过`}
                {r.sentCount > 0 && ` · 已发送 ${r.sentCount} 人`}
              </p>
            </div>
            <div className="flex shrink-0 gap-1">
              <Button size="sm" variant="ghost" onClick={() => (setEditing(r.id), setDraft({ subject: r.subject, body: r.body, anchor: r.anchor, offsetMinutes: r.offsetMinutes, audience: r.audience }))}>
                编辑
              </Button>
              <Button size="icon" variant="ghost" aria-label="删除提醒" onClick={() => remove.mutate({ reminderId: r.id })}>
                <Trash2 />
              </Button>
            </div>
          </div>
        ),
      )}
      {editing === "new" ? (
        <div className="space-y-2 rounded-xl border p-3">
          <ReminderFields value={draft} onChange={setDraft} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
              取消
            </Button>
            <Button size="sm" disabled={create.isPending} onClick={() => create.mutate({ eventId, ...draft })}>
              添加
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="outline" onClick={() => (setEditing("new"), setDraft(NEW_REMINDER))}>
          <Plus /> 添加提醒或会后纪要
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
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sidebar = useQuery({ ...orpc.spaces.list.queryOptions(), enabled: !spaceId && !event });
  const groups = useQuery({ ...orpc.accessGroups.list.queryOptions(), retry: false });
  const eventSpaces = (sidebar.data?.spaces ?? []).filter((s) => s.type === "events");
  const [space, setSpace] = useState(spaceId ?? event?.spaceId ?? "");
  const chosenSpace = space || eventSpaces[0]?.id || "";
  const defaultStart = useMemo(() => {
    // Tomorrow evening, a common time for community events.
    const d = new Date(Date.now() + 86_400_000);
    d.setHours(19, 0, 0, 0);
    return d;
  }, []);
  const [timezone, setTimezone] = useState(event?.timezone ?? browserTimeZone());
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
  const zones = [...new Set([browserTimeZone(), timezone, ...COMMON_TIME_ZONES])];
  const label = "space-y-1 text-sm";
  const hint = "text-muted-foreground";

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={event ? "编辑活动" : "创建活动"} className="w-[40rem]">
      {!spaceId && !event && (
        <label className={label}>
          <span className={hint}>活动空间</span>
          <select className={inputClass} value={chosenSpace} onChange={(e) => setSpace(e.target.value)}>
            {eventSpaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.emoji} {s.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <input className={cn(inputClass, "font-heading text-h2")} placeholder="活动名称" value={title} onChange={(e) => setTitle(e.target.value)} />
      <FieldError error={failed} name="title" />
      <RichTextEditor
        value={event?.post.body}
        onChange={setBody}
        onUploadingChange={setUploading}
        placeholder="介绍一下这个活动"
        label="活动介绍"
        uploads={chosenSpace ? { image: { purpose: "post_image", spaceId: chosenSpace }, file: { purpose: "post_attachment", spaceId: chosenSpace } } : undefined}
        contentClassName="min-h-24"
      />
      {chosenSpace && (
        <div className={label}>
          <span className={hint}>封面（可选）</span>
          <ImageUploadField value={coverUrl} onChange={setCoverUrl} target={{ purpose: "cover", spaceId: chosenSpace }} shape="wide" hint="建议 2:1，最大 10 MB" />
        </div>
      )}

      <section className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          <span className={hint}>开始</span>
          <input type="datetime-local" className={inputClass} value={starts} onChange={(e) => setStarts(e.target.value)} />
          <FieldError error={failed} name="startsAt" />
        </label>
        <label className={label}>
          <span className={hint}>结束</span>
          <input type="datetime-local" className={inputClass} value={ends} onChange={(e) => setEnds(e.target.value)} />
          <FieldError error={failed} name="endsAt" />
        </label>
        <label className={cn(label, "sm:col-span-2")}>
          <span className={hint}>时区（成员看到的是各自时区的时间）</span>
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
              ["online", "线上（外部链接）"],
              ["in_person", "线下"],
              ["tbd", "待定"],
            ] as const
          ).map(([v, l]) => (
            <label key={v} className="flex items-center gap-1.5">
              <input type="radio" name="location" checked={locationType === v} onChange={() => setLocationType(v)} /> {l}
            </label>
          ))}
        </div>
        {locationType === "online" && <input className={inputClass} placeholder="会议链接，如 Zoom、腾讯会议（报名后可见）" value={url} onChange={(e) => setUrl(e.target.value)} />}
        <FieldError error={failed} name={["location.url", "location.address"]} />
        {locationType === "in_person" && <input className={inputClass} placeholder="地址" value={address} onChange={(e) => setAddress(e.target.value)} />}
      </section>

      {(!event || event.series || scope === "following") && (
        <section className="space-y-2 text-sm">
          <label className={label}>
            <span className={hint}>重复</span>
            <select className={inputClass} value={repeat} onChange={(e) => setRepeat(e.target.value as typeof repeat)} disabled={!!event && scope === "this" && !!event.series}>
              <option value="none">不重复</option>
              <option value="daily">每天</option>
              <option value="weekly">每周</option>
              <option value="monthly">每月</option>
              <option value="yearly">每年</option>
            </select>
          </label>
          {repeat !== "none" && (
            <div className="space-y-2 rounded-xl border p-3">
              <label className="flex items-center gap-2">
                每
                <input type="number" min={1} max={52} className="w-16 rounded-md border border-input bg-transparent px-1.5 py-1" value={interval} onChange={(e) => setInterval(Math.max(1, Number(e.target.value) || 1))} />
                {{ daily: "天", weekly: "周", monthly: "个月", yearly: "年" }[repeat]}
              </label>
              {repeat === "weekly" && (
                <div className="flex flex-wrap gap-1">
                  {WEEKDAYS.map((w, i) => (
                    <button
                      key={w}
                      type="button"
                      aria-pressed={weekdays.includes(i)}
                      className={cn("rounded-full px-2.5 py-1 text-meta", weekdays.includes(i) ? "bg-foreground text-background" : "border border-input text-muted-foreground")}
                      onClick={() => setWeekdays(weekdays.includes(i) ? weekdays.filter((d) => d !== i) : [...weekdays, i].sort())}
                    >
                      {w}
                    </button>
                  ))}
                  {weekdays.length === 0 && <span className="self-center text-xs text-muted-foreground">不选则按开始那天（{WEEKDAYS[weekdayOf(fromWallInput(starts, timezone))]}）</span>}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={endKind === "count"} onChange={() => setEndKind("count")} /> 共
                  <input type="number" min={1} max={100} className="w-16 rounded-md border border-input bg-transparent px-1.5 py-1" value={count} onChange={(e) => setCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))} />次
                </label>
                <label className="flex items-center gap-1.5">
                  <input type="radio" checked={endKind === "until"} onChange={() => setEndKind("until")} /> 到
                  <input type="date" className="rounded-md border border-input bg-transparent px-1.5 py-1" value={until} onChange={(e) => (setUntil(e.target.value), setEndKind("until"))} />
                  为止
                </label>
              </div>
              {recurrence && <p className="text-xs text-muted-foreground">{ruleLabel(recurrence)}。每一场都是单独的活动，有各自的报名和评论。</p>}
            </div>
          )}
        </section>
      )}

      {event && (
        <label className={label}>
          <span className={hint}>回放链接（活动结束后，活动卡片上的"加入"会变成"看回放"）</span>
          <input className={inputClass} placeholder="https://…" value={recordingUrl} onChange={(e) => setRecordingUrl(e.target.value)} />
          <FieldError error={failed} name="recordingUrl" />
        </label>
      )}

      <section className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          <span className={hint}>名额（留空为不限）</span>
          <input type="number" min={1} className={inputClass} value={capacity} onChange={(e) => setCapacity(e.target.value)} placeholder="不限" />
          <FieldError error={failed} name="capacity" />
        </label>
        <label className={label}>
          <span className={hint}>报名等级（主持人和受邀者不受限）</span>
          <select className={inputClass} value={minLevel} onChange={(e) => setMinLevel(Number(e.target.value))}>
            <option value={1}>所有成员</option>
            {[2, 3, 4, 5, 6, 7, 8, 9].map((l) => (
              <option key={l} value={l}>
                第 {l} 级及以上
              </option>
            ))}
          </select>
        </label>
        {!!groups.data?.items.length && (
          <div className="space-y-1 text-sm sm:col-span-2">
            <span className={hint}>只允许这些访问组的成员报名（不选则不限；与等级满足其一即可）</span>
            <div className="flex flex-wrap gap-1">
              {groups.data.items.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-pressed={restrictGroups.includes(g.id)}
                  className={cn("rounded-full px-2.5 py-1 text-meta", restrictGroups.includes(g.id) ? "bg-foreground text-background" : "border border-input text-muted-foreground")}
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
            允许非成员报名（公开报名）
            <span className="block text-xs text-muted-foreground">仅限免费活动。访客在公开页面填写姓名和邮箱报名；秘密空间不可用。</span>
          </span>
        </label>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">提醒</h3>
        <p className="text-xs text-muted-foreground">{VARIABLES_HINT}</p>
        {event ? (
          event.reminders && <SavedReminders eventId={event.id} reminders={event.reminders} />
        ) : (
          <>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={defaultReminder} onChange={(e) => setDefaultReminder(e.target.checked)} /> 开始前 24 小时提醒已报名的人
            </label>
            {reminders.map((r) => (
              <div key={r.key} className="space-y-2 rounded-xl border p-3">
                <ReminderFields value={r} onChange={(v) => setReminders(reminders.map((x) => (x.key === r.key ? { ...v, key: r.key } : x)))} />
                <div className="flex justify-end">
                  <Button size="sm" variant="ghost" onClick={() => setReminders(reminders.filter((x) => x.key !== r.key))}>
                    <Trash2 /> 删除
                  </Button>
                </div>
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={() => setReminders([...reminders, { ...NEW_REMINDER, key: crypto.randomUUID() }])}>
              <Plus /> 添加自定义提醒
            </Button>
          </>
        )}
      </section>

      {event?.series && (
        <section className="space-y-1 text-sm">
          <span className={hint}>这是重复活动，修改应用到</span>
          <div className="flex gap-3">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={scope === "this"} onChange={() => setScope("this")} /> 仅这一场
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={scope === "following"} onChange={() => setScope("following")} /> 这一场及之后的
            </label>
          </div>
        </section>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!event && (
          <label className="mr-auto flex items-center gap-1.5 text-sm text-muted-foreground">
            <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> 先存为草稿（发布时才发邀请）
          </label>
        )}
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button disabled={!title.trim() || !starts || !ends || (!event && !chosenSpace) || pending} onClick={submit}>
          <CalendarPlus /> {event ? "保存" : draft ? "存草稿" : "发布活动"}
        </Button>
      </div>
    </Dialog>
  );
}
