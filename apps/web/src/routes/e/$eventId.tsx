import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Field } from "@/components/ui/field";
import { useCaptcha } from "@/components/turnstile";
import { createFileRoute } from "@tanstack/react-router";
import { CalendarDays, MapPin, Video } from "lucide-react";
import { useState } from "react";
import { errorMessage, intlTag } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { eventWhen } from "@/lib/events";
import { inputClass } from "@/components/ui/input";

export const Route = createFileRoute("/e/$eventId")({
  component: PublicEventPage,
  validateSearch: (search: Record<string, unknown>) => ({ cancel: typeof search.cancel === "string" ? search.cancel : undefined }),
});

type PublicEvent = {
  id: string;
  communityName: string;
  title: string;
  description: string;
  coverUrl: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  location: { type: "in_person" | "online" | "tbd"; address: string | null };
  hosts: string[];
  capacity: number | null;
  goingCount: number;
  full: boolean;
  ended: boolean;
};


/**
 * The public RSVP page of a free event whose hosts turned public RSVP on: visitors leave a name and an email
 * (no account). The meeting link comes by email once they have a seat; `?cancel=` is the cancel link from it.
 */
function PublicEventPage() {
  const { eventId } = Route.useParams();
  const { cancel } = Route.useSearch();
  const { t } = useLingui();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const event = useQuery({
    queryKey: ["public-event", eventId],
    retry: false,
    queryFn: async (): Promise<PublicEvent> => {
      const res = await fetch(`/api/public/events/${encodeURIComponent(eventId)}`);
      if (!res.ok) throw new Error(t`Event not found`);
      return res.json();
    },
  });
  const { captcha, captchaHeaders } = useCaptcha();
  const rsvp = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/public/events/${encodeURIComponent(eventId)}/rsvp`, { method: "POST", headers: { "content-type": "application/json", ...(await captchaHeaders()) }, body: JSON.stringify({ name, email }) });
      const body = (await res.json()) as { status?: "going" | "waitlist"; code?: string; message?: string; data?: { reason?: string } };
      if (!res.ok) {
        if (body.code === "CAPTCHA_FAILED") throw new Error(t`We couldn't check that you are human. Reload the page and try again.`);
        if (res.status === 429) throw new Error(t`Too many attempts. Please try again later.`);
        throw new Error(res.status === 400 && !body.data?.reason ? t`Enter your name and a valid email.` : errorMessage(body, t`Couldn't register`));
      }
      return body.status!;
    },
  });
  const cancelRsvp = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/public/event-guests/${encodeURIComponent(cancel!)}/cancel`, { method: "POST" });
      if (!res.ok) throw new Error(t`This cancel link is not valid`);
    },
  });
  if (event.isError) {
    return (
      <div className="mx-auto mt-24 max-w-xl space-y-2 p-6 text-center">
        <h1 className="font-heading text-title">
          <Trans>We couldn't find this event</Trans>
        </h1>
        <p className="text-sm text-muted-foreground">
          <Trans>The event may have been canceled, or it is not open for public registration.</Trans>
        </p>
      </div>
    );
  }
  const e = event.data;
  if (!e) return null;
  const when = { startsAt: new Date(e.startsAt), endsAt: new Date(e.endsAt) };
  const hosts = new Intl.ListFormat(intlTag(), { type: "conjunction" }).format(e.hosts);
  const address = e.location.address;
  const going = e.goingCount;
  const spotsLeft = e.capacity === null ? 0 : e.capacity - going;
  return (
    <div className="mx-auto max-w-xl space-y-6 p-6 pt-12">
      <p className="text-sm text-muted-foreground">{e.communityName}</p>
      {e.coverUrl && <img src={e.coverUrl} alt="" className="aspect-video w-full rounded-xl border object-cover" />}
      <div className="space-y-2">
        <p className="text-sm font-medium">{eventWhen(when)}</p>
        <h1 className="font-heading text-title-lg">{e.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {e.hosts.length > 0 && (
            <span>
              <Trans>Hosted by {hosts}</Trans>
            </span>
          )}
          <span className="flex min-w-0 items-center gap-1">
            {e.location.type === "online" ? <Video className="size-4 shrink-0" /> : e.location.type === "in_person" ? <MapPin className="size-4 shrink-0" /> : <CalendarDays className="size-4 shrink-0" />}
            {e.location.type === "online" ? (
              <Trans>Online (the link is emailed once you register)</Trans>
            ) : e.location.type === "in_person" ? (
              (address ?? <Trans>In person</Trans>)
            ) : (
              <Trans>Location to be announced</Trans>
            )}
          </span>
        </p>
      </div>
      {cancel ? (
        <div className="space-y-3 rounded-xl border p-5">
          {cancelRsvp.isSuccess ? (
            <p className="text-sm">
              <Trans>Your registration is canceled.</Trans>
            </p>
          ) : (
            <>
              <p className="text-sm">
                <Trans>Cancel your registration? Your spot goes to the next person on the waitlist.</Trans>
              </p>
              {cancelRsvp.error && <p className="text-sm text-destructive">{cancelRsvp.error.message}</p>}
              <Button variant="destructive" disabled={cancelRsvp.isPending} onClick={() => cancelRsvp.mutate()}>
                <Trans>Cancel registration</Trans>
              </Button>
            </>
          )}
        </div>
      ) : e.ended ? (
        <p className="text-sm text-muted-foreground">
          <Trans>This event has ended.</Trans>
        </p>
      ) : rsvp.isSuccess ? (
        <div className="rounded-xl border p-5 text-sm">
          {rsvp.data === "going" ? (
            <Trans>You are registered! We sent a confirmation email with the event details and a cancel link.</Trans>
          ) : (
            <Trans>The event is full, so you are on the waitlist. When someone cancels, people move up in order and we email you.</Trans>
          )}
        </div>
      ) : (
        <form
          className="space-y-3 rounded-xl border p-5"
          onSubmit={(ev) => {
            ev.preventDefault();
            rsvp.mutate();
          }}
        >
          <p className="text-sm text-muted-foreground">
            <Plural value={going} one="# person registered" other="# people registered" />
            {e.capacity !== null && (
              <>
                {" · "}
                {e.full ? <Trans>Full, you can join the waitlist</Trans> : <Plural value={spotsLeft} one="# spot left" other="# spots left" />}
              </>
            )}
          </p>
          <Field label={t`Your name`}>
            <input className={inputClass} autoComplete="name" value={name} onChange={(x) => setName(x.target.value)} maxLength={100} required />
          </Field>
          <Field label={t`Email (for the confirmation and reminders)`}>
            <input className={inputClass} type="email" autoComplete="email" value={email} onChange={(x) => setEmail(x.target.value)} maxLength={255} required />
          </Field>
          {rsvp.error && <p className="text-sm text-destructive">{rsvp.error.message}</p>}
          {captcha}
          <Button type="submit" disabled={rsvp.isPending}>
            {e.full ? <Trans>Join the waitlist</Trans> : <Trans>Register</Trans>}
          </Button>
        </form>
      )}
      {e.description && <div className="text-body whitespace-pre-line">{e.description}</div>}
    </div>
  );
}
