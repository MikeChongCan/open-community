import { Linking } from "react-native";
import { baseUrl } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { t } from "@lingui/core/macro";

/**
 * "Add to calendar". iOS opens the event's .ics as a `webcal:` URL so Apple Calendar offers to subscribe; Android opens the
 * .ics itself, which the calendar app handles. The link carries the member's secret calendar token (no session needed);
 * without one (agents) the Google Calendar link is the fallback.
 */
export async function addToCalendar(event: { calendarPath: string | null; googleCalendarUrl: string }) {
  const target = event.calendarPath ? `${baseUrl}${event.calendarPath}` : event.googleCalendarUrl;
  const url = event.calendarPath && process.env.EXPO_OS === "ios" ? target.replace(/^https?:/, "webcal:") : target;
  try {
    await Linking.openURL(url);
  } catch {
    // webcal: has no handler (no Calendar app): the https link still downloads the file.
    await Linking.openURL(target).catch(() => notice(t`Couldn't open your calendar. Try again later.`));
  }
}
