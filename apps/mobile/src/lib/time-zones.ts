import { offsetLabel, zoneOffsetMinutes } from "@/lib/event-time";

/** Used where the runtime cannot list zones (Intl.supportedValuesOf is missing): the zones people most often run on. */
const COMMON = [
  "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Tokyo", "Asia/Seoul", "Asia/Singapore", "Asia/Bangkok", "Asia/Kolkata", "Asia/Dubai",
  "Europe/London", "Europe/Paris", "Europe/Berlin", "Europe/Moscow", "Africa/Cairo", "Africa/Johannesburg",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Vancouver", "America/Toronto", "America/Mexico_City", "America/Sao_Paulo",
  "Australia/Sydney", "Australia/Perth", "Pacific/Auckland", "Pacific/Honolulu", "UTC",
];

/** Every IANA zone the runtime knows (always including `extra`), sorted by offset then name. */
export function allTimeZones(extra: (string | null | undefined)[] = []) {
  let zones: string[] = [];
  try {
    zones = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    zones = [];
  }
  const set = new Set([...(zones.length ? zones : COMMON), ...extra.filter((z): z is string => !!z)]);
  const now = new Date();
  return [...set].sort((a, b) => zoneOffsetMinutes(now, a) - zoneOffsetMinutes(now, b) || a.localeCompare(b));
}

/** "Asia/Shanghai" -> "Shanghai · UTC+8" for a row. */
export function zoneLabel(zone: string, at = new Date()) {
  return `${zone.split("/").slice(1).join(" / ").replace(/_/g, " ") || zone} · ${offsetLabel(zoneOffsetMinutes(at, zone))}`;
}
