import { i18n } from "@lingui/core";
import { intlLocale, matchLocale, SOURCE_LOCALE, type Locale } from "@terminus/i18n";
import { viewerTimeZone, zonedParts } from "./time-zone";

/**
 * Dates, times and numbers in the active language (the app's global Lingui `i18n`). Shared by web and mobile. Words
 * ("just now", "yesterday") come from the shared catalog; the formats come from Intl. Every instant is shown in the
 * viewer's time zone (time-zone.ts) unless a formatter is given another.
 */

/** The app's active locale. */
export const currentLocale = (): Locale => matchLocale(i18n.locale) ?? SOURCE_LOCALE;
/** The active locale as Intl wants it. */
export const intlTag = () => intlLocale(currentLocale());

/** An instant in the viewer's zone (or `options.timeZone`), with exactly the fields asked for. */
export const formatDateTime = (d: Date, options?: Intl.DateTimeFormatOptions) => d.toLocaleString(intlTag(), { ...options, timeZone: options?.timeZone ?? viewerTimeZone() });

/** The clock of every time shown: no leading zero where the language allows ("8:05 PM", "8:05"). */
const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

export const formatTime = (d: Date) => formatDateTime(d, { month: "long", day: "numeric", ...CLOCK });

/** "Dec 25, 8:30 AM": a stamp in a dense list. */
export const formatShortTime = (d: Date) => formatDateTime(d, { month: "short", day: "numeric", ...CLOCK });

export const formatFull = (d: Date) => formatDateTime(d, { year: "numeric", month: "long", day: "numeric", ...CLOCK });

/** A date: "October 3, 2025" / "2025年10月3日". */
export const formatDate = (d: Date, opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" }) =>
  d.toLocaleDateString(intlTag(), { ...opts, timeZone: opts.timeZone ?? viewerTimeZone() });

/** A clock time: "14:05" / "2:05 PM". */
export const formatClock = (d: Date, timeZone = viewerTimeZone()) => d.toLocaleTimeString(intlTag(), { ...CLOCK, timeZone });

/**
 * From one clock time to another on the same day, the half of the day said once where both share it: "8:00–9:00 PM",
 * "下午8:00–9:00", "20:00–21:00". Not Intl's formatRange: Hermes has none, and it pads hours in some languages.
 */
export function formatClockRange(start: Date, end: Date, timeZone = viewerTimeZone()) {
  const from = formatClock(start, timeZone);
  const to = formatClock(end, timeZone);
  // What stands before the digits (下午) or after them ( PM, a.m.).
  const before = /^\D*/.exec(from)![0];
  const after = /\D*$/.exec(from)![0];
  if (before && to.startsWith(before)) return `${from}–${to.slice(before.length)}`;
  if (after && to.endsWith(after)) return `${from.slice(0, -after.length)}–${to}`;
  return `${from}–${to}`;
}

/** A count with the locale's grouping: "12,345" / "12 345". */
export const formatNumber = (n: number, opts?: Intl.NumberFormatOptions) => n.toLocaleString(intlTag(), opts);

/** "just now", "5 minutes ago", "3 hours ago", "yesterday 14:05", "October 3", "October 3, 2025": times in lists. */
export function formatRelative(d: Date, now = new Date()) {
  const s = (now.getTime() - d.getTime()) / 1000;
  if (s < 60 && s > -60) return i18n._(/* i18n */ { id: "just now" });
  if (s > 0 && s < 3600) return i18n._(/* i18n */ { id: "{count, plural, one {# minute ago} other {# minutes ago}}", values: { count: Math.floor(s / 60) } });
  if (s > 0 && s < 6 * 3600) return i18n._(/* i18n */ { id: "{count, plural, one {# hour ago} other {# hours ago}}", values: { count: Math.floor(s / 3600) } });
  const time = formatClock(d);
  const days = daysBetween(d, now);
  if (days === 0) return i18n._(/* i18n */ { id: "today {time}", values: { time } });
  if (days === 1) return i18n._(/* i18n */ { id: "yesterday {time}", values: { time } });
  if (zonedParts(d).year === zonedParts(now).year) return formatDate(d, { month: "long", day: "numeric" });
  return formatDate(d);
}

/** How many calendar days `to` is after `from` in the viewer's zone. */
export function daysBetween(from: Date, to: Date) {
  const midnight = (d: Date) => {
    const p = zonedParts(d);
    return Date.UTC(p.year, p.month - 1, p.day);
  };
  return Math.round((midnight(to) - midnight(from)) / 86_400_000);
}

/** Chat times: "14:05" today, "10/3 14:05" before. */
export function formatChatTime(d: Date, now = new Date()) {
  const time = formatClock(d);
  return daysBetween(d, now) === 0 ? time : `${formatDate(d, { month: "numeric", day: "numeric" })} ${time}`;
}
