import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CalendarDays, MapPin, Video } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "@terminus/client";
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
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const event = useQuery({
    queryKey: ["public-event", eventId],
    retry: false,
    queryFn: async (): Promise<PublicEvent> => {
      const res = await fetch(`/api/public/events/${encodeURIComponent(eventId)}`);
      if (!res.ok) throw new Error("活动不存在");
      return res.json();
    },
  });
  const rsvp = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/public/events/${encodeURIComponent(eventId)}/rsvp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, email }) });
      const body = (await res.json()) as { status?: "going" | "waitlist"; code?: string; message?: string; data?: { reason?: string } };
      if (!res.ok) {
        if (res.status === 429) throw new Error("提交太频繁了，请稍后再试。");
        throw new Error(res.status === 400 && !body.data?.reason ? "请填写姓名和有效的邮箱。" : errorMessage(body, "报名失败"));
      }
      return body.status!;
    },
  });
  const cancelRsvp = useMutation({
    mutationFn: async () => {
      const res = await fetch(`/api/public/event-guests/${encodeURIComponent(cancel!)}/cancel`, { method: "POST" });
      if (!res.ok) throw new Error("取消链接无效");
    },
  });
  if (event.isError) {
    return (
      <div className="mx-auto mt-24 max-w-xl space-y-2 p-6 text-center">
        <h1 className="font-heading text-title">找不到这个活动</h1>
        <p className="text-sm text-muted-foreground">活动可能已取消，或者没有开放公开报名。</p>
      </div>
    );
  }
  const e = event.data;
  if (!e) return null;
  const when = { startsAt: new Date(e.startsAt), endsAt: new Date(e.endsAt) };
  return (
    <div className="mx-auto max-w-xl space-y-6 p-6 pt-12">
      <p className="text-sm text-muted-foreground">{e.communityName}</p>
      {e.coverUrl && <img src={e.coverUrl} alt="" className="aspect-video w-full rounded-2xl border object-cover" />}
      <div className="space-y-2">
        <p className="text-sm font-medium text-event">{eventWhen(when)}</p>
        <h1 className="font-heading text-title-lg">{e.title}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {e.hosts.length > 0 && <span>主持：{e.hosts.join("、")}</span>}
          <span className="flex items-center gap-1">
            {e.location.type === "online" ? <Video className="size-4" /> : e.location.type === "in_person" ? <MapPin className="size-4" /> : <CalendarDays className="size-4" />}
            {e.location.type === "online" ? "线上（报名成功后邮件发送链接）" : e.location.type === "in_person" ? (e.location.address ?? "线下") : "地点待定"}
          </span>
        </p>
      </div>
      {cancel ? (
        <div className="space-y-3 rounded-2xl border p-5">
          {cancelRsvp.isSuccess ? (
            <p className="text-sm">已取消报名。</p>
          ) : (
            <>
              <p className="text-sm">确定要取消报名吗？你的名额会让给候补的人。</p>
              {cancelRsvp.error && <p className="text-sm text-destructive">{cancelRsvp.error.message}</p>}
              <Button variant="destructive" disabled={cancelRsvp.isPending} onClick={() => cancelRsvp.mutate()}>
                取消报名
              </Button>
            </>
          )}
        </div>
      ) : e.ended ? (
        <p className="text-sm text-muted-foreground">活动已经结束。</p>
      ) : rsvp.isSuccess ? (
        <div className="rounded-2xl border p-5 text-sm">
          {rsvp.data === "going" ? "报名成功！确认邮件已发送，里面有活动详情和取消链接。" : "活动已满，你在候补名单中。有人取消时会按顺序自动转正，并发邮件通知你。"}
        </div>
      ) : (
        <form
          className="space-y-3 rounded-2xl border p-5"
          onSubmit={(ev) => {
            ev.preventDefault();
            rsvp.mutate();
          }}
        >
          <p className="text-sm text-muted-foreground">
            {e.goingCount} 人已报名{e.capacity !== null && (e.full ? " · 已满，可以加入候补" : ` · 剩余 ${e.capacity - e.goingCount} 个名额`)}
          </p>
          <input className={inputClass} placeholder="你的姓名" value={name} onChange={(x) => setName(x.target.value)} maxLength={100} required />
          <input className={inputClass} type="email" placeholder="邮箱（接收确认和提醒）" value={email} onChange={(x) => setEmail(x.target.value)} maxLength={255} required />
          {rsvp.error && <p className="text-sm text-destructive">{rsvp.error.message}</p>}
          <Button type="submit" disabled={rsvp.isPending}>
            {e.full ? "加入候补" : "报名参加"}
          </Button>
        </form>
      )}
      {e.description && <div className="text-body whitespace-pre-line">{e.description}</div>}
    </div>
  );
}
