import { plural, t } from "@lingui/core/macro";
import { dayOf, formatClock, formatClockRange, formatDate, formatDay, intlTag, mondayIndex, viewerTimeZone, type Client } from "@terminus/client";

export type EventSummary = Awaited<ReturnType<Client["events"]["list"]>>["items"][number];
export type EventDetail = Awaited<ReturnType<Client["events"]["get"]>>;
export type EventReminder = NonNullable<EventDetail["reminders"]>[number];
export type Recurrence = { freq: "daily" | "weekly" | "monthly" | "yearly"; interval: number; byWeekday?: number[]; until?: string; count?: number };

/** Short weekday names in the active language, Monday first ("Mon" … "Sun"). */
export function weekdayNames(style: "short" | "long" = "short") {
  const f = new Intl.DateTimeFormat(intlTag(), { weekday: style, timeZone: "UTC" });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => f.format(new Date(Date.UTC(2024, 0, 1 + i))));
}
/** Monday-first short weekday names, read in the active language at each access (prefer `weekdayNames()`). */
export const WEEKDAYS: readonly string[] = new Proxy([] as string[], { get: (_, key) => Reflect.get(weekdayNames(), key) });
/** A clock time in the active language ("20:00" / "8:00 PM"), in the viewer's zone. */
export const hm = (d: Date) => formatClock(d);
/** "GMT+8": the zone's offset at that instant. */
const zoneName = (d: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZoneName: "shortOffset", timeZone }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
const dayWithWeekday = (d: Date, timeZone: string) => formatDate(d, { month: "long", day: "numeric", weekday: "short", timeZone });
const shortDay = (d: Date, timeZone: string) => formatDate(d, { month: "short", day: "numeric", timeZone });

/** "Sat, October 17 · 20:00–21:30 (GMT+8)", as the wall clock of the viewer's zone, or of the zone given. */
export function eventWhen(e: { startsAt: Date; endsAt: Date }, { zone: withZone = true, timeZone = viewerTimeZone() }: { zone?: boolean; timeZone?: string } = {}) {
  const { day, range, zone } = eventParts(e, timeZone);
  return withZone ? t`${day} · ${range} (${zone})` : `${day} · ${range}`;
}

/** The day, the clock range and the zone of an event, for a layout that stacks them. */
export function eventParts(e: { startsAt: Date; endsAt: Date }, timeZone = viewerTimeZone()) {
  const range =
    dayOf(e.startsAt, timeZone) === dayOf(e.endsAt, timeZone)
      ? formatClockRange(e.startsAt, e.endsAt, timeZone)
      : `${formatClock(e.startsAt, timeZone)} – ${shortDay(e.endsAt, timeZone)} ${formatClock(e.endsAt, timeZone)}`;
  return { day: dayWithWeekday(e.startsAt, timeZone), range, zone: zoneName(e.startsAt, timeZone) };
}

/** The date block on event cards: month, day, weekday (or "Every Sun" for weekly series), in the viewer's zone. */
export function dateBlock(e: Pick<EventSummary, "startsAt" | "series">, timeZone = viewerTimeZone()) {
  const date = dayOf(e.startsAt, timeZone);
  const rule = e.series?.rule as Recurrence | undefined;
  const weekday = weekdayNames()[mondayIndex(date)]!;
  return { month: formatDay(date, { month: "short" }), day: String(Number(date.slice(8))), week: rule?.freq === "weekly" ? t`Every ${weekday}` : weekday };
}

/** My events, confirmed places apart from waitlist places, each in the order given. */
export function byMyPlace<E extends { viewer: { rsvp: string | null } }>(events: E[]) {
  return { going: events.filter((e) => e.viewer.rsvp === "going"), waitlist: events.filter((e) => e.viewer.rsvp === "waitlist") };
}

export function locationLabel(e: Pick<EventSummary, "location">) {
  const l = e.location;
  if (l.type === "in_person") return l.address || t`In person`;
  if (l.type === "online") return l.url ? t`Online` : l.urlHidden ? t`Online (link visible after you register)` : t`Online`;
  return t`Location TBD`;
}

/** "Every 2 weeks on Mon and Thu, 8 times" */
export function ruleLabel(rule: Recurrence) {
  const interval = rule.interval;
  const every = {
    daily: plural(interval, { 1: "Every day", other: "Every # days" }),
    weekly: plural(interval, { 1: "Every week", other: "Every # weeks" }),
    monthly: plural(interval, { 1: "Every month", other: "Every # months" }),
    yearly: plural(interval, { 1: "Every year", other: "Every # years" }),
  }[rule.freq];
  const names = weekdayNames();
  const days = rule.freq === "weekly" && rule.byWeekday?.length ? new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(rule.byWeekday.map((d) => names[d]!)) : "";
  const base = days ? t`${every} on ${days}` : every;
  const count = rule.count;
  if (count) return plural(count, { one: `${base}, # time`, other: `${base}, # times` });
  if (rule.until) {
    const until = formatDay(rule.until);
    return t`${base}, until ${until}`;
  }
  return base;
}

/** RSVP, audience and RSVP-mode labels. Getters, so each read is in the active language. */
export const RSVP_LABELS = {
  get going() {
    return t({ message: "Going", context: "rsvp" });
  },
  get waitlist() {
    return t`Waitlisted`;
  },
  get not_going() {
    return t({ message: "Not going", context: "rsvp" });
  },
};
export const AUDIENCE_LABELS = {
  get going() {
    return t`People who registered`;
  },
  get not_going() {
    return t`People not going`;
  },
  get invited() {
    return t`Everyone invited`;
  },
};
export const RSVP_MODE_LABELS = {
  self: {
    get label() {
      return t`Members register themselves`;
    },
    get hint() {
      return t`Once the event is published, members decide whether to register`;
    },
  },
  auto: {
    get label() {
      return t`Register space members automatically`;
    },
    get hint() {
      return t`When it's published, every space member is registered (until it's full), and so are members who join later`;
    },
  },
  invited: {
    get label() {
      return t`Send invitations to space members`;
    },
    get hint() {
      return t`When it's published, every space member gets an invitation to reply to; members who join later are invited automatically`;
    },
  },
};

/** When a reminder goes out, in words: "1 day before start" / "1 hour after end". */
export function offsetLabel(r: { anchor: "start" | "end"; offsetMinutes: number }) {
  const m = Math.abs(r.offsetMinutes);
  const days = m / 1440;
  const hours = m / 60;
  const amount =
    m % 1440 === 0 ? plural(days, { one: "# day", other: "# days" }) : m % 60 === 0 ? plural(hours, { one: "# hour", other: "# hours" }) : plural(m, { one: "# minute", other: "# minutes" });
  const before = r.offsetMinutes >= 0;
  if (r.anchor === "start") return before ? t`${amount} before start` : t`${amount} after start`;
  return before ? t`${amount} before end` : t`${amount} after end`;
}

/** Saves text as a file (the .ics download). */
export function downloadFile(filename: string, content: string, type = "text/calendar;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export { fromWallInput, toWallInput } from "@/lib/wall-input";

/** Time zones offered in the event form (plus the viewer's and the event's own). */
export const COMMON_TIME_ZONES = ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Tokyo", "Asia/Singapore", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Australia/Sydney", "UTC"];

/** Every IANA zone the browser knows, falling back to the common ones. */
export function allTimeZones(extra: (string | null | undefined)[] = []) {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    all = [];
  }
  return [...new Set([...extra.filter((z): z is string => !!z), ...COMMON_TIME_ZONES, ...all])];
}

/** "webcal://host/path" for an API path, so Apple Calendar subscribes; null when there is no path. */
export function webcalUrl(calendarPath: string | null) {
  if (!calendarPath) return null;
  const base = new URL(calendarPath, window.location.origin);
  return base.href.replace(/^https?:/, "webcal:");
}
export function calendarHttpUrl(calendarPath: string | null) {
  return calendarPath ? new URL(calendarPath, window.location.origin).href : null;
}
