import type { schema } from "@terminus/db";

type RecurrenceRule = schema.RecurrenceRule;

/**
 * Calendar arithmetic without a date library: time zones through `Intl`, RRULE-style recurrence expanded in the
 * event's own time zone (a weekly 20:00 event stays at 20:00 across daylight-saving changes), iCalendar output
 * (RFC 5545) and Google Calendar links.
 */

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Recurring series are materialized up front; this bounds them (yearly series may span ten years). */
export const MAX_OCCURRENCES = 100;
export const MAX_SERIES_DAYS = 731;
const MAX_YEARLY_DAYS = 3653;

export function isTimeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number };

const partsFormatters = new Map<string, Intl.DateTimeFormat>();
/** Wall-clock parts of an instant in a time zone (month 1–12, weekday 0 = Monday). */
export function zonedParts(at: Date, tz: string): Parts {
  let f = partsFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    partsFormatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour) % 24,
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(p.weekday!),
  };
}

/** Offset of a time zone from UTC at an instant, in milliseconds (Asia/Shanghai: +8h). */
function offsetAt(at: Date, tz: string) {
  const p = zonedParts(at, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a wall-clock time in a time zone happens (times skipped by DST move forward by the gap). */
export function zonedToUtc(local: { year: number; month: number; day: number; hour: number; minute: number }, tz: string) {
  const guess = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  let at = guess - offsetAt(new Date(guess), tz);
  const second = offsetAt(new Date(at), tz);
  at = guess - second;
  return new Date(at);
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The occurrence dates of a rule: the first start and its local wall-clock time, repeated in the time zone. */
export function expandRecurrence(input: { startsAt: Date; endsAt: Date; timezone: string; rule: RecurrenceRule }) {
  const { rule, timezone: tz } = input;
  const duration = input.endsAt.getTime() - input.startsAt.getTime();
  const first = zonedParts(input.startsAt, tz);
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const count = Math.min(rule.count ?? MAX_OCCURRENCES, MAX_OCCURRENCES);
  const horizon = input.startsAt.getTime() + (rule.freq === "yearly" ? MAX_YEARLY_DAYS : MAX_SERIES_DAYS) * DAY;
  const until = rule.until ? rule.until : null;
  const out: { startsAt: Date; endsAt: Date }[] = [];
  const localDate = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const push = (y: number, m: number, d: number) => {
    if (until && localDate(y, m, d) > until) return false;
    const startsAt = zonedToUtc({ year: y, month: m, day: d, hour: first.hour, minute: first.minute }, tz);
    if (startsAt.getTime() > horizon || out.length >= count) return false;
    if (startsAt >= input.startsAt) out.push({ startsAt, endsAt: new Date(startsAt.getTime() + duration) });
    return true;
  };
  // Walk calendar dates in UTC arithmetic (dates only, no times), so DST never shifts a day.
  const base = Date.UTC(first.year, first.month - 1, first.day);
  const dateOf = (ms: number) => {
    const d = new Date(ms);
    return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()] as const;
  };
  for (let i = 0; out.length < count && i < MAX_SERIES_DAYS + 1; i++) {
    if (rule.freq === "daily") {
      if (!push(...dateOf(base + i * interval * DAY))) break;
    } else if (rule.freq === "weekly") {
      const days = [...new Set(rule.byWeekday?.length ? rule.byWeekday : [first.weekday])].sort((a, b) => a - b);
      const weekStart = base - first.weekday * DAY + i * interval * 7 * DAY;
      let stop = false;
      for (const wd of days) {
        const ms = weekStart + wd * DAY;
        if (ms < base) continue;
        if (!push(...dateOf(ms))) {
          stop = true;
          break;
        }
      }
      if (stop) break;
    } else if (rule.freq === "monthly") {
      const m0 = first.month - 1 + i * interval;
      const y = first.year + Math.floor(m0 / 12);
      const m = (m0 % 12) + 1;
      // Months without that day (the 31st, the 30th in February) are skipped, as in RFC 5545.
      if (first.day > daysInMonth(y, m)) continue;
      if (!push(y, m, first.day)) break;
    } else {
      const y = first.year + i * interval;
      if (first.day > daysInMonth(y, first.month)) continue;
      if (!push(y, first.month, first.day)) break;
    }
  }
  return out;
}

/** "10月17日 周六 20:00" in a time zone. */
export function formatEventTime(at: Date, tz: string, opts: { withZone?: boolean } = {}) {
  const p = zonedParts(at, tz);
  const week = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][p.weekday];
  const time = `${p.month}月${p.day}日 ${week} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
  return opts.withZone ? `${time}（${zoneLabel(at, tz)}）` : time;
}

/** "GMT+8" for a time zone at an instant. */
export function zoneLabel(at: Date, tz: string) {
  const minutes = Math.round(offsetAt(at, tz) / MINUTE);
  const sign = minutes < 0 ? "-" : "+";
  const h = Math.floor(Math.abs(minutes) / 60);
  const m = Math.abs(minutes) % 60;
  return `GMT${sign}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
}

// --- iCalendar -----------------------------------------------------------------------------------

export type CalendarEntry = {
  id: string;
  title: string;
  description: string;
  startsAt: Date;
  endsAt: Date;
  location: string | null;
  url: string | null;
  updatedAt: Date;
  /** Counts edits so subscribed calendars pick up changes. */
  sequence?: number;
};

const icsTime = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Lines longer than 75 octets continue on the next line after a space (RFC 5545 §3.1), never splitting a character. */
function fold(line: string) {
  const bytes = new TextEncoder();
  if (bytes.encode(line).length <= 75) return line;
  const out: string[] = [];
  let current = "";
  let size = 0;
  for (const ch of line) {
    const n = bytes.encode(ch).length;
    if (size + n > (out.length ? 74 : 75)) {
      out.push(current);
      current = "";
      size = 0;
    }
    current += ch;
    size += n;
  }
  out.push(current);
  return out.join("\r\n ");
}

export function toICalendar(entries: CalendarEntry[], opts: { name: string; webUrl?: string }) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Terminus//Events//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsText(opts.name)}`,
  ];
  const now = icsTime(new Date());
  for (const e of entries) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${e.id}@terminus`,
      `DTSTAMP:${now}`,
      `LAST-MODIFIED:${icsTime(e.updatedAt)}`,
      `SEQUENCE:${e.sequence ?? Math.floor(e.updatedAt.getTime() / 1000) % 2_000_000_000}`,
      `DTSTART:${icsTime(e.startsAt)}`,
      `DTEND:${icsTime(e.endsAt)}`,
      `SUMMARY:${icsText(e.title)}`,
    );
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
    if (e.url) lines.push(`URL:${e.url}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** "Add to Google Calendar" link. */
export function googleCalendarUrl(e: Pick<CalendarEntry, "title" | "description" | "startsAt" | "endsAt" | "location">) {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: e.title,
    dates: `${icsTime(e.startsAt)}/${icsTime(e.endsAt)}`,
    details: e.description.slice(0, 1500),
  });
  if (e.location) params.set("location", e.location);
  return `https://calendar.google.com/calendar/render?${params}`;
}

// --- Reminder templates --------------------------------------------------------------------------

/** Variables a reminder's subject and body can use; times are written in each recipient's time zone. */
export const REMINDER_VARIABLES = ["{名字}", "{活动}", "{开始时间}", "{结束时间}", "{时区}", "{地点}", "{链接}"] as const;

export function renderReminder(
  template: string,
  vars: { name: string; title: string; startsAt: Date; endsAt: Date; timezone: string; location: string; link: string },
) {
  const values: Record<string, string> = {
    "{名字}": vars.name,
    "{活动}": vars.title,
    "{开始时间}": formatEventTime(vars.startsAt, vars.timezone),
    "{结束时间}": formatEventTime(vars.endsAt, vars.timezone),
    "{时区}": `${vars.timezone}（${zoneLabel(vars.startsAt, vars.timezone)}）`,
    "{地点}": vars.location,
    "{链接}": vars.link,
  };
  return template.replace(/\{(名字|活动|开始时间|结束时间|时区|地点|链接)\}/g, (m) => values[m] ?? m);
}
