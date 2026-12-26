import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, CalendarDays, CalendarPlus, Check, ChevronDown, Link2, MapPin, MoreHorizontal, PlayCircle, Radio, Repeat, Users, Video } from "lucide-react";
import { useState } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";
import { intlLocale, joinSentences } from "@terminus/i18n";
import { useLocale } from "@/lib/i18n";
import { ActorAvatar } from "@/components/actor";
import { RichText } from "@/components/rich-text";
import { Comments } from "@/components/comments";
import { DetailState } from "@/components/detail-state";
import { EventFormDialog, MissingEvent, useRsvp } from "@/components/events";
import { AgentBadge } from "@/components/actor";
import { SaveButton } from "@/components/saved";
import { RestrictedAction } from "@/components/restricted-action";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { client, errorCode, orpc, isMissing } from "@/lib/api";
import type { LiveRoom } from "@/lib/live";
import { downloadFile, eventParts, eventWhen, webcalUrl, locationLabel, offsetLabel, ruleLabel, RSVP_LABELS, type EventDetail, type Recurrence } from "@/lib/events";
import { PageSkeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { Menu, MenuItem } from "@/components/ui/menu";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/events/$eventId")({ component: EventPage });

/**
 * An event. The question the page answers is "am I going?": date, place, RSVP and who else is coming sit in one card,
 * beside the story from lg and above it on smaller screens. Calendar exports appear once the answer is yes.
 */
function EventPage() {
  const { t } = useLingui();
  const locale = useLocale();
  const { eventId } = Route.useParams();
  const navigate = useNavigate();
  const event = useQuery({ ...orpc.events.get.queryOptions({ input: { eventId } }), retry: false });
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [attendeesOpen, setAttendeesOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const me = useQuery(orpc.me.get.queryOptions());
  if (event.isError && errorCode(event.error) === "FORBIDDEN") {
    return (
      <DetailState kind="event">
        <RestrictedAction
          title={t`This event is in a private space`}
          reason={t`Join this space to view the event and RSVP.`}
          blocked={t`View event`}
          action={{ label: t`Browse spaces`, onClick: () => void navigate({ to: "/spaces" }) }}
        />
      </DetailState>
    );
  }
  if (isMissing(event.error)) return <DetailState kind="event"><MissingEvent eventId={eventId} /></DetailState>;
  if (!event.data) return <DetailState kind="event"><QueryState query={event} skeleton={<PageSkeleton />} /></DetailState>;
  const e = event.data;
  const share = () => {
    navigator.clipboard?.writeText(e.publicRsvp ? `${window.location.origin}/e/${e.id}` : window.location.href);
    setCopied(true);
    toast({ message: t`Link copied` });
  };
  const rule = e.series?.rule as Recurrence | undefined;
  const agentSenders = e.reminders?.flatMap((r) => (r.sender?.kind === "agent" ? [r.sender] : [])) ?? [];
  const list = (items: string[]) => new Intl.ListFormat(intlLocale(locale), { style: "long", type: "conjunction" }).format(items);
  const reminderText = (e.reminders ?? [])
    .map((r) => {
      const offset = offsetLabel(r);
      return r.audience === "going" ? t`${offset}: remind people who are going` : r.audience === "not_going" ? t`${offset}: remind people who aren't going` : t`${offset}: remind everyone invited`;
    })
    .join("; ");
  const agentNames = list([...new Set(agentSenders.map((sender) => sender.displayName))]);
  const going = e.goingCount;
  const left = e.capacity !== null ? e.capacity - e.goingCount : 0;
  const waitlist = e.waitlistCount;
  const shareLabel = e.publicRsvp ? t`Copy public RSVP link` : t`Share`;
  // From lg the cover, when there is one, takes the row above the title in the left column.
  const row = e.coverUrl ? { title: "lg:row-start-3", body: "lg:row-start-4" } : { title: "lg:row-start-2", body: "lg:row-start-3" };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-5 lg:grid-cols-[minmax(0,680px)_320px] lg:grid-rows-[auto_auto_auto_1fr] lg:justify-center">
      <div className="flex min-w-0 items-center gap-2 lg:col-span-2">
        <Link to="/spaces/$spaceId" params={{ spaceId: e.spaceId }} className="inline-flex min-h-11 min-w-0 flex-1 shell:min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:underline">
          <ArrowLeft className="size-4 shrink-0" /> <span className="truncate">{e.spaceEmoji} {e.spaceName}</span>
        </Link>
        <div className="flex shrink-0 items-center">
          <Button variant="ghost" size="icon" aria-label={shareLabel} onClick={share}>
            {copied ? <Check /> : <Link2 />}
          </Button>
          <SaveButton kind="event" id={e.id} bookmarked={e.bookmarked} />
          {e.viewer.canManage && (
            <Menu label={t`Manage event`} trigger={<MoreHorizontal className="size-4" />}>
              <MenuItem onClick={() => setEditing(true)}>
                <Trans>Edit</Trans>
              </MenuItem>
              <MenuItem danger onClick={() => setCancelling(true)}>
                <Trans>Cancel event</Trans>
              </MenuItem>
            </Menu>
          )}
        </div>
      </div>

      <header className={cn("min-w-0 space-y-3 lg:col-start-1", row.title)}>
        <h1 className="font-sans text-title-lg font-semibold text-balance wrap-anywhere">{e.title}</h1>
        {e.status !== "published" && <p className="rounded-xl bg-muted px-4 py-2 text-sm text-muted-foreground">{e.status === "draft" ? <Trans>Draft: invitations go out once it's published.</Trans> : e.status === "scheduled" ? <Trans>Scheduled: invitations go out when it's published.</Trans> : <Trans>Awaiting review.</Trans>}</p>}
      </header>

      <aside aria-label={t`RSVP`} className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 sm:p-5 lg:sticky lg:top-20 lg:col-start-2 lg:row-start-2 lg:row-span-3 lg:self-start">
        <div className="space-y-2.5 text-sm">
          <div className="flex gap-2.5">
            <CalendarDays className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <EventTimes event={e} communityZone={me.data?.community.timezone ?? null} />
          </div>
          {rule && (
            <div className="flex gap-2.5">
              <Repeat className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0">{ruleLabel(rule)}</span>
            </div>
          )}
          <div className="flex gap-2.5">
            {e.location.type === "online" ? <Video className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /> : <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
            {e.location.url ? (
              <a href={e.location.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-accent-foreground hover:underline">
                {e.location.url}
              </a>
            ) : (
              <span className="min-w-0 wrap-anywhere">{locationLabel(e)}</span>
            )}
          </div>
        </div>

        {e.ended && e.recordingUrl ? (
          <a href={e.recordingUrl} target="_blank" rel="noreferrer" className={buttonVariants({ size: "lg", className: "w-full" })}>
            <PlayCircle className="size-4" /> <Trans>Watch recording</Trans>
          </a>
        ) : (
          <RsvpBox event={e} />
        )}

        <button type="button" className="-mx-2 flex min-h-11 w-[calc(100%+1rem)] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setAttendeesOpen(true)}>
          {e.attendeesPreview.length > 0 ? (
            <span className="flex shrink-0 -space-x-2">
              {e.attendeesPreview.slice(0, 5).map((a) => (
                <span key={a.id} className="flex rounded-full ring-2 ring-card">
                  <ActorAvatar actor={a} size={28} />
                </span>
              ))}
            </span>
          ) : (
            <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="min-w-0 text-sm">
            <Plural value={going} one="# going" other="# going" />
            {e.capacity !== null && (e.full ? <> · <Trans>Full</Trans></> : <> · <Plural value={left} one="# spot left" other="# spots left" /></>)}
            {waitlist > 0 && <> · <Plural value={waitlist} one="# on the waitlist" other="# on the waitlist" /></>}
          </span>
        </button>

        {(e.viewer.rsvp === "going" || e.hosts.some((h) => h.id === me.data?.id)) && !e.ended && <CalendarMenu event={e} />}
        {e.status === "published" && <LiveEntry eventId={e.id} />}
      </aside>

      {e.coverUrl && <img src={e.coverUrl} alt="" className="aspect-video max-h-[340px] w-full rounded-xl border object-cover lg:col-start-1 lg:row-start-2" />}

      <div className={cn("min-w-0 space-y-6 lg:col-start-1", row.body)}>
        {e.hosts.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
            <Trans>Hosted by</Trans>
            {e.hosts.map((h) => (
              <Link key={h.id} to="/members/$actorId" params={{ actorId: h.id }} className="flex min-w-0 items-center gap-1.5 font-medium text-foreground hover:underline">
                <ActorAvatar actor={h} size={28} />
                <span className="min-w-0 wrap-anywhere">{h.displayName}</span>
                {h.kind === "agent" && <AgentBadge />}
              </Link>
            ))}
          </div>
        )}
        {e.post.bodyText && <RichText doc={e.post.body} />}
        {/* Who sends reminders and recaps (agents are named, "Sent by X"). */}
        {e.reminders && e.reminders.length > 0 && (
          <p className="text-meta text-muted-foreground">
            {reminderText}.
            {agentSenders.length > 0 && <> <Trans>Reminders from {agentNames} are labeled "Sent by X". You can view and change them in Edit.</Trans></>}
          </p>
        )}
        {e.status === "published" && <Comments postId={e.id} spaceId={e.spaceId} disabled={e.post.commentsClosed || e.post.commentsHidden} />}
      </div>
      {editing && <EventFormDialog open onOpenChange={setEditing} event={e} />}
      {cancelling && <CancelDialog event={e} onOpenChange={setCancelling} />}
      {attendeesOpen && <AttendeesDialog eventId={e.id} canManage={e.viewer.canManage} onOpenChange={setAttendeesOpen} />}
    </div>
  );
}

/** The three ways into a personal calendar, behind one button; shown to people who are going and to the hosts. */
function CalendarMenu({ event: e }: { event: EventDetail }) {
  const { t } = useLingui();
  const download = async () => {
    const file = await client.events.ics({ eventId: e.id });
    downloadFile(file.filename, file.content);
  };
  return (
    <Menu
      label={t`Add to calendar`}
      align="start"
      triggerClassName={buttonVariants({ variant: "outline", className: "w-full" })}
      trigger={
        <>
          <CalendarPlus /> <span className="truncate"><Trans>Add to calendar</Trans></span> <ChevronDown />
        </>
      }
    >
      {e.calendarPath && (
        <MenuItem onClick={() => window.location.assign(webcalUrl(e.calendarPath)!)}>
          <Trans>Open in calendar app</Trans>
        </MenuItem>
      )}
      <MenuItem onClick={download}>
        <Trans>Download .ics</Trans>
      </MenuItem>
      <MenuItem onClick={() => window.open(e.googleCalendarUrl, "_blank", "noreferrer")}>
        <Trans>Add to Google Calendar</Trans>
      </MenuItem>
    </Menu>
  );
}

/** When the event is: the community's time and the viewer's own, when the two zones differ. */
function EventTimes({ event: e, communityZone }: { event: EventDetail; communityZone: string | null }) {
  const communityTime = communityZone ? eventWhen(e, { timeZone: communityZone }) : "";
  const yourTime = eventWhen(e);
  const differs = !!communityZone && communityTime !== yourTime;
  if (!differs) {
    const { day, range, zone } = eventParts(e);
    return (
      <div className="min-w-0">
        <p className="text-body font-semibold">{day}</p>
        <p className="text-muted-foreground">
          {range} ({zone})
        </p>
      </div>
    );
  }
  return (
    <div className="min-w-0 space-y-1.5 font-semibold">
      <p><Trans>Community time: {communityTime}</Trans></p>
      <p><Trans>Your time: {yourTime}</Trans></p>
    </div>
  );
}

/** The event's live room: hosts start and end it here; while it is live, everyone who can see the event can enter. */
function LiveEntry({ eventId }: { eventId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const live = useQuery({ ...orpc.live.get.queryOptions({ input: { eventId } }), refetchInterval: 30_000 });
  const onSuccess = (room: LiveRoom) => queryClient.setQueryData(orpc.live.get.queryKey({ input: { eventId } }), room);
  const start = useMutation(orpc.live.start.mutationOptions({ onSuccess: (room) => (onSuccess(room), navigate({ to: "/events/$eventId/live", params: { eventId }, search: { enter: true } })) }));
  const end = useMutation(orpc.live.end.mutationOptions({ onSuccess }));
  const room = live.data;
  if (!room || (room.state !== "live" && !room.canHost)) return null;
  const max = room.maxParticipants;
  const online = room.participants.length;
  if (room.state !== "live") {
    return (
      <div className="space-y-2 border-t pt-4">
        <p className="text-meta text-muted-foreground"><Trans>Host a small live video session here, with up to {max} people at once.</Trans></p>
        <Button variant="outline" size="sm" className="w-full" disabled={start.isPending} onClick={() => start.mutate({ eventId })}>
          <Radio /> <Trans>Start live</Trans>
        </Button>
      </div>
    );
  }
  return (
    <div className="order-first space-y-2.5 rounded-xl border border-destructive/40 bg-destructive/5 p-3">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-destructive">
        <Radio className="size-4 shrink-0" /> <Trans>Live · {online} online</Trans>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" className="flex-1" onClick={() => navigate({ to: "/events/$eventId/live", params: { eventId }, search: { enter: true } })}>
          {room.canHost ? <Trans>Enter live</Trans> : <Trans>Join live</Trans>}
        </Button>
        {room.canHost && (
          <Button variant="outline" size="sm" disabled={end.isPending} onClick={() => end.mutate({ eventId })}>
            <Trans>End live</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

/** A restricted action inside the RSVP card: the card is its box already. */
const EMBEDDED = "border-0 p-0";

/**
 * RSVP: going / not going, the waitlist when full, or a restricted action saying why the viewer cannot RSVP
 * (design §5.1: lock, one line of reason, the blocked button, one way forward).
 */
function RsvpBox({ event: e }: { event: EventDetail }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const rsvp = useRsvp(e);
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const gate = e.rsvpGate;
  const mine = e.viewer.rsvp;
  if (gate?.code === "ended") return <p className="text-sm text-muted-foreground">{mine === "going" ? <Trans>This event has ended. You attended it.</Trans> : <Trans>This event has ended.</Trans>}</p>;
  if (gate?.code === "join_space") {
    const space = e.spaceName;
    return <RestrictedAction className={EMBEDDED} title={t`Join the space to RSVP`} reason={t`Join "${space}", the space this event is in, to RSVP and get reminders.`} blocked={t`RSVP`} action={{ label: t`Join space`, onClick: () => join.mutate({ spaceId: e.spaceId }), disabled: join.isPending }} />;
  }
  if (gate?.code === "restricted") {
    const cta = gate.accessGroups?.length ? { label: t`View my access`, onClick: () => navigate({ to: "/access", search: { actorId: undefined } }) } : { label: t`See how to level up`, onClick: () => navigate({ to: "/leaderboard" }) };
    const minLevel = gate.minLevel;
    const current = gate.level ?? 1;
    const level = minLevel ? t`RSVP unlocks at level ${minLevel}. You're at level ${current}.` : "";
    return <RestrictedAction className={EMBEDDED} title={t`RSVP is restricted for this event`} reason={joinSentences(i18n.locale, [gate.reason, level])} blocked={t`RSVP`} action={cta} />;
  }
  if (gate) return null;
  if (e.full && mine !== "going" && mine !== "waitlist") {
    // A full event has a limit.
    const capacity = e.capacity!;
    return (
      <RestrictedAction
        className={EMBEDDED}
        title={t({ message: "Full", context: "event capacity" })}
        reason={plural(capacity, {
          one: "The only spot is taken. Join the waitlist and, when they cancel, you'll be moved in automatically in order and notified.",
          other: "All # spots are taken. Join the waitlist and, when someone cancels, you'll be moved in automatically in order and notified.",
        })}
        blocked={t`RSVP`}
        action={{ label: t`Join waitlist`, onClick: () => rsvp.mutate({ eventId: e.id, status: "going" }), disabled: rsvp.isPending }}
      />
    );
  }
  const notGoing = () => rsvp.mutate({ eventId: e.id, status: "not_going" });
  const quiet = "h-auto min-h-8 w-full py-1 whitespace-normal text-muted-foreground";
  return (
    <div className="space-y-2">
      {mine === "going" ? (
        <>
          <p className="flex min-h-10 items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 text-center text-sm font-semibold text-accent-foreground">
            <Check className="size-4 shrink-0" aria-hidden /> <Trans>You're going</Trans>
          </p>
          <Button variant="ghost" size="sm" className={quiet} disabled={rsvp.isPending} onClick={notGoing}>
            <Trans>Cancel RSVP</Trans>
          </Button>
        </>
      ) : mine === "waitlist" ? (
        <>
          <p className="rounded-md bg-muted px-3 py-2 text-sm"><Trans>You're on the waitlist. You'll be moved in automatically when a spot opens.</Trans></p>
          <Button variant="ghost" size="sm" className={quiet} disabled={rsvp.isPending} onClick={notGoing}>
            <Trans>Leave waitlist</Trans>
          </Button>
        </>
      ) : (
        <>
          {mine === "not_going" ? (
            <p className="text-meta text-muted-foreground"><Trans>You chose not to go.</Trans></p>
          ) : (
            e.viewer.invited && <p className="text-meta text-muted-foreground"><Trans>You're invited.</Trans></p>
          )}
          <Button size="lg" className="w-full" disabled={rsvp.isPending} onClick={() => rsvp.mutate({ eventId: e.id, status: "going" })}>
            <Trans>RSVP</Trans>
          </Button>
          {/* Declining is an answer to an invitation; without one there is nothing to decline. */}
          {e.viewer.invited && mine !== "not_going" && (
            <Button variant="ghost" size="sm" className={quiet} disabled={rsvp.isPending} onClick={notGoing}>
              <Trans>Not going</Trans>
            </Button>
          )}
        </>
      )}
      {rsvp.error && <p className="text-sm text-destructive">{rsvp.error.message}</p>}
    </div>
  );
}

function AttendeesDialog({ eventId, canManage, onOpenChange }: { eventId: string; canManage: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const list = useQuery(orpc.events.attendees.queryOptions({ input: { eventId } }));
  const groups = (["going", "waitlist", "not_going"] as const).map((status) => ({
    status,
    members: list.data?.items.filter((i) => i.status === status) ?? [],
    guests: list.data?.guests.filter((g) => g.status === status) ?? [],
  }));
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Attendees`} className="w-[32rem] max-w-full">
      {groups.map((g) =>
        g.members.length + g.guests.length === 0 ? null : (
          <section key={g.status} className="space-y-2">
            <h3 className="text-sm font-semibold">
              {RSVP_LABELS[g.status]} · {g.members.length + g.guests.length}
            </h3>
            {g.members.map((m) => (
              <Link key={m.actor.id} to="/members/$actorId" params={{ actorId: m.actor.id }} className="flex flex-wrap items-center gap-2 text-sm hover:underline">
                <ActorAvatar actor={m.actor} size={28} />
                {m.actor.displayName}
                {m.actor.kind === "agent" && <AgentBadge />}
                {m.auto && <span className="text-meta text-muted-foreground"><Trans>Auto RSVP</Trans></span>}
              </Link>
            ))}
            {g.guests.map((guest) => (
              <p key={guest.id} className="flex flex-wrap items-center gap-2 text-sm">
                <ActorAvatar actor={{ displayName: guest.name, kind: "human", avatarUrl: null }} size={28} />
                {guest.name}
                <span className="text-meta text-muted-foreground"><Trans>Guest</Trans>{canManage && guest.email ? ` · ${guest.email}` : ""}</span>
              </p>
            ))}
          </section>
        ),
      )}
      {list.data && list.data.items.length + list.data.guests.length === 0 && <p className="text-sm text-muted-foreground"><Trans>No one has RSVPed yet.</Trans></p>}
    </Dialog>
  );
}

function CancelDialog({ event, onOpenChange }: { event: EventDetail; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { t } = useLingui();
  const [scope, setScope] = useState<"this" | "following">("this");
  const remove = useMutation(
    orpc.events.delete.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries();
        navigate({ to: "/spaces/$spaceId", params: { spaceId: event.spaceId } });
      },
    }),
  );
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Cancel event`} description={t`People who are going or on the waitlist will be notified (guests get an email).`}>
      {event.series && (
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={scope === "this"} onChange={() => setScope("this")} /> <Trans>This event only</Trans>
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={scope === "following"} onChange={() => setScope("following")} /> <Trans>This and following events</Trans>
          </label>
        </div>
      )}
      {remove.error && <p className="text-sm text-destructive">{remove.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Back</Trans>
        </Button>
        <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate({ eventId: event.id, scope })}>
          <Trans>Cancel event</Trans>
        </Button>
      </div>
    </Dialog>
  );
}
