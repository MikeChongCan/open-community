import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { errorMessage } from "@terminus/client";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ArrowLeft, Mic, MicOff, MonitorUp, PhoneOff, PictureInPicture2, Radio, Video, VideoOff, Volume2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { PageSkeleton, QueryState } from "@/components/ui/states";
import { client, orpc } from "@/lib/api";
import { openLiveSession, type LiveRoom, type LiveRoomSession } from "@/lib/live";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/events/$eventId_/live")({
  component: LivePage,
  validateSearch: (search: Record<string, unknown>): { enter?: true } => (search.enter === true ? { enter: true } : {}),
});

const ROLE_LABEL = { host: msg`Host`, guest: msg`Guest`, viewer: msg`Viewer` } as const;

/** An event's live room: the host's and the guest's video, who is watching, and the host's controls. */
function LivePage() {
  const { t } = useLingui();
  const { eventId } = Route.useParams();
  const { enter: entering } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const live = useQuery({ ...orpc.live.get.queryOptions({ input: { eventId } }), refetchInterval: (q) => (q.state.data?.state === "live" ? false : 15_000) });
  const event = useQuery(orpc.events.get.queryOptions({ input: { eventId } }));
  const [session, setSession] = useState<LiveRoomSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  useSyncExternalStore(session?.subscribe ?? noop, () => session?.version ?? 0);
  useEffect(() => () => session?.close(), [session]);
  useEffect(() => {
    const leave = () => {
      if (session?.room.roomId) navigator.sendBeacon?.(`/api/v1/live/${session.room.roomId}/leave`);
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [session]);

  const refresh = (room: LiveRoom) => queryClient.setQueryData(orpc.live.get.queryKey({ input: { eventId } }), room);
  const enter = async (roomId: string) => {
    setError(null);
    try {
      const room = await client.live.join({ roomId });
      refresh(room);
      const next = await openLiveSession(room);
      setSession(next);
      await next.start();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const start = useMutation(
    orpc.live.start.mutationOptions({
      onSuccess: (room) => {
        refresh(room);
        if (room.roomId) void enter(room.roomId);
      },
      onError: (e) => setError(errorMessage(e)),
    }),
  );
  const end = useMutation(
    orpc.live.end.mutationOptions({
      onSuccess: (room) => {
        session?.close();
        setSession(null);
        refresh(room);
      },
    }),
  );

  const roomId = live.data?.state === "live" ? live.data.roomId : null;
  const entered = useRef(false);
  useEffect(() => {
    if (!entering || !roomId || entered.current) return;
    entered.current = true;
    void navigate({ search: {}, replace: true });
    void enter(roomId);
  }, [entering, roomId]);

  if (!live.data) return <QueryState query={live} skeleton={<PageSkeleton />} />;
  const room = session?.room ?? live.data;
  const joined = !!session && !!room.me && room.state === "live";
  const title = event.data?.title ?? t`Event`;
  const count = room.participants.length;
  const max = room.maxParticipants;
  const hostName = room.host?.displayName;

  return (
    <div className="space-y-5">
      <Link to="/events/$eventId" params={{ eventId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {title}
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="min-w-0 break-words font-sans font-semibold text-title-lg">{title}</h1>
        {room.state === "live" ? (
          <Badge className="bg-destructive text-destructive-foreground">
            <Radio className="size-3" /> <Trans>Live · {count}/{max} people</Trans>
          </Badge>
        ) : (
          <Badge>{room.state === "ended" ? <Trans>Live ended</Trans> : <Trans>Not live yet</Trans>}</Badge>
        )}
        {room.canHost && room.state === "live" && (
          <Button variant="destructive" size="sm" className="ml-auto" disabled={end.isPending} onClick={() => end.mutate({ eventId })}>
            <Trans>End live</Trans>
          </Button>
        )}
      </div>
      {error && <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</p>}
      {session?.error && <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm text-destructive">{session.error}</p>}
      {session?.transport === "livekit" && !session.closed && session.connection !== "connected" && !session.error && (
        <p className="rounded-xl bg-muted px-4 py-2 text-sm text-muted-foreground" data-live-connection={session.connection}>
          {session.connection === "connecting" ? <Trans>Connecting to the live server…</Trans> : <Trans>Connection is unstable. Reconnecting…</Trans>}
        </p>
      )}

      {joined ? (
        <Stage session={session} />
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-xl border px-6 py-12 text-center">
          {room.state === "live" && room.kicked ? (
            <p className="text-sm text-muted-foreground"><Trans>The host removed you from the live room. You can enter again once the host allows it.</Trans></p>
          ) : room.state === "live" ? (
            <>
              <p className="text-sm text-muted-foreground">{hostName ? <Trans>{hostName} is live. Up to {max} people can be in the room at once.</Trans> : <Trans>Live now. Up to {max} people can be in the room at once.</Trans>}</p>
              <Button onClick={() => room.roomId && void enter(room.roomId)}><Trans>Enter live</Trans></Button>
            </>
          ) : room.canHost ? (
            <>
              <p className="text-sm text-muted-foreground">
                <Trans>Once you start, members who can see this event can join and watch.</Trans>{" "}
                <Plural value={room.maxGuests} one="You can invite # viewer on stage." other="You can invite up to # viewers on stage." />
              </p>
              <Button disabled={start.isPending} onClick={() => start.mutate({ eventId })}>
                <Trans>Start live</Trans>
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{room.state === "ended" ? <Trans>The live has ended. There is no recording of this live.</Trans> : <Trans>The host hasn't started yet. This page updates automatically once it starts.</Trans>}</p>
          )}
        </div>
      )}

      {joined && (
        <Roster
          session={session}
          onLeave={async () => {
            await session.leave();
            refresh(session.room);
            setSession(null);
          }}
        />
      )}
    </div>
  );
}

const noop = () => () => {};

function Stage({ session }: { session: LiveRoomSession }) {
  const { t } = useLingui();
  const room = session.room;
  const speakers = room.participants.filter((p) => p.role !== "viewer");
  const sending = room.me?.role === "host" || room.me?.role === "guest";
  return (
    <div className="space-y-3">
      <div className={speakers.length > 1 ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}>
        {speakers.map((p) => {
          const mine = p.id === room.me?.participantId;
          return <Tile key={p.id} name={`${p.actor.displayName} · ${t(ROLE_LABEL[p.role])}`} stream={mine ? session.local : session.remoteStream(p.id)} muted={mine} version={session.version} />;
        })}
        {speakers.length === 0 && <p className="rounded-xl bg-muted px-6 py-16 text-center text-sm text-muted-foreground"><Trans>The host stepped away. The video comes back automatically when they return.</Trans></p>}
      </div>
      {sending && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => session.toggle("audio")}>
            {session.enabled("audio") ? <Mic /> : <MicOff />} {session.enabled("audio") ? <Trans>Mute</Trans> : <Trans>Unmute</Trans>}
          </Button>
          <Button variant="outline" size="sm" onClick={() => session.toggle("video")}>
            {session.enabled("video") ? <Video /> : <VideoOff />} {session.enabled("video") ? <Trans>Turn off camera</Trans> : <Trans>Turn on camera</Trans>}
          </Button>
          {"getDisplayMedia" in navigator.mediaDevices && (
            <Button variant="outline" size="sm" onClick={() => void session.shareScreen(!session.sharing)}>
              <MonitorUp /> {session.sharing ? <Trans>Stop sharing</Trans> : <Trans>Share screen</Trans>}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({ name, stream, muted, version }: { name: string; stream: MediaStream | null; muted: boolean; version: number }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video || video.srcObject === stream) return;
    video.srcObject = stream;
    // Browsers may refuse to start sound without a tap on this page (an in-app browser, a reload): play muted until a tap.
    if (stream && !muted) {
      video.play().then(
        () => setBlocked(false),
        () => {
          video.muted = true;
          setBlocked(true);
          void video.play().catch(() => {});
        },
      );
    }
  }, [stream, version]);
  useEffect(() => {
    const video = ref.current;
    return () => {
      if (video && document.pictureInPictureElement === video) void document.exitPictureInPicture();
    };
  }, [stream]);
  return (
    <figure className="relative overflow-hidden rounded-xl bg-black">
      <video ref={ref} autoPlay playsInline muted={muted} data-live-tile={name} className="aspect-video w-full object-contain" />
      {!stream && <span className="absolute inset-0 flex items-center justify-center text-sm text-white/70"><Trans>Connecting…</Trans></span>}
      {blocked && (
        <button
          type="button"
          className="absolute top-2 right-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-xs text-white"
          onClick={() => {
            if (!ref.current) return;
            ref.current.muted = false;
            void ref.current.play().then(() => setBlocked(false));
          }}
        >
          <Volume2 className="size-3.5" /> <Trans>Turn on sound</Trans>
        </button>
      )}
      <figcaption className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-xs text-white">{name}</figcaption>
      {!muted && stream && document.pictureInPictureEnabled && (
        <button type="button" className="absolute right-2 bottom-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-0.5 text-xs text-white hover:bg-black/80" onClick={() => void ref.current?.requestPictureInPicture()}>
          <PictureInPicture2 className="size-3.5" /> <Trans>Picture in picture</Trans>
        </button>
      )}
    </figure>
  );
}

function Roster({ session, onLeave }: { session: LiveRoomSession; onLeave: () => void }) {
  const { t } = useLingui();
  const room = session.room;
  const queryClient = useQueryClient();
  const act = useMutation({
    mutationFn: (run: () => Promise<LiveRoom>) => run(),
    onSuccess: (next) => {
      queryClient.setQueryData(orpc.live.get.queryKey({ input: { eventId: room.eventId } }), next);
      void session.sync(next);
    },
  });
  const roomId = room.roomId!;
  const stageFull = room.participants.filter((p) => p.role === "guest").length >= room.maxGuests;
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold"><Plural value={room.participants.length} one="# online" other="# online" /></h2>
        <Button variant="outline" size="sm" onClick={onLeave}>
          <PhoneOff /> <Trans>Leave</Trans>
        </Button>
      </div>
      {act.error && <p className="text-sm text-destructive">{errorMessage(act.error)}</p>}
      <ul className="divide-y">
        {room.participants.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <ActorAvatar actor={p.actor} size={28} />
            <span className="min-w-0 text-sm">
              {p.actor.displayName}
              {p.id === room.me?.participantId && <> <Trans>(me)</Trans></>}
            </span>
            <Badge>{t(ROLE_LABEL[p.role])}</Badge>
            {room.canHost && p.role !== "host" && (
              <span className="ml-auto flex flex-wrap gap-1">
                {p.role === "guest" ? (
                  <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(() => client.live.setRole({ roomId, actorId: p.actor.id, role: "viewer" }))}>
                    <Trans>Move off stage</Trans>
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" disabled={act.isPending || stageFull} onClick={() => act.mutate(() => client.live.setRole({ roomId, actorId: p.actor.id, role: "guest" }))}>
                    <Trans>Invite on stage</Trans>
                  </Button>
                )}
                {p.id !== room.me?.participantId && (
                  <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(() => client.live.remove({ roomId, actorId: p.actor.id }))}>
                    <Trans>Remove</Trans>
                  </Button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {room.removed.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <h3 className="text-meta text-muted-foreground"><Trans>Removed</Trans></h3>
          {room.removed.map((a) => (
            <div key={a.id} className="flex items-center gap-3">
              <ActorAvatar actor={a} size={24} />
              <span className="min-w-0 truncate text-sm">{a.displayName}</span>
              <Button variant="ghost" size="sm" className="ml-auto" disabled={act.isPending} onClick={() => act.mutate(() => client.live.allow({ roomId, actorId: a.id }))}>
                <Trans>Allow back in</Trans>
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
