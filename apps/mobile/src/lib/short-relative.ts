import { i18n } from "@lingui/core";
import { formatDate, zonedParts } from "@terminus/client";

/**
 * Compact relative timestamp for feed & space post meta lines ("now", "5m", "3h", "1d", "2d", then "Dec 4").
 * Avoids long words like "yesterday" that truncate mid-word on narrow phones.
 */
export function formatShortRelative(input: Date | string, now: Date = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  const diffMs = Math.max(0, now.getTime() - date.getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return i18n._(/* i18n */ { id: "now" });
  if (mins < 60) return i18n._(/* i18n */ { id: "{mins}m", values: { mins }, comment: "Minutes ago, as short as the language has it" });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return i18n._(/* i18n */ { id: "{hours}h", values: { hours }, comment: "Hours ago, as short as the language has it" });
  const days = Math.floor(hours / 24);
  if (days < 7) return i18n._(/* i18n */ { id: "{days}d", values: { days }, comment: "Days ago, as short as the language has it" });
  if (zonedParts(date).year === zonedParts(now).year) {
    return formatDate(date, { month: "short", day: "numeric" });
  }
  return formatDate(date, { month: "short", day: "numeric", year: "numeric" });
}

/** The month a member joined, "April", with the year once it is not this one: both in the viewer's own time zone. */
export function joinedMonth(at: Date, now: Date = new Date()): string {
  return formatDate(at, zonedParts(at).year === zonedParts(now).year ? { month: "long" } : { year: "numeric", month: "long" });
}
