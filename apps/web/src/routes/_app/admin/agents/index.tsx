import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Inbox, Plus, Workflow } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { Field } from "@/components/ui/field";
import { AgentApprovalCards, AgentStatsCards, ConnectionInfo } from "@/components/agents";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, inputClass } from "@/components/members";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/agents/")({ component: AgentsAdmin });

/** Admin: the community's agents (design v0.4 "Admin: Agent management"), their numbers, approval cards and how to connect one. */
function AgentsAdmin() {
  const { t } = useLingui();
  const list = useQuery(orpc.agents.list.queryOptions());
  const stats = useQuery(orpc.agents.analytics.queryOptions({ input: { days: 30 } }));
  const [creating, setCreating] = useState(false);
  if (list.isError)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>Only admins can manage Agents.</Trans>
      </p>
    );
  const pending = list.data?.pendingApprovals;
  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="font-sans font-semibold text-title">Agent</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <Trans>Agents are community members and follow the same permissions as people. Set what they can do, what they can see and who approves their actions.</Trans>
          </p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus /> <Trans>Create Agent</Trans>
        </Button>
      </div>
      <div className="flex flex-wrap gap-2 text-sm">
        <Link to="/admin/ai-inbox" search={{ status: undefined }} className={cn(buttonVariants({ variant: "outline", size: "wrap" }))}>
          <Inbox className="size-4 shrink-0" /> <Trans>AI inbox: view conversations and take over</Trans>
        </Link>
        <Link to="/admin/workflows" className={buttonVariants({ variant: "outline", size: "sm" })}>
          <Workflow className="size-4 shrink-0" /> <Trans>Workflows</Trans>
        </Link>
      </div>

      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="bg-sidebar text-left text-meta text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">
                <Trans>Agent</Trans>
              </th>
              <th className="px-4 py-2.5 font-medium whitespace-nowrap">
                <Trans>Type</Trans>
              </th>
              <th className="px-4 py-2.5 font-medium whitespace-nowrap">
                <Trans>Owner</Trans>
              </th>
              <th className="px-4 py-2.5 font-medium whitespace-nowrap">
                <Trans>Scopes</Trans>
              </th>
              <th className="px-4 py-2.5 text-right font-medium">
                <Trans>Actions this week</Trans>
              </th>
              <th className="px-4 py-2.5 font-medium whitespace-nowrap">
                <Trans>Status</Trans>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {list.data?.items.map((a) => (
              <tr key={a.id} className="hover:bg-muted/40">
                <td className="px-4 py-3">
                  <Link to="/admin/agents/$agentId" params={{ agentId: a.id }} search={{ tab: undefined }} className="flex items-center gap-2.5">
                    <ActorAvatar actor={{ ...a, kind: "agent" }} size={32} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-medium">
                        {a.displayName} <AgentBadge />
                        {a.isAssistant && (
                          <Badge>
                            <Trans comment="Badge on the agent that answers the members' Ask AI entry">Ask AI</Trans>
                          </Badge>
                        )}
                      </span>
                      <span className="block truncate text-meta text-muted-foreground">{a.description ?? a.headline ?? `@${a.handle}`}</span>
                    </span>
                  </Link>
                </td>
                <td className="px-4 py-3 text-muted-foreground">{a.isBuiltin ? t`Built-in` : a.keyCount > 0 ? t`External · MCP` : t`Custom`}</td>
                <td className="px-4 py-3">{a.owner?.displayName ?? "—"}</td>
                <td className="max-w-56 truncate px-4 py-3 font-mono text-meta text-muted-foreground" title={a.scopes.join(" · ")}>
                  {a.scopes.length ? a.scopes.join(" · ") : t`No API key`}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">{a.actionsThisWeek}</td>
                <td className="px-4 py-3">
                  <Badge tone={a.status === "active" ? "success" : "neutral"}>
                    {a.status === "active" ? t`Running` : t`Paused`}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.data && <QueryState compact query={list} />}
        {list.data?.items.length === 0 && <EmptyState compact title={t`No Agents yet`} noAction="The create button is on this page" />}
      </div>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Last 30 days</Trans>
        </h2>
        {stats.data && <AgentStatsCards stats={stats.data.totals} minutesPerAnswer={stats.data.minutesPerAnswer} />}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">
          <Trans>Direct messages awaiting approval</Trans> {pending ? <span className="text-muted-foreground">{pending}</span> : null}
        </h2>
        <AgentApprovalCards />
      </section>

      {list.data && <ConnectionInfo connection={list.data.connection} />}
      <CreateAgentDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function CreateAgentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [form, setForm] = useState({ displayName: "", handle: "", description: "", bio: "" });
  const create = useMutation(
    orpc.agents.create.mutationOptions({
      onSuccess: (agent) => {
        queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
        onOpenChange(false);
        navigate({ to: "/admin/agents/$agentId", params: { agentId: agent.id }, search: { tab: undefined } });
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ displayName: form.displayName, handle: form.handle, description: form.description || null, bio: form.bio || null });
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Create Agent`}
      description={t`After creating it you can set permissions, approval rules and quotas, and issue API keys. By default it doesn't comment on posts someone has already answered.`}>
      <form className="space-y-3" onSubmit={submit}>
        <Field label={t`Name`}>
          <input className={inputClass} placeholder={t`Name, for example: Ava`} required maxLength={100} value={form.displayName} onChange={set("displayName")} />
        </Field>
        <Field label={t`Username (lowercase letters, numbers, - or _)`}>
          <input className={inputClass} required pattern="[a-z0-9_\-]{2,40}" value={form.handle} onChange={set("handle")} />
        </Field>
        <Field label={t`Purpose`}>
          <input className={inputClass} placeholder={t`Purpose, for example: community Q&A`} maxLength={2000} value={form.description} onChange={set("description")} />
        </Field>
        <Field label={t`Bio (members see it in Ask AI and on the profile page)`}>
          <textarea className={inputClass} rows={3} value={form.bio} onChange={set("bio")} />
        </Field>
        {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" disabled={create.isPending}>
            <Trans>Create</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
