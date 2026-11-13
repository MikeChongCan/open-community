import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { errorMessage } from "@terminus/client";
import { ArrowLeft, Mic, MicOff, MonitorUp, PhoneOff, PictureInPicture2, Radio, Video, VideoOff, Volume2 } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { ErrorState, PageSkeleton } from "@/components/ui/states";
import { client, orpc } from "@/lib/api";
import { LiveSession, type LiveRoom } from "@/lib/live";

export const Route = createFileRoute("/_app/events/$eventId_/live")({
  component: LivePage,
  validateSearch: (search: Record<string, unknown>): { enter?: true } => (search.enter === true ? { enter: true } : {}),
});

const ROLE_LABEL = { host: "主持人", guest: "嘉宾", viewer: "观众" } as const;

/** An event's live room: the host's and the guest's video, who is watching, and the host's controls. */
function LivePage() {
  const { eventId } = Route.useParams();
  const { enter: entering } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const live = useQuery({ ...orpc.live.get.queryOptions({ input: { eventId } }), refetchInterval: (q) => (q.state.data?.state === "live" ? false : 15_000) });
  const event = useQuery(orpc.events.get.queryOptions({ input: { eventId } }));
  const [session, setSession] = useState<LiveSession | null>(null);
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
      const next = new LiveSession(room);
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

  if (live.isError) return <ErrorState error={live.error} onRetry={() => live.refetch()} />;
  if (!live.data) return <PageSkeleton />;
  const room = session?.room ?? live.data;
  const joined = !!session && !!room.me && room.state === "live";
  const title = event.data?.title ?? "活动";

  return (
    <div className="space-y-5">
      <Link to="/events/$eventId" params={{ eventId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {title}
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="font-heading text-title-lg">{title}</h1>
        {room.state === "live" ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-destructive px-2.5 py-0.5 text-xs font-medium text-destructive-foreground">
            <Radio className="size-3" /> 直播中 · {room.participants.length}/{room.maxParticipants} 人
          </span>
        ) : (
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">{room.state === "ended" ? "直播已结束" : "直播未开始"}</span>
        )}
        {room.canHost && room.state === "live" && (
          <Button variant="destructive" size="sm" className="ml-auto" disabled={end.isPending} onClick={() => end.mutate({ eventId })}>
            结束直播
          </Button>
        )}
      </div>
      {error && <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</p>}
      {session?.error && <p className="rounded-xl bg-destructive/10 px-4 py-2 text-sm text-destructive">{session.error}</p>}

      {joined ? (
        <Stage session={session} />
      ) : (
        <div className="flex flex-col items-center gap-3 rounded-2xl border px-6 py-12 text-center">
          {room.state === "live" && room.kicked ? (
            <p className="text-sm text-muted-foreground">你已被主持人移出直播间，主持人允许后才能再进入。</p>
          ) : room.state === "live" ? (
            <>
              <p className="text-sm text-muted-foreground">{room.host ? `${room.host.displayName} 正在直播` : "直播进行中"}，最多 {room.maxParticipants} 人同时在线。</p>
              <Button onClick={() => room.roomId && void enter(room.roomId)}>进入直播</Button>
            </>
          ) : room.canHost ? (
            <>
              <p className="text-sm text-muted-foreground">开始后，能看到这个活动的成员可以进入观看。你可以邀请一位观众上麦。</p>
              <Button disabled={start.isPending} onClick={() => start.mutate({ eventId })}>
                开始直播
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{room.state === "ended" ? "直播已经结束，本次直播没有录像。" : "主持人还没有开始直播，开始后这里会自动更新。"}</p>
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

function Stage({ session }: { session: LiveSession }) {
  const room = session.room;
  const speakers = room.participants.filter((p) => p.role !== "viewer");
  const sending = room.me?.role === "host" || room.me?.role === "guest";
  return (
    <div className="space-y-3">
      <div className={speakers.length > 1 ? "grid gap-3 sm:grid-cols-2" : "grid gap-3"}>
        {speakers.map((p) => {
          const mine = p.id === room.me?.participantId;
          return <Tile key={p.id} name={`${p.actor.displayName} · ${ROLE_LABEL[p.role]}`} stream={mine ? session.local : session.remoteStream(p.id)} muted={mine} version={session.version} />;
        })}
        {speakers.length === 0 && <p className="rounded-2xl bg-muted px-6 py-16 text-center text-sm text-muted-foreground">主持人暂时离开了，回来后画面会自动恢复。</p>}
      </div>
      {sending && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => session.toggle("audio")}>
            {session.enabled("audio") ? <Mic /> : <MicOff />} {session.enabled("audio") ? "静音" : "取消静音"}
          </Button>
          <Button variant="outline" size="sm" onClick={() => session.toggle("video")}>
            {session.enabled("video") ? <Video /> : <VideoOff />} {session.enabled("video") ? "关闭摄像头" : "打开摄像头"}
          </Button>
          {"getDisplayMedia" in navigator.mediaDevices && (
            <Button variant="outline" size="sm" onClick={() => void session.shareScreen(!session.sharing)}>
              <MonitorUp /> {session.sharing ? "停止共享" : "共享屏幕"}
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
    <figure className="relative overflow-hidden rounded-2xl bg-black">
      <video ref={ref} autoPlay playsInline muted={muted} data-live-tile={name} className="aspect-video w-full object-contain" />
      {!stream && <span className="absolute inset-0 flex items-center justify-center text-sm text-white/70">连接中…</span>}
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
          <Volume2 className="size-3.5" /> 开启声音
        </button>
      )}
      <figcaption className="absolute bottom-2 left-2 rounded-md bg-black/60 px-2 py-0.5 text-xs text-white">{name}</figcaption>
      {!muted && stream && document.pictureInPictureEnabled && (
        <button type="button" className="absolute right-2 bottom-2 flex items-center gap-1 rounded-md bg-black/60 px-2 py-0.5 text-xs text-white hover:bg-black/80" onClick={() => void ref.current?.requestPictureInPicture()}>
          <PictureInPicture2 className="size-3.5" /> 画中画
        </button>
      )}
    </figure>
  );
}

function Roster({ session, onLeave }: { session: LiveSession; onLeave: () => void }) {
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
  const hasGuest = room.participants.some((p) => p.role === "guest");
  return (
    <section className="space-y-3 rounded-2xl border p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">在线 {room.participants.length} 人</h2>
        <Button variant="outline" size="sm" onClick={onLeave}>
          <PhoneOff /> 离开
        </Button>
      </div>
      {act.error && <p className="text-sm text-destructive">{errorMessage(act.error)}</p>}
      <ul className="divide-y">
        {room.participants.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2">
            <ActorAvatar actor={p.actor} size={28} showLevel={false} />
            <span className="text-sm">
              {p.actor.displayName}
              {p.id === room.me?.participantId && "（我）"}
            </span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">{ROLE_LABEL[p.role]}</span>
            {room.canHost && p.role !== "host" && (
              <span className="ml-auto flex gap-1">
                {p.role === "guest" ? (
                  <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(() => client.live.setRole({ roomId, actorId: p.actor.id, role: "viewer" }))}>
                    下麦
                  </Button>
                ) : (
                  <Button variant="ghost" size="sm" disabled={act.isPending || hasGuest} onClick={() => act.mutate(() => client.live.setRole({ roomId, actorId: p.actor.id, role: "guest" }))}>
                    邀请上麦
                  </Button>
                )}
                {p.id !== room.me?.participantId && (
                  <Button variant="ghost" size="sm" disabled={act.isPending} onClick={() => act.mutate(() => client.live.remove({ roomId, actorId: p.actor.id }))}>
                    移出
                  </Button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
      {room.removed.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <h3 className="text-xs text-muted-foreground">已移出</h3>
          {room.removed.map((a) => (
            <div key={a.id} className="flex items-center gap-3">
              <ActorAvatar actor={a} size={24} showLevel={false} />
              <span className="text-sm">{a.displayName}</span>
              <Button variant="ghost" size="sm" className="ml-auto" disabled={act.isPending} onClick={() => act.mutate(() => client.live.allow({ roomId, actorId: a.id }))}>
                允许进入
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
