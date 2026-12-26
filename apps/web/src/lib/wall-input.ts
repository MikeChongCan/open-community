import { dayOf, viewerTimeZone, zonedInstant, zonedParts } from "@terminus/client";

const pad = (n: number) => String(n).padStart(2, "0");

/** A Date as the value of an `<input type="datetime-local">` showing its wall-clock time in a time zone. */
export function toWallInput(d: Date, tz = viewerTimeZone()) {
  const p = zonedParts(d, tz);
  return `${dayOf(d, tz)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** The instant a `datetime-local` value means in a time zone (the host may plan in another zone than their own). */
export function fromWallInput(value: string, tz = viewerTimeZone()) {
  const [date = "", time = "00:00"] = value.split("T");
  const [h, min] = time.split(":").map(Number);
  return zonedInstant(date, h!, min!, tz);
}
