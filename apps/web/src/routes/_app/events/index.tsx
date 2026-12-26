import { createFileRoute } from "@tanstack/react-router";
import { Trans } from "@lingui/react/macro";
import { EventsView, useCanCreateEvent } from "@/components/events";

export const Route = createFileRoute("/_app/events/")({
  // `?view=calendar` opens the month; the list is the default.
  validateSearch: (search: Record<string, unknown>): { view?: "calendar" } => ({ view: search.view === "calendar" ? "calendar" : undefined }),
  component: Events,
});

/** Every event in the spaces I can read (design v0.4 "Events"): what is next, or the calendar. */
function Events() {
  return <EventsView canCreate={useCanCreateEvent()} title={<Trans>Events</Trans>} />;
}
