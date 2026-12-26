import type { schema } from "@terminus/db";
import { intlLocale, type Locale } from "@terminus/i18n";
import { translate } from "@terminus/i18n/server";
import { deploymentBrand } from "./brand";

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

type EventTimeParts = { weekday: string; month: string; day: string; hour: number; minute: string; dayPeriod: () => string };

/**
 * How each language writes an event time. Built from parts rather than from ICU's combined date-time pattern, which
 * differs between ICU builds (Linux: "Sat, Oct 17, 8:00 PM", macOS: "Sat, Oct 17 at 8:00 PM"; "10月17日周六" vs
 * "10月17日 周六"): reminders and emails must read the same wherever the server runs. The names (weekday, month,
 * day period) still come from `Intl`; month is a number in Chinese ("10" in "10月17日").
 */
const eventTimePatterns: Record<Locale, (p: EventTimeParts) => string> = {
  en: (p) => `${p.weekday}, ${p.month} ${p.day} at ${twelveHour(p)} ${p.hour < 12 ? "AM" : "PM"}`,
  "zh-CN": (p) => `${p.month}月${p.day}日 ${p.weekday} ${twentyFourHour(p)}`,
  // Taiwan writes the time of day as a period of the day: 晚上8:00, 凌晨12:30.
  "zh-TW": (p) => `${p.month}月${p.day}日${p.weekday} ${p.dayPeriod()}${twelveHour(p)}`,
  es: (p) => `${p.weekday}, ${p.day} ${p.month}, ${twentyFourHour(p)}`,
  fr: (p) => `${p.weekday} ${p.day} ${p.month} à ${twentyFourHour(p)}`,
};
const twelveHour = (p: EventTimeParts) => `${p.hour % 12 || 12}:${p.minute}`;
const twentyFourHour = (p: EventTimeParts) => `${String(p.hour).padStart(2, "0")}:${p.minute}`;

const nameFormatters = new Map<string, Intl.DateTimeFormat>();
function namesFormatter(locale: Locale, zone: string, kind: "date" | "dayPeriod") {
  const key = `${locale}|${zone}|${kind}`;
  let f = nameFormatters.get(key);
  if (!f) {
    const options: Intl.DateTimeFormatOptions =
      kind === "date" ? { month: "short", day: "numeric", weekday: "short" } : { hour: "numeric", dayPeriod: "short" };
    f = new Intl.DateTimeFormat(intlLocale(locale), { timeZone: zone, ...options });
    nameFormatters.set(key, f);
  }
  return f;
}
const partValue = (parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === type)?.value ?? "";

/** "Sat, Oct 17 at 8:00 PM" in a time zone and a language (`withZone`: followed by "(GMT+8)"). */
export function formatEventTime(at: Date, tz: string, opts: { withZone?: boolean; locale?: Locale } = {}) {
  const locale = opts.locale ?? "en";
  const zone = isTimeZone(tz) ? tz : "UTC";
  const names = namesFormatter(locale, zone, "date").formatToParts(at);
  const { hour, minute } = zonedParts(at, zone);
  const time = eventTimePatterns[locale]({
    weekday: partValue(names, "weekday"),
    month: partValue(names, "month"),
    day: partValue(names, "day"),
    hour,
    minute: String(minute).padStart(2, "0"),
    dayPeriod: () => partValue(namesFormatter(locale, zone, "dayPeriod").formatToParts(at), "dayPeriod"),
  });
  return opts.withZone ? withParenthesis(locale, time, zoneLabel(at, zone)) : time;
}

/** "text (note)" with the language's own parentheses. */
const withParenthesis = (locale: Locale, text: string, note: string) =>
  translate(locale, /* i18n */ { id: "{text} ({note})", comment: "A time followed by its time zone, e.g. 'Sat, Oct 17 at 8:00 PM (GMT+8)'" }, { text, note });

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

/** PRODID names the product that made the feed (RFC 5545 3.7.3); calendar apps show it in a subscription's details. */
const prodId = (product: string) => `PRODID:-//${product.replace(/[/\r\n]+/g, " ").trim() || "Community"}//Events//ZH`;

export function toICalendar(entries: CalendarEntry[], opts: { name: string; webUrl?: string; product?: string }) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    prodId(opts.product ?? deploymentBrand().name),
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

/** Variables a reminder's subject and body can use; times are written in each recipient's time zone and language. */
export const REMINDER_VARIABLES = ["{name}", "{event}", "{start}", "{end}", "{timezone}", "{location}", "{link}"] as const;

/**
 * The Chinese variable names templates were written with before the product spoke other languages; still filled in,
 * so reminders saved then keep working.
 */
const LEGACY_REMINDER_VARIABLES: Record<string, (typeof REMINDER_VARIABLES)[number]> = {
  "{名字}": "{name}",
  "{活动}": "{event}",
  "{开始时间}": "{start}",
  "{结束时间}": "{end}",
  "{时区}": "{timezone}",
  "{地点}": "{location}",
  "{链接}": "{link}",
};

export function renderReminder(
  template: string,
  vars: { name: string; title: string; startsAt: Date; endsAt: Date; timezone: string; location: string; link: string; locale?: Locale },
) {
  const locale = vars.locale ?? "en";
  const values: Record<(typeof REMINDER_VARIABLES)[number], string> = {
    "{name}": vars.name,
    "{event}": vars.title,
    "{start}": formatEventTime(vars.startsAt, vars.timezone, { locale }),
    "{end}": formatEventTime(vars.endsAt, vars.timezone, { locale }),
    "{timezone}": withParenthesis(locale, vars.timezone, zoneLabel(vars.startsAt, vars.timezone)),
    "{location}": vars.location,
    "{link}": vars.link,
  };
  return template.replace(/\{[^{}\s]{1,12}\}/g, (m) => {
    const key = (LEGACY_REMINDER_VARIABLES[m] ?? m) as keyof typeof values;
    return values[key] ?? m;
  });
}
