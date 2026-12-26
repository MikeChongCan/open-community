import { i18n } from "@lingui/core";
import type { QueryKey } from "@tanstack/react-query";

/**
 * The time zone every date and time is shown in, on web and mobile: the member's saved zone (`me.timezone`: the one
 * they picked, or the one their device last reported), else this device's. Like the language, it is a setting of the
 * whole app: formatters read it, and each app keeps it current with one call to `followSavedTimeZone`.
 */

/** The device's IANA zone, when the engine knows it. */
export const deviceTimeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
};

const partFormats = new Map<string, Intl.DateTimeFormat>();
/** Throws RangeError for a zone the engine does not know. */
function partFormat(timeZone: string) {
  let format = partFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    partFormats.set(timeZone, format);
  }
  return format;
}

export const isTimeZone = (timeZone: string) => {
  try {
    partFormat(timeZone);
    return true;
  } catch {
    return false;
  }
};

let saved: string | null = null;

/** The zone to show dates and times in. */
export const viewerTimeZone = (): string => saved ?? deviceTimeZone() ?? "UTC";

/** Sets the member's saved zone; null, or a zone this engine does not know, follows the device. */
export function setSavedTimeZone(zone: string | null | undefined) {
  const before = viewerTimeZone();
  saved = zone && isTimeZone(zone) ? zone : null;
  // The same redraw a change of language causes: every screen that formats text renders again and keeps its state.
  if (viewerTimeZone() !== before && i18n.locale) i18n.activate(i18n.locale);
}

/** What this needs of a TanStack `QueryClient`. */
type QueryStore = { getQueryData(key: QueryKey): unknown; getQueryCache(): { subscribe(listener: () => void): () => void } };

/** Keeps the saved zone equal to `me.timezone` in the query cache: signing in, switching community, saving, signing out. */
export function followSavedTimeZone(queryClient: QueryStore, meQueryKey: QueryKey) {
  const read = () => setSavedTimeZone((queryClient.getQueryData(meQueryKey) as { timezone?: string | null } | undefined)?.timezone);
  read();
  return queryClient.getQueryCache().subscribe(read);
}

/** The wall clock and calendar of an instant in a zone. `weekday` is 0 (Sunday) to 6; the offset is from UTC. */
export function zonedParts(instant: Date, timeZone = viewerTimeZone()) {
  const parts = partFormat(isTimeZone(timeZone) ? timeZone : viewerTimeZone()).formatToParts(instant);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const [year, month, day, hour, minute, second] = [n("year"), n("month"), n("day"), n("hour") % 24, n("minute"), n("second")];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  return { year, month, day, hour, minute, weekday: new Date(wall).getUTCDay(), offsetMinutes: Math.round((wall - Math.floor(instant.getTime() / 1000) * 1000) / 60_000) };
}

const DAY_MS = 86_400_000;

/**
 * The instant at which the clock in a zone reads `hour:minute` on the calendar date `day` ("YYYY-MM-DD"). A time the
 * clock skips (spring forward) lands that much later; a time it shows twice (autumn) means the first. An unreadable
 * date gives an invalid Date.
 */
export function zonedInstant(day: string, hour: number, minute: number, timeZone = viewerTimeZone()) {
  const [y, m, d] = day.split("-").map(Number);
  const wall = Date.UTC(y!, m! - 1, d, hour, minute);
  if (Number.isNaN(wall)) return new Date(Number.NaN);
  const zone = isTimeZone(timeZone) ? timeZone : viewerTimeZone();
  const offset = (at: number) => zonedParts(new Date(at), zone).offsetMinutes * 60_000;
  // The offsets in force a day before and after: the only two this wall time can have.
  const candidates = [wall - offset(wall - DAY_MS), wall - offset(wall + DAY_MS)];
  const exact = candidates.filter((at) => at + offset(at) === wall);
  return new Date(exact.length ? Math.min(...exact) : Math.max(...candidates));
}
