import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RowIcon } from "@/components/ui/row-icon";
import { orpc } from "@/lib/api";
import { membershipChanged } from "@/lib/refresh";
import { Trans, useLingui } from "@lingui/react/macro";

export const Route = createFileRoute("/_app/spaces/")({ component: BrowseSpaces });

/** Every space the member can see, including ones the sidebar does not list (hidden, or not joined). */
function BrowseSpaces() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => membershipChanged(queryClient) }));
  const groups = [...(sidebar.data?.groups ?? []), { id: null, name: t`Other spaces` }];

  return (
    <div className="space-y-6">
      <h1 className="text-title">
        <Trans>Browse spaces</Trans>
      </h1>
      {groups.map((group) => {
        const spaces = sidebar.data?.spaces.filter((s) => s.groupId === group.id) ?? [];
        if (spaces.length === 0) return null;
        return (
          <section key={group.id ?? "none"} className="space-y-2">
            <h2 className="text-sm font-medium text-muted-foreground">{group.name}</h2>
            <div className="divide-y rounded-xl border">
              {spaces.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-3 p-3">
                  <Link to="/spaces/$spaceId" params={{ spaceId: s.id }} className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2.5 text-sm font-medium">
                      <RowIcon emoji={s.emoji ?? "#"} /> <span className="min-w-0 truncate">{s.name}</span>
                      {s.visibility !== "open" && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label={t`Private`} />}
                    </div>
                    {s.description && <p className="truncate pl-7.5 text-meta text-muted-foreground">{s.description}</p>}
                  </Link>
                  {s.isMember ? (
                    <span className="shrink-0 text-meta text-muted-foreground">{t({ message: "Joined", context: "membership status" })}</span>
                  ) : s.visibility === "open" ? (
                    <Button size="sm" variant="outline" disabled={join.isPending} onClick={() => join.mutate({ spaceId: s.id })}>
                      <Trans>Join</Trans>
                    </Button>
                  ) : (
                    <Link to="/spaces/$spaceId" params={{ spaceId: s.id }} className="shrink-0 text-meta text-accent-foreground hover:underline">
                      <Trans>Ask to join</Trans>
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
