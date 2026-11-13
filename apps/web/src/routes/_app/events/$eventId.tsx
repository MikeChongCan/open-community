import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, CalendarPlus, Download, Link2, MapPin, Pencil, PlayCircle, Radio, Repeat, Trash2, Users, Video } from "lucide-react";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { RichText } from "@/components/rich-text";
import { Comments } from "@/components/comments";
import { EventFormDialog } from "@/components/events";
import { AgentBadge } from "@/components/actor";
import { SaveButton } from "@/components/saved";
import { RestrictedAction } from "@/components/restricted-action";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { client, errorCode, orpc } from "@/lib/api";
import type { LiveRoom } from "@/lib/live";
import { browserTimeZone, downloadFile, eventWhenIn, webcalUrl, locationLabel, offsetLabel, ruleLabel, RSVP_LABELS, type EventDetail, type Recurrence } from "@/lib/events";
import { levelUnlockText } from "@/components/levels";
import { PageSkeleton } from "@/components/ui/states";
import { undoToast } from "@/components/ui/toast";

export const Route = createFileRoute("/_app/events/$eventId")({ component: EventPage });

/**
 * An event (design v0.4 "活动详情"): cover, time in my time zone, title, hosts and place; RSVP (or why not, with a
 * way forward); add to calendar; who sends reminders; description; attendees; comments.
 */
function EventPage() {
  const { eventId } = Route.useParams();
  const event = useQuery({ ...orpc.events.get.queryOptions({ input: { eventId } }), retry: false });
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [attendeesOpen, setAttendeesOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const me = useQuery(orpc.me.get.queryOptions());
  if (event.isError && errorCode(event.error) === "FORBIDDEN") {
    return <RestrictedAction title="这个活动在私密空间里" reason="加入这个空间后才能查看和报名。" blocked="查看活动" />;
  }
  if (event.isError) return <p className="text-sm text-muted-foreground">活动不存在或已取消。</p>;
  if (!event.data) return <PageSkeleton />;
  const e = event.data;
  const ics = async () => {
    const file = await client.events.ics({ eventId: e.id });
    downloadFile(file.filename, file.content);
  };
  const share = () => {
    navigator.clipboard?.writeText(e.publicRsvp ? `${window.location.origin}/e/${e.id}` : window.location.href);
    setCopied(true);
  };
  const rule = e.series?.rule as Recurrence | undefined;
  const agentReminders = e.reminders?.filter((r) => r.sender.kind === "agent") ?? [];
  return (
    <div className="space-y-6">
      <Link to="/spaces/$spaceId" params={{ spaceId: e.spaceId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {e.spaceEmoji} {e.spaceName}
      </Link>
      {e.coverUrl && <img src={e.coverUrl} alt="" className="aspect-video w-full rounded-2xl border object-cover" />}
      <div className="space-y-2">
        <EventTimes event={e} viewerZone={me.data?.timezone ?? browserTimeZone()} communityZone={me.data?.community.timezone ?? null} />
        <h1 className="font-heading text-title-lg">{e.title}</h1>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {e.hosts.length > 0 && (
            <span className="flex items-center gap-1.5">
              主持：
              {e.hosts.map((h) => (
                <Link key={h.id} to="/members/$actorId" params={{ actorId: h.id }} className="flex items-center gap-1 text-foreground hover:underline">
                  <ActorAvatar actor={h} size={20} />
                  {h.displayName}
                  {h.kind === "agent" && <AgentBadge />}
                </Link>
              ))}
            </span>
          )}
          <span className="flex items-center gap-1">
            {e.location.type === "online" ? <Video className="size-4" /> : <MapPin className="size-4" />}
            {e.location.url ? (
              <a href={e.location.url} target="_blank" rel="noreferrer" className="text-accent-foreground hover:underline">
                {e.location.url}
              </a>
            ) : (
              locationLabel(e)
            )}
          </span>
          {rule && (
            <span className="flex items-center gap-1">
              <Repeat className="size-4" /> {ruleLabel(rule)}
            </span>
          )}
        </div>
        {e.status !== "published" && <p className="rounded-xl bg-muted px-4 py-2 text-sm text-muted-foreground">{e.status === "draft" ? "草稿：发布后才会发出邀请。" : e.status === "scheduled" ? "定时发布：发布时才会发出邀请。" : "等待审核。"}</p>}
      </div>

      {e.ended && e.recordingUrl ? (
        <a href={e.recordingUrl} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          <PlayCircle className="size-4" /> 看回放
        </a>
      ) : (
        <RsvpBox event={e} />
      )}
      {e.status === "published" && <LiveEntry eventId={e.id} />}

      <div className="flex flex-wrap gap-2">
        {e.calendarPath && (
          <a href={webcalUrl(e.calendarPath)!} className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-secondary px-3 text-sm font-medium hover:bg-muted">
            <CalendarPlus className="size-4" /> 添加到日历
          </a>
        )}
        <Button variant="outline" size="sm" onClick={ics}>
          <Download /> 下载 .ics
        </Button>
        <a href={e.googleCalendarUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm font-medium hover:bg-muted">
          加入 Google 日历
        </a>
        <Button variant="outline" size="sm" onClick={share}>
          <Link2 /> {copied ? "已复制" : e.publicRsvp ? "复制公开报名链接" : "分享"}
        </Button>
        <SaveButton kind="event" id={e.id} bookmarked={e.bookmarked} />
        {e.viewer.canManage && (
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              <Pencil /> 编辑
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setCancelling(true)}>
              <Trash2 /> 取消活动
            </Button>
          </>
        )}
      </div>

      {/* Who sends reminders and recaps (agents are named, "由 X 发送"). */}
      {e.reminders && e.reminders.length > 0 && (
        <div className="rounded-xl bg-sidebar px-4 py-3 text-sm text-muted-foreground">
          {e.reminders.map((r) => `${offsetLabel(r)}提醒${r.audience === "going" ? "报名者" : r.audience === "not_going" ? "不参加的人" : "所有受邀者"}`).join("，")}。
          {agentReminders.length > 0 && ` 其中 ${[...new Set(agentReminders.map((r) => r.sender.displayName))].join("、")} 发送的会标注"由 X 发送"，可在编辑里查看和修改。`}
        </div>
      )}

      {e.post.bodyText && <RichText doc={e.post.body} />}

      <button type="button" className="flex w-full items-center gap-3 rounded-2xl border p-4 text-left hover:bg-muted" onClick={() => setAttendeesOpen(true)}>
        <Users className="size-5 text-muted-foreground" />
        <span className="flex -space-x-2">
          {e.attendeesPreview.slice(0, 8).map((a) => (
            <ActorAvatar key={a.id} actor={a} size={28} showLevel={false} />
          ))}
        </span>
        <span className="text-sm">
          {e.goingCount} 人报名
          {e.capacity !== null && (e.full ? " · 已满" : ` · 剩余 ${e.capacity - e.goingCount} 个名额`)}
          {e.waitlistCount > 0 && ` · ${e.waitlistCount} 人候补`}
        </span>
      </button>

      {e.status === "published" && <Comments postId={e.id} spaceId={e.spaceId} disabled={e.post.commentsClosed || e.post.commentsHidden} />}
      {editing && <EventFormDialog open onOpenChange={setEditing} event={e} />}
      {cancelling && <CancelDialog event={e} onOpenChange={setCancelling} />}
      {attendeesOpen && <AttendeesDialog eventId={e.id} canManage={e.viewer.canManage} onOpenChange={setAttendeesOpen} />}
    </div>
  );
}

/** When the event is: the community's time and the viewer's own, when the two zones differ. */
function EventTimes({ event: e, viewerZone, communityZone }: { event: EventDetail; viewerZone: string; communityZone: string | null }) {
  const differs = !!communityZone && communityZone !== viewerZone && eventWhenIn(e, communityZone) !== eventWhenIn(e, viewerZone);
  if (!differs) return <p className="text-sm font-medium text-event">{eventWhenIn(e, viewerZone)}</p>;
  return (
    <div className="space-y-0.5 text-sm font-medium text-event">
      <p>社区时间 {eventWhenIn(e, communityZone)}</p>
      <p>你的时间 {eventWhenIn(e, viewerZone)}</p>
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
  if (room.state !== "live") {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border p-4">
        <span className="text-sm text-muted-foreground">在这里开一场小型视频直播，最多 {room.maxParticipants} 人同时在线。</span>
        <Button size="sm" className="ml-auto" disabled={start.isPending} onClick={() => start.mutate({ eventId })}>
          <Radio /> 开始直播
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-destructive/40 bg-destructive/5 p-4">
      <span className="flex items-center gap-1.5 text-sm font-medium text-destructive">
        <Radio className="size-4" /> 直播中 · {room.participants.length} 人在线
      </span>
      <span className="ml-auto flex gap-2">
        {room.canHost && (
          <Button variant="outline" size="sm" disabled={end.isPending} onClick={() => end.mutate({ eventId })}>
            结束直播
          </Button>
        )}
        <Button size="sm" onClick={() => navigate({ to: "/events/$eventId/live", params: { eventId }, search: { enter: true } })}>
          {room.canHost ? "进入直播" : "加入直播"}
        </Button>
      </span>
    </div>
  );
}

/**
 * RSVP: going / not going, the waitlist when full, or a restricted action saying why the viewer cannot RSVP
 * (design §5.1: lock, one line of reason, the blocked button, one way forward).
 */
function RsvpBox({ event: e }: { event: EventDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const rsvp = useMutation(
    orpc.events.rsvp.mutationOptions({
      onSuccess: (_r, input) => {
        queryClient.invalidateQueries();
        // "代做 → 撤销" pattern (design system §5 rule 6), here for the member's own RSVP.
        if (input.status === "going") undoToast(e.full ? "已加入候补" : "已报名", () => client.events.rsvp({ eventId: e.id, status: "not_going" }).then(() => queryClient.invalidateQueries()));
      },
    }),
  );
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const gate = e.rsvpGate;
  const mine = e.viewer.rsvp;
  if (gate?.code === "ended") return <p className="text-sm text-muted-foreground">活动已经结束{mine === "going" ? "，你参加了这个活动" : ""}。</p>;
  if (gate?.code === "join_space") {
    return <RestrictedAction title="加入空间后才能报名" reason={`活动所在的「${e.spaceName}」空间，加入后就能报名和收到提醒。`} blocked="报名参加" action={{ label: "加入空间", onClick: () => join.mutate({ spaceId: e.spaceId }), disabled: join.isPending }} />;
  }
  if (gate?.code === "restricted") {
    const cta = gate.accessGroups?.length ? { label: "查看我的访问权限", onClick: () => navigate({ to: "/access", search: { actorId: undefined } }) } : { label: "看看怎么升级", onClick: () => navigate({ to: "/leaderboard" }) };
    const level = gate.minLevel ? `${levelUnlockText(gate.minLevel)}报名，你现在是第 ${gate.level ?? 1} 级。` : "";
    return <RestrictedAction title="这个活动限定报名" reason={`${gate.reason}。${level}`} blocked="报名参加" action={cta} />;
  }
  if (gate) return null;
  if (e.full && mine !== "going" && mine !== "waitlist") {
    return (
      <RestrictedAction
        title="已满"
        reason={`${e.capacity} 个名额都已报满。加入候补后，有人取消时会按顺序自动转正并通知你。`}
        blocked="报名参加"
        action={{ label: "加入候补", onClick: () => rsvp.mutate({ eventId: e.id, status: "going" }), disabled: rsvp.isPending }}
      />
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border p-4">
      {mine === "going" || mine === "waitlist" ? (
        <>
          <span className={mine === "going" ? "font-medium text-success" : "font-medium text-muted-foreground"}>{mine === "going" ? "✓ 你已报名" : "你在候补名单中，有空位时会自动转正"}</span>
          <Button variant="outline" size="sm" className="ml-auto" disabled={rsvp.isPending} onClick={() => rsvp.mutate({ eventId: e.id, status: "not_going" })}>
            {mine === "going" ? "取消报名" : "退出候补"}
          </Button>
        </>
      ) : (
        <>
          <span className="text-sm text-muted-foreground">{e.viewer.invited ? "你收到了邀请。" : mine === "not_going" ? "你选择了不参加。" : "要参加吗？"}</span>
          <div className="ml-auto flex gap-2">
            {mine !== "not_going" && (
              <Button variant="ghost" size="sm" disabled={rsvp.isPending} onClick={() => rsvp.mutate({ eventId: e.id, status: "not_going" })}>
                不参加
              </Button>
            )}
            <Button size="sm" disabled={rsvp.isPending} onClick={() => rsvp.mutate({ eventId: e.id, status: "going" })}>
              报名参加
            </Button>
          </div>
        </>
      )}
      {rsvp.error && <p className="w-full text-sm text-destructive">{rsvp.error.message}</p>}
    </div>
  );
}

function AttendeesDialog({ eventId, canManage, onOpenChange }: { eventId: string; canManage: boolean; onOpenChange: (open: boolean) => void }) {
  const list = useQuery(orpc.events.attendees.queryOptions({ input: { eventId } }));
  const groups = (["going", "waitlist", "not_going"] as const).map((status) => ({
    status,
    members: list.data?.items.filter((i) => i.status === status) ?? [],
    guests: list.data?.guests.filter((g) => g.status === status) ?? [],
  }));
  return (
    <Dialog open onOpenChange={onOpenChange} title="参加者" className="w-[32rem]">
      {groups.map((g) =>
        g.members.length + g.guests.length === 0 ? null : (
          <section key={g.status} className="space-y-2">
            <h3 className="text-sm font-semibold">
              {RSVP_LABELS[g.status]} · {g.members.length + g.guests.length}
            </h3>
            {g.members.map((m) => (
              <Link key={m.actor.id} to="/members/$actorId" params={{ actorId: m.actor.id }} className="flex items-center gap-2 text-sm hover:underline">
                <ActorAvatar actor={m.actor} size={28} />
                {m.actor.displayName}
                {m.actor.kind === "agent" && <AgentBadge />}
                {m.auto && <span className="text-xs text-muted-foreground">自动报名</span>}
              </Link>
            ))}
            {g.guests.map((guest) => (
              <p key={guest.id} className="flex items-center gap-2 text-sm">
                <span className="flex size-7 items-center justify-center rounded-full bg-muted text-xs">{guest.name.slice(0, 1)}</span>
                {guest.name}
                <span className="text-xs text-muted-foreground">访客{canManage && guest.email ? ` · ${guest.email}` : ""}</span>
              </p>
            ))}
          </section>
        ),
      )}
      {list.data && list.data.items.length + list.data.guests.length === 0 && <p className="text-sm text-muted-foreground">还没有人报名。</p>}
    </Dialog>
  );
}

function CancelDialog({ event, onOpenChange }: { event: EventDetail; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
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
    <Dialog open onOpenChange={onOpenChange} title="取消活动" description="已报名和候补的人会收到通知（访客会收到邮件）。">
      {event.series && (
        <div className="flex gap-3 text-sm">
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={scope === "this"} onChange={() => setScope("this")} /> 仅这一场
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" checked={scope === "following"} onChange={() => setScope("following")} /> 这一场及之后的
          </label>
        </div>
      )}
      {remove.error && <p className="text-sm text-destructive">{remove.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          返回
        </Button>
        <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate({ eventId: event.id, scope })}>
          取消活动
        </Button>
      </div>
    </Dialog>
  );
}
