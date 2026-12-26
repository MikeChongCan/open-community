import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { Radio } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { eventWhen } from "@/lib/events";
import { QueryState, SkeletonList } from "@/components/ui/states";

/**
 * "Go live" from anywhere: pick one of the events I can host and open its live room (the same flow as the button on the
 * event page). A room is always an event's, so with no event the way forward is to create one.
 */
export function StartLiveDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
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
    <Dialog open onOpenChange={onOpenChange} title={t`Go live`} description={t`A live room belongs to an event. Pick an event you host; up to 6 people can be on at once.`}>
      {!events.data && <QueryState compact query={events} skeleton={<SkeletonList count={2} />} />}
      {events.isSuccess && mine.length === 0 && (
        <div className="space-y-3 text-sm">
          <p className="text-muted-foreground">
            <Trans>You don't have any events to go live in yet. Create an event first, then come back to go live.</Trans>
          </p>
          <Button size="sm" nativeButton={false} render={<Link to="/events" onClick={() => onOpenChange(false)} />}>
            <Trans>Create an event</Trans>
          </Button>
        </div>
      )}
      <ul className="max-h-[50dvh] space-y-2 overflow-y-auto">
        {mine.map((e) => (
          <li key={e.id} className="flex items-center gap-3 rounded-xl border p-3">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{e.title}</p>
              <p className="truncate text-meta text-muted-foreground">{eventWhen(e, { zone: false })}</p>
            </div>
            <Button size="sm" className="shrink-0" disabled={start.isPending} onClick={() => start.mutate({ eventId: e.id })}>
              <Radio /> <Trans context="go live">Start</Trans>
            </Button>
          </li>
        ))}
      </ul>
      {start.error && <p className="text-sm text-destructive">{start.error.message}</p>}
    </Dialog>
  );
}
