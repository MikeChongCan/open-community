import { plural, t } from "@lingui/core/macro";

/** Sum of lesson lengths in whole minutes (rounded up), or null when none are known. */
export const totalMinutes = (seconds: number) => (seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : null);

/** A course length in minutes as hours and minutes: "45 min", "2 h", "1 h 5 min" (translated). Call during render. */
export function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const hoursText = plural(hours, { one: "# h", other: "# h" });
  const minutesText = plural(minutes, { one: "# min", other: "# min" });
  if (hours === 0) return minutesText;
  if (minutes === 0) return hoursText;
  return t({ message: `${hoursText} ${minutesText}`, comment: "A course length: hours, then minutes, e.g. 1 h 5 min" });
}
