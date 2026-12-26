import { addDays, today, zonedInstant } from "@terminus/client";

/** Tomorrow at 19:30 in the member's zone: where a new event starts until the host picks a time. */
export function defaultEventStart() {
  return zonedInstant(addDays(today(), 1), 19, 30);
}
