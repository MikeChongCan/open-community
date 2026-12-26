import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Copy, Plug } from "lucide-react";
import { useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatFull } from "@terminus/client";
import { Button } from "@/components/ui/button";
import { EmptyState, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { orpc } from "@/lib/api";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/connected-apps")({ component: ConnectedAppsPage });

const when = (iso: string | null) => (iso ? formatFull(new Date(iso)) : "—");
const mcpUrl = () => `${window.location.origin}/mcp`;

/** Admin: OAuth apps (MCP clients) connected to this instance, who authorized them with which scopes, and revoking them. */
function ConnectedAppsPage() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const apps = useQuery({ ...orpc.oauthApps.list.queryOptions(), retry: false });
  // The app whose "revoke all & block" is waiting for a second click.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const revoke = useMutation(
    orpc.oauthApps.revoke.mutationOptions({
      onSuccess: (r) => {
        setConfirming(null);
        void queryClient.invalidateQueries({ queryKey: orpc.oauthApps.key() });
        const grants = r.revokedGrants;
        const tokens = r.revokedTokens;
        toast({ message: t`Revoked. Authorizations: ${grants}, tokens: ${tokens}` });
      },
    }),
  );

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Connected apps</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Apps (Claude, ChatGPT and others) connected to this community's MCP server through OAuth, who authorized them and which permissions they were granted.</Trans>
        </p>
      </div>

      <section className="space-y-2 rounded-xl border p-5 text-sm">
        <h2 className="font-semibold">
          <Trans>Connect an MCP client</Trans>
        </h2>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-input bg-muted/50 px-3 py-2">
          <code className="min-w-0 flex-1 truncate text-meta">{mcpUrl()}</code>
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              await navigator.clipboard?.writeText(mcpUrl()).catch(() => {});
              setCopied(true);
            }}
          >
            <Copy /> {copied ? t`Copied` : t`Copy`}
          </Button>
        </div>
        <p className="text-muted-foreground">
          <Trans>
            Add this MCP server address in Claude, ChatGPT or MCP Inspector. The client registers itself and takes you to the sign-in and authorization page, where you choose which permissions to grant. Only admins can grant admin permissions (admin:*).
          </Trans>
        </p>
      </section>

      {revoke.error && <p className="text-sm text-destructive">{revoke.error.message}</p>}

      <QueryState
        query={apps}
        isEmpty={(d) => d.items.length === 0}
        empty={<EmptyState icon={Plug} title={t`No connected apps yet`} description={t`Apps show up here once you connect them in an MCP client using the address above.`} noAction="Connecting happens in the other app" />}
      >
        {(data) => (
          <div className="space-y-4">
            {data.items.map((app) => {
              const registered = when(app.createdAt);
              return (
              <section key={app.clientId} className="space-y-3 rounded-xl border p-5">
                <div className="flex flex-wrap items-start gap-3">
                  {app.icon?.startsWith("https://") ? (
                    <img src={app.icon} alt="" className="size-10 shrink-0 rounded-lg border object-cover" />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Plug className="size-5" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="min-w-0 truncate font-semibold">{app.name ?? app.clientId}</h2>
                      {app.disabled && (
                        <Badge tone="danger">
                          <Trans>Blocked</Trans>
                        </Badge>
                      )}
                    </div>
                    <div className="text-meta break-words text-muted-foreground">
                      {app.name && <code className="mr-2 break-all">{app.clientId}</code>}
                      {app.uri && (
                        <a href={app.uri} target="_blank" rel="noreferrer" className="mr-2 break-all hover:underline">
                          {app.uri}
                        </a>
                      )}
                      <Trans>Registered {registered}</Trans>
                    </div>
                  </div>
                  {!app.disabled &&
                    (confirming === app.clientId ? (
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-destructive">
                          <Trans>Everyone's authorizations and tokens stop working right away, and this app can't connect again.</Trans>
                        </span>
                        <Button size="sm" variant="destructive" disabled={revoke.isPending} onClick={() => revoke.mutate({ clientId: app.clientId, disable: true })}>
                          <Trans>Confirm revoke and block</Trans>
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                          <Trans>Cancel</Trans>
                        </Button>
                      </div>
                    ) : (
                      <Button size="sm" variant="outline" onClick={() => setConfirming(app.clientId)}>
                        <Trans>Revoke all and block</Trans>
                      </Button>
                    ))}
                </div>

                {app.grants.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    <Trans>Nobody has authorized this app yet.</Trans>
                  </p>
                ) : (
                  <div className="divide-y rounded-xl border">
                    {app.grants.map((g, i) => {
                      const connected = when(g.connectedAt);
                      const tokens = g.activeRefreshTokens;
                      const lastUsed = when(g.lastUsedAt);
                      return (
                      <div key={g.userId ?? i} className="flex flex-wrap items-start gap-3 px-4 py-3 text-sm">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div>
                            <span className="font-medium">{g.userName ?? t`Unknown user`}</span>
                            {g.userEmail && <span className="ml-2 break-all text-muted-foreground">{g.userEmail}</span>}
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {g.scopes.map((s) => (
                              <span key={s} className={`rounded-sm px-1.5 py-0.5 font-mono text-xs ${s.startsWith("admin:") ? "bg-warning-surface text-warning" : "bg-muted"}`}>
                                {s}
                              </span>
                            ))}
                          </div>
                          <div className="text-meta text-muted-foreground">
                            <Trans>
                              Connected {connected} · Active refresh tokens: {tokens} · Last used {lastUsed}
                            </Trans>
                          </div>
                        </div>
                        {g.userId && (
                          <Button size="sm" variant="ghost" disabled={revoke.isPending} onClick={() => revoke.mutate({ clientId: app.clientId, userId: g.userId! })}>
                            <Trans>Revoke this person's authorization</Trans>
                          </Button>
                        )}
                      </div>
                      );
                    })}
                  </div>
                )}
              </section>
              );
            })}
          </div>
        )}
      </QueryState>
    </div>
  );
}
