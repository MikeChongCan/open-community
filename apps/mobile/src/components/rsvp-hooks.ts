import { t } from "@lingui/core/macro";
import { addToCalendar } from "@/lib/calendar";
import { client, orpc } from "@/lib/api";
import { confirmAction, notice } from "@/lib/confirm";
import { useOptimistic } from "@/lib/optimistic";
import { rsvpOnJoin, rsvpPatch, type RsvpStatus } from "@/lib/patches";
import type { EventSummary } from "@/lib/types";
import type { SheetAction } from "@/components/ui";

/** The server said no (level, group, join first, ended), as opposed to not being reached. */
const isRefusal = (error: Error) => {
  const status = (error as { status?: number }).status ?? 0;
  return status >= 400 && status < 500;
};

/**
 * Answering an event, on screen at once. Saying yes is one tap. Taking it back asks first when places are limited: on a
 * full event the seat goes to the waitlist. `refused` gets the server's reason.
 */
export function useRsvp(event: Pick<EventSummary, "id" | "capacity" | "full" | "viewer" | "ended"> | undefined, refused: (error: Error) => void) {
  const optimistic = useOptimistic();
  const answer = (to: RsvpStatus) => {
    if (!event) return;
    const eventId = event.id;
    return optimistic<RsvpStatus>({
      key: `rsvp:${eventId}`,
      from: event.viewer.rsvp,
      to,
      roots: [orpc.events.key(), orpc.posts.key(), orpc.feed.key()],
      patch: (status) => rsvpPatch(eventId, status),
      send: async (status) => {
        const reply = await client.events.rsvp({ eventId, status: status === "going" || status === "waitlist" ? "going" : "not_going" });
        // A place was on offer and someone else got it first.
        if (status === "going" && reply.status === "waitlist") notice(t`The last spot was just taken. You're on the waitlist.`);
        return reply;
      },
      outcome: (reply) => (reply as { status: RsvpStatus }).status,
      failed: (error) => (isRefusal(error) ? refused(error) : notice(error.message)),
    });
  };
  const waiting = event?.viewer.rsvp === "waitlist";
  const leave = () => {
    if (!event) return;
    if (event.capacity === null) return answer("not_going");
    confirmAction(
      waiting ? t`Leave the waitlist?` : t`Give up your spot?`,
      waiting ? t`You'd lose your place in line.` : t`This event has a limited number of places.`,
      waiting ? t`Leave waitlist` : t`Cancel RSVP`,
      () => void answer("not_going"),
      t`Keep my spot`,
    );
  };
  // A list row's event has no calendar link; the event itself does.
  const calendar = () =>
    void client.events
      .get({ eventId: event!.id })
      .then(addToCalendar)
      .catch((error: Error) => notice(error.message));
  /** What someone who said yes can do with it. */
  const actions: SheetAction[] = [
    // Hidden when the server would refuse it (`rsvpGate`; absent from a server that does not say).
    { label: waiting ? t`Leave waitlist` : t`Cancel RSVP`, danger: true, icon: "xmark.circle", hidden: !!event?.viewer.rsvpGate, onPress: leave },
    { label: t`Add to calendar`, icon: "calendar.badge.plus", hidden: waiting || !!event?.ended || !!event?.viewer.authorBlocked, onPress: calendar },
  ];
  return { join: () => event && void answer(rsvpOnJoin(event)), leave, actions };
}
