import { formatDate } from "./format";
import { viewerTimeZone, zonedInstant, zonedParts } from "./time-zone";

/**
 * A calendar date, "YYYY-MM-DD": what a grid cell, a heading or a day's list is about. It has no clock and no zone, so
 * arithmetic on it never meets a clock change. Which day an instant falls on depends on the viewer's zone (`dayOf`).
 */
export type CalendarDay = string;

/** The date as midnight UTC: for arithmetic and formatting only, never an instant anything happens at. */
const utc = (day: CalendarDay) => new Date(`${day}T00:00:00Z`);
const fromUtc = (date: Date) => date.toISOString().slice(0, 10);

/** The calendar date of an instant in a zone. */
export function dayOf(instant: Date, timeZone = viewerTimeZone()): CalendarDay {
  const p = zonedParts(instant, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
export const today = (timeZone = viewerTimeZone()) => dayOf(new Date(), timeZone);
/** The first instant of a day in a zone. */
export const dayStart = (day: CalendarDay, timeZone = viewerTimeZone()) => zonedInstant(day, 0, 0, timeZone);

export const addDays = (day: CalendarDay, days: number): CalendarDay => fromUtc(new Date(utc(day).getTime() + days * 86_400_000));
/** Monday = 0 … Sunday = 6. */
export const mondayIndex = (day: CalendarDay) => (utc(day).getUTCDay() + 6) % 7;
/** The day of the month, 1 to 31. */
export const dayNumber = (day: CalendarDay) => utc(day).getUTCDate();
export const sameMonth = (a: CalendarDay, b: CalendarDay) => a.slice(0, 7) === b.slice(0, 7);
export const monthStart = (day: CalendarDay): CalendarDay => `${day.slice(0, 7)}-01`;

/** A calendar date in the active language. */
export const formatDay = (day: CalendarDay, options: Intl.DateTimeFormatOptions = { year: "numeric", month: "long", day: "numeric" }) =>
  formatDate(utc(day), { ...options, timeZone: "UTC" });
/** "Dec 21 – 27", in the active language. */
export const formatDayRange = (from: CalendarDay, to: CalendarDay, intlTag: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Intl.DateTimeFormat(intlTag, { ...options, timeZone: "UTC" }).formatRange(utc(from), utc(to));

/**
 * Weekday headers of the month grid, Monday first (as on the web and mobile calendars): short names from Intl in the
 * active language ("Mon", "Tue"…), read each time an entry is read.
 */
export const CALENDAR_WEEKDAYS: readonly string[] = (() => {
  const days: string[] = [];
  // January 1, 2024 was a Monday.
  for (let i = 0; i < 7; i++) Object.defineProperty(days, i, { enumerable: true, get: () => formatDay(addDays("2024-01-01", i), { weekday: "short" }) });
  return days;
})();

/**
 * The days a calendar shows: for a month, 6 weeks from the Monday on or before the 1st (42 days, so every month has
 * the same height); for a week, the 7 days from the Monday on or before the date. `end` is exclusive.
 */
export function calendarRange(anchor: CalendarDay, mode: "month" | "week") {
  const first = mode === "month" ? monthStart(anchor) : anchor;
  const start = addDays(first, -mondayIndex(first));
  const days = mode === "month" ? 42 : 7;
  return { start, end: addDays(start, days), days };
}

export const calendarDays = (start: CalendarDay, days: number) => Array.from({ length: days }, (_, i) => addDays(start, i));

type Timed = { startsAt: Date; endsAt: Date };
/** The last day an event reaches: one ending exactly at midnight does not reach the next day. */
const lastDay = (e: Timed, timeZone: string) => dayOf(new Date(Math.max(e.startsAt.getTime(), e.endsAt.getTime() - 1)), timeZone);

/**
 * Events by the days they cover within [start, end) in the viewer's zone: a multi-day event on each of its days, an
 * event without length on its start day.
 */
export function eventsByDay<E extends Timed>(events: E[], start: CalendarDay, end: CalendarDay, timeZone = viewerTimeZone()) {
  const byDay = new Map<CalendarDay, E[]>();
  for (const e of events) {
    const first = dayOf(e.startsAt, timeZone);
    const last = lastDay(e, timeZone);
    for (let day = first < start ? start : first; day <= last && day < end; day = addDays(day, 1)) byDay.set(day, [...(byDay.get(day) ?? []), e]);
  }
  return byDay;
}

/** Whether an event spans more than one day in the viewer's zone. */
export const isMultiDay = (e: Timed, timeZone = viewerTimeZone()) => dayOf(e.startsAt, timeZone) !== lastDay(e, timeZone);

/** "December 2026", in the active language. */
export const monthTitle = (day: CalendarDay) => formatDay(day, { year: "numeric", month: "long" });

/** The same day of the month `months` away, clamped to that month's length; for paging a month calendar. */
export function addMonths(day: CalendarDay, months: number): CalendarDay {
  const from = utc(day);
  const last = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months + 1, 0));
  last.setUTCDate(Math.min(from.getUTCDate(), last.getUTCDate()));
  return fromUtc(last);
}
