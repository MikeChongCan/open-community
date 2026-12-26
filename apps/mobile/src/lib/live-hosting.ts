import { useQuery } from "@tanstack/react-query";
import { orpc } from "@/lib/api";

/**
 * Events the member may take live (hosts, admins and moderators: `viewer.canManage`) that are published and not over.
 * Empty for everyone else, which hides the "Go live" entries.
 */
export function useHostableEvents() {
  const list = useQuery({ ...orpc.events.list.queryOptions({ input: { filter: "upcoming", limit: 100 } }), staleTime: 60_000 });
  const items = (list.data?.items ?? []).filter((e) => e.status === "published" && !e.ended && (e.viewer.canManage || e.viewer.host));
  return { items, query: list };
}
