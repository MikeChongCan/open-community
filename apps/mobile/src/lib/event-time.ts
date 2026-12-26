import type { QueryClient } from "@tanstack/react-query";
import { dayOf, formatClockRange, formatDateTime, isTimeZone, viewerTimeZone, zonedParts } from "@terminus/client";
import type { Me } from "@/lib/types";

const two = (n: number) => String(n).padStart(2, "0");

/** An IANA zone, or the viewer's when it is missing or unknown. */
const zoneOr = (timeZone: string | null | undefined) => (timeZone && isTimeZone(timeZone) ? timeZone : viewerTimeZone());

/** An instant in the app's language, in a zone. */
function formatIn(date: Date, timeZone: string | null | undefined, options: Intl.DateTimeFormatOptions) {
  return formatDateTime(date, { ...options, timeZone: zoneOr(timeZone) });
}
const DAY: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
const CLOCK: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

/** "UTC+8", "UTC-5", "UTC+5:30". */
export function offsetLabel(minutes: number) {
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `UTC${sign}${Math.floor(abs / 60)}${abs % 60 ? `:${two(abs % 60)}` : ""}`;
}

/** "Wed, Oct 29 · 7:00–8:30 PM" for an event in a zone; the end's date is added when it is another day there. */
export function eventWhen(start: Date, end: Date, timeZone: string = viewerTimeZone()) {
  return `${formatIn(start, timeZone, DAY)} · ${timeRange(start, end, timeZone)}`;
}

/**
 * An event's time as the viewer's own line, plus the community's line when the community runs on another UTC offset
 * at that moment; `community` is null when both are the same.
 */
export function eventTimeLines(start: Date, end: Date, me?: Me) {
  const mine = viewerTimeZone();
  const home = me?.community.timezone;
  const mineOffset = zoneOffsetMinutes(start, mine);
  const differs = !!home && zoneOffsetMinutes(start, home) !== mineOffset;
  return {
    mine: eventWhen(start, end, mine),
    mineZone: offsetLabel(mineOffset),
    community: differs ? eventWhen(start, end, home) : null,
    communityZone: differs ? offsetLabel(zoneOffsetMinutes(start, home)) : null,
  };
}

/** The zone's UTC offset in minutes at an instant. */
export function zoneOffsetMinutes(at: Date, timeZone?: string | null) {
  return zonedParts(at, timeZone || viewerTimeZone()).offsetMinutes;
}

/** "7:30–8:30 PM" in a zone (the clients' shared range); the end's date is added when it is another day there. */
export function timeRange(start: Date, end: Date, timeZone: string = viewerTimeZone()) {
  const zone = zoneOr(timeZone);
  if (dayOf(start, zone) === dayOf(end, zone)) return formatClockRange(start, end, zone);
  return `${formatIn(start, zone, CLOCK)}–${formatIn(end, zone, DAY)} ${formatIn(end, zone, CLOCK)}`;
}

/**
 * The time shown on a list row: the viewer's own clock, plus the community's when it runs on another UTC offset at
 * that moment (null when both agree). With `end`, a range.
 */
export function eventRowTime(start: Date, me?: Me, end?: Date) {
  const home = me?.community.timezone;
  const differs = !!home && zoneOffsetMinutes(start, home) !== zoneOffsetMinutes(start);
  const show = (zone: string | null) => (end ? timeRange(start, end, zone ?? viewerTimeZone()) : formatIn(start, zone, CLOCK));
  return { time: show(null), community: differs ? show(home) : null };
}

/** Day number and short month label for an event date tile in the viewer's time zone. */
export function eventDateParts(start: Date) {
  return { day: zonedParts(start).day, month: formatIn(start, null, { month: "short" }) };
}

/** Month section heading ("December 2026") in the viewer's time zone. */
export function eventMonthHeading(start: Date) {
  return formatIn(start, null, { year: "numeric", month: "long" });
}

/**
 * Reports the device's IANA time zone when it differs from the member's cached `me.timezone` and writes the server's
 * effective time zone back into the `me.get` React Query cache.
 *
 * Cancelling in-flight `me.get` queries before `setQueryData` prevents an older refetch from overwriting the fresh zone.
 */
export async function syncMemberTimezone({
  member,
  deviceZone,
  setTimezone,
  queryClient,
  meQueryKey,
  profileQueryKey,
  isCancelled,
}: {
  member: Pick<Me, "id" | "communityId" | "timezone">;
  deviceZone: string | undefined;
  setTimezone: (input: { timezone: string }) => Promise<{ timezone?: string } | null | undefined>;
  queryClient: QueryClient;
  meQueryKey: readonly unknown[];
  profileQueryKey: readonly unknown[];
  isCancelled?: () => boolean;
}): Promise<string | null> {
  if (!deviceZone || member.timezone === deviceZone) return null;
  const res = await setTimezone({ timezone: deviceZone });
  if (isCancelled?.()) return null;
  const effective = res?.timezone || deviceZone;
  if (effective !== member.timezone) {
    await queryClient.cancelQueries({ queryKey: meQueryKey });
    if (isCancelled?.()) return null;
    queryClient.setQueryData<Me>(meQueryKey, (prev) =>
      prev && prev.id === member.id && prev.communityId === member.communityId ? { ...prev, timezone: effective } : prev,
    );
    void queryClient.invalidateQueries({ queryKey: profileQueryKey });
  }
  return effective;
}
