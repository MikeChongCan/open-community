import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { EventsView } from "@/components/events";
import { orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/events/")({ component: Events });

/** Every event in the spaces I can read (design v0.4 "活动"): list, thumbnails or calendar. */
function Events() {
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const me = useQuery(orpc.me.get.queryOptions());
  // Creating needs an event space; posting rules are checked when the event is saved.
  const canCreate = !!sidebar.data?.spaces.some((s) => s.type === "events" && (s.isMember || me.data?.role === "admin") && (s.postSettings.membersCanPost || me.data?.role !== "member"));
  return (
    <div className="space-y-5">
      <h1 className="font-heading text-title">活动</h1>
      <EventsView canCreate={canCreate} />
    </div>
  );
}
