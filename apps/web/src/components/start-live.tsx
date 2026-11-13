import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Radio } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { eventWhen } from "@/lib/events";

/**
 * 开始直播 from anywhere: pick one of the events I can host and open its live room (the same flow as the button on the
 * event page). A room is always an event's, so with no event the way forward is to create one.
 */
export function StartLiveDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const events = useQuery(orpc.events.list.queryOptions({ input: { filter: "upcoming", limit: 100 } }));
  const start = useMutation(
    orpc.live.start.mutationOptions({
      onSuccess: (_room, { eventId }) => {
        onOpenChange(false);
        navigate({ to: "/events/$eventId/live", params: { eventId }, search: { enter: true } });
      },
    }),
  );
  const mine = events.data?.items.filter((e) => e.status === "published" && !e.ended && e.viewer.canManage) ?? [];
  return (
    <Dialog open onOpenChange={onOpenChange} title="开始直播" description="直播属于某一场活动。选一场你主持的活动，最多 6 人同时在线。">
      {events.isPending && <p className="text-sm text-muted-foreground">正在加载你的活动…</p>}
      {events.isSuccess && mine.length === 0 && (
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">你还没有可以直播的活动。先创建一场活动，再回来开始直播。</p>
          <Button size="sm" nativeButton={false} render={<Link to="/events" onClick={() => onOpenChange(false)} />}>
            去创建活动
          </Button>
        </div>
      )}
      <ul className="max-h-[50dvh] space-y-2 overflow-y-auto">
        {mine.map((e) => (
          <li key={e.id} className="flex items-center gap-3 rounded-xl border p-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{e.title}</p>
              <p className="truncate text-xs text-muted-foreground">{eventWhen(e, { zone: false })}</p>
            </div>
            <Button size="sm" disabled={start.isPending} onClick={() => start.mutate({ eventId: e.id })}>
              <Radio /> 开始
            </Button>
          </li>
        ))}
      </ul>
      {start.error && <p className="text-sm text-destructive">{start.error.message}</p>}
    </Dialog>
  );
}
