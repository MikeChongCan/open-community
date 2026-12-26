import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import type { MessageDescriptor } from "@lingui/core";
import { msg, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { intlTag, formatDateTime } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { QueryState } from "@/components/ui/states";

/** `?actorId=` lets admins look at another member's access. */
export const Route = createFileRoute("/_app/access")({
  validateSearch: (search: Record<string, unknown>) => ({ actorId: typeof search.actorId === "string" ? search.actorId : undefined }),
  component: Access,
});

const SOURCE: Record<string, MessageDescriptor> = { manual: msg`Joined manually`, access_group: msg`Access group`, import: msg`Imported in migration` };
const GRANT: Record<string, MessageDescriptor> = {
  manual: msg`Added by an admin`,
  default: msg`Default access`,
  invite: msg`Invite link`,
  import: msg`Imported in migration`,
  paywall: msg`Paid`,
  self: msg`Joined free`,
  purchase: msg`Purchased`,
};

function historyLabel(action: string, group: string | undefined) {
  const name = group ?? "";
  switch (action) {
    case "accessGroups.addMember":
      return t`Added to access group "${name}"`;
    case "accessGroups.removeMember":
      return t`Removed from access group "${name}"`;
    case "accessGroups.setSpaces":
      return t`Spaces changed in access group "${name}"`;
    case "accessGroups.delete":
      return t`Access group "${name}" was deleted`;
    case "spaces.join":
      return t`Joined a space`;
    case "spaces.leave":
      return t`Left a space`;
    case "join.approve":
      return t`Join request approved`;
    default:
      return action;
  }
}

const date = (d: Date) => formatDateTime(d, { dateStyle: "medium", timeStyle: "short" });
const list = (items: string[]) => new Intl.ListFormat(intlTag(), { type: "conjunction" }).format(items);

function Access() {
  const { t } = useLingui();
  const { actorId } = Route.useSearch();
  const queryClient = useQueryClient();
  const mine = useQuery({ ...orpc.access.mine.queryOptions(), enabled: !actorId });
  const other = useQuery({ ...orpc.access.member.queryOptions({ input: { actorId: actorId! } }), enabled: !!actorId });
  const access = actorId ? other : mine;
  const leave = useMutation(orpc.spaces.leave.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const data = access.data;
  const memberName = data?.actor.displayName ?? "";

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">{actorId ? t`Access for ${memberName}` : t`My access`}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Where access to each space comes from. Spaces granted by an access group can't be left; an admin changes the access group instead.</Trans>
        </p>
      </div>
      {!access.data && <QueryState query={access} />}

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">
          <Trans>Spaces</Trans>
        </h2>
        {data?.spaces.length === 0 && <p className="text-sm text-muted-foreground"><Trans>Not in any spaces yet.</Trans></p>}
        {data?.spaces.map((row) => (
          <div key={row.space.id} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
            <div className="min-w-0">
              <Link to="/spaces/$spaceId" params={{ spaceId: row.space.id }} className="font-medium break-words hover:underline">
                {row.space.emoji ?? "#"} {row.space.name}
              </Link>
              <div className="text-muted-foreground">
                <SpaceSource source={row.source} groups={row.accessGroups.map((g) => g.name)} /> · {date(row.joinedAt)}
              </div>
            </div>
            {!actorId &&
              (row.canLeave ? (
                <Button size="sm" variant="outline" disabled={leave.isPending} onClick={() => leave.mutate({ spaceId: row.space.id })}>
                  <Trans>Leave</Trans>
                </Button>
              ) : (
                <span className="flex shrink-0 items-center gap-1 text-meta text-muted-foreground">
                  <Lock className="size-3 shrink-0" /> <Trans>Granted by access group</Trans>
                </span>
              ))}
          </div>
        ))}
        {leave.error && <p className="text-sm text-destructive">{leave.error.message}</p>}
      </section>

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">
          <Trans>Access groups</Trans>
        </h2>
        {data?.accessGroups.length === 0 && <p className="text-sm text-muted-foreground"><Trans>Not in any access groups.</Trans></p>}
        {data?.accessGroups.map((g) => (
          <div key={g.id} className="rounded-lg border p-3 text-sm">
            <span className="font-medium">{g.name}</span>
            <span className="text-muted-foreground">
              {" "}
              · {GRANT[g.source] ? t(GRANT[g.source]!) : g.source} · {date(g.addedAt)}
            </span>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">
          <Trans>Change history</Trans>
        </h2>
        {data?.history.length === 0 && <p className="text-sm text-muted-foreground"><Trans>No history yet.</Trans></p>}
        {data?.history.map((h) => (
          <div key={h.id} className="rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap justify-between gap-x-2">
              <span className="min-w-0 font-medium">{historyLabel(h.action, h.accessGroup?.name)}</span>
              <span className="shrink-0 text-muted-foreground">{date(h.at)}</span>
            </div>
            {h.gained.length > 0 && <div className="text-muted-foreground">{t`Gained: ${list(h.gained.map((x) => x.name))}`}</div>}
            {h.lost.length > 0 && <div className="text-muted-foreground">{t`Lost: ${list(h.lost.map((x) => x.name))}`}</div>}
            {h.by && (
              <div className="text-meta text-muted-foreground">
                <HistoryActor name={h.by.displayName} isAgent={h.by.kind === "agent"} agent={h.viaAgent?.displayName} />
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

/** How a member got into a space: through access groups (and maybe also by hand) or one direct source. */
function SpaceSource({ source, groups }: { source: string; groups: string[] }) {
  const { t } = useLingui();
  if (!groups.length) return <>{SOURCE[source] ? t(SOURCE[source]!) : source}</>;
  const names = list(groups);
  return source === "manual" ? <Trans>Through access groups: {names} (also joined manually)</Trans> : <Trans>Through access groups: {names}</Trans>;
}

function HistoryActor({ name, isAgent, agent }: { name: string; isAgent: boolean; agent?: string }) {
  if (isAgent) return agent ? <Trans>By {name} (Agent) via {agent}</Trans> : <Trans>By {name} (Agent)</Trans>;
  return agent ? <Trans>By {name} via {agent}</Trans> : <Trans>By {name}</Trans>;
}
