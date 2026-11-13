import type { Me } from "@/lib/types";

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** Calendar fields of an instant in an IANA zone (the device's when the zone is missing or unknown). */
function fieldsIn(date: Date, timeZone?: string | null) {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: timeZone || undefined, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(date);
  }
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const [year, month, day, hour, minute, second] = [n("year"), n("month"), n("day"), n("hour"), n("minute"), n("second")];
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  return { year, month, day, hour, minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), offsetMinutes: Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60000) };
}

const two = (n: number) => String(n).padStart(2, "0");

/** "UTC+8", "UTC-5", "UTC+5:30". */
export function offsetLabel(minutes: number) {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${Math.floor(abs / 60)}${abs % 60 ? `:${two(abs % 60)}` : ""}`;
}

/** "10月29日 周三 · 19:00–20:30" for an event in a zone; the end's date is added when it is another day there. */
export function eventWhen(start: Date, end: Date, timeZone?: string | null) {
  const s = fieldsIn(start, timeZone);
  const e = fieldsIn(end, timeZone);
  const sameDay = s.year === e.year && s.month === e.month && s.day === e.day;
  return `${s.month}月${s.day}日 ${WEEKDAYS[s.weekday]} · ${two(s.hour)}:${two(s.minute)}–${sameDay ? "" : `${e.month}月${e.day}日 `}${two(e.hour)}:${two(e.minute)}`;
}

/** The zone this member sees times in: the one they picked or the device's last report, else this device's. */
export function viewerZone(me?: Me) {
  return me?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * An event's time as the viewer's own line, plus the community's line when the community runs on another UTC offset
 * at that moment; `community` is null when both are the same.
 */
export function eventTimeLines(start: Date, end: Date, me?: Me) {
  const mine = viewerZone(me);
  const home = me?.community.timezone;
  const mineOffset = fieldsIn(start, mine).offsetMinutes;
  const differs = !!home && fieldsIn(start, home).offsetMinutes !== mineOffset;
  return {
    mine: eventWhen(start, end, mine),
    mineZone: offsetLabel(mineOffset),
    community: differs ? eventWhen(start, end, home) : null,
    communityZone: differs ? offsetLabel(fieldsIn(start, home).offsetMinutes) : null,
  };
}

/** The zone's UTC offset in minutes at an instant. */
export function zoneOffsetMinutes(at: Date, timeZone?: string | null) {
  return fieldsIn(at, timeZone).offsetMinutes;
}

/**
 * The start time shown on a list row: the viewer's own clock, plus the community's when it runs on another UTC
 * offset at that moment (null when both agree).
 */
export function eventRowTime(start: Date, me?: Me) {
  const mine = fieldsIn(start, viewerZone(me));
  const home = me?.community.timezone;
  const there = home ? fieldsIn(start, home) : null;
  const differs = !!there && there.offsetMinutes !== mine.offsetMinutes;
  return { time: `${two(mine.hour)}:${two(mine.minute)}`, community: differs && there ? `${two(there.hour)}:${two(there.minute)}` : null };
}
