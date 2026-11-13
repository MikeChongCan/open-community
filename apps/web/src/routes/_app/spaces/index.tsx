import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/spaces/")({ component: BrowseSpaces });

/** Every space the member can see, including ones the sidebar does not list (hidden, or not joined). */
function BrowseSpaces() {
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const groups = [...(sidebar.data?.groups ?? []), { id: null, name: "其他空间" }];

  return (
    <div className="space-y-6">
      <h1 className="text-title">浏览空间</h1>
      {groups.map((group) => {
        const spaces = sidebar.data?.spaces.filter((s) => s.groupId === group.id) ?? [];
        if (spaces.length === 0) return null;
        return (
          <section key={group.id ?? "none"} className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">{group.name}</h2>
            <div className="divide-y rounded-2xl border">
              {spaces.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-3 p-3">
                  <Link to="/spaces/$spaceId" params={{ spaceId: s.id }} className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span>{s.emoji ?? "#"}</span> {s.name}
                      {s.visibility !== "open" && <Lock className="size-3.5 text-muted-foreground" aria-label="私密" />}
                    </div>
                    {s.description && <p className="truncate text-xs text-muted-foreground">{s.description}</p>}
                  </Link>
                  {s.isMember ? (
                    <span className="text-xs text-muted-foreground">已加入</span>
                  ) : s.visibility === "open" ? (
                    <Button size="sm" variant="outline" disabled={join.isPending} onClick={() => join.mutate({ spaceId: s.id })}>
                      加入
                    </Button>
                  ) : (
                    <Link to="/spaces/$spaceId" params={{ spaceId: s.id }} className="text-xs text-accent-foreground hover:underline">
                      申请加入
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
