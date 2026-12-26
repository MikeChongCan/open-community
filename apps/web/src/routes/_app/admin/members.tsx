import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { BanDialog, MemberPanel, RESTRICTIONS } from "@/components/moderation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { orpc } from "@/lib/api";
import { QueryState, EmptyState } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";
import { Users } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/admin/members")({ component: Members });

type State = "invited" | "pending" | "active" | "banned" | "deactivated";
const stateLabels: Record<State, MessageDescriptor> = {
  invited: msg({ message: "Invited", context: "member state" }),
  pending: msg({ message: "Pending", context: "member state" }),
  active: msg({ message: "Active", context: "member state" }),
  banned: msg({ message: "Banned", context: "member state" }),
  deactivated: msg({ message: "Deactivated", context: "member state" }),
};
const stateTone: Record<State, BadgeTone> = { invited: "neutral", pending: "warning", active: "neutral", banned: "danger", deactivated: "neutral" };
const roleLabels = { admin: msg`Admin`, moderator: msg`Moderator`, member: null } as const;

/** Admin: everyone in the community with where they are in joining (invited → pending → active, or banned). */
function Members() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [state, setState] = useState<State | undefined>();
  const list = useQuery(orpc.members.list.queryOptions({ input: { state, limit: 100 } }));
  const setStatus = useMutation(orpc.members.setStatus.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const setRole = useMutation(orpc.members.setRole.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const me = useQuery(orpc.me.get.queryOptions());
  const [banning, setBanning] = useState<{ id: string; displayName: string } | null>(null);
  const [details, setDetails] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-title">
          <Trans>Members</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Invited: invited but not signed in yet. Pending: signed up and answering the join questions or waiting for approval.</Trans>
        </p>
      </div>
      {me.data?.kind === "human" && me.data.role === "admin" && <ImportedHidden />}
      <DmSettings />
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant={state === undefined ? "selected" : "ghost"} onClick={() => setState(undefined)}>
          <Trans>All</Trans>
        </Button>
        {(["active", "invited", "pending", "banned"] as const).map((s) => (
          <Button key={s} size="sm" variant={state === s ? "selected" : "ghost"} onClick={() => setState(s)}>
            {i18n._(stateLabels[s])}
          </Button>
        ))}
      </div>
      {setStatus.error && <p className="text-sm text-destructive">{setStatus.error.message}</p>}
      {setRole.error && <p className="text-sm text-destructive">{setRole.error.message}</p>}
      {!list.data && <QueryState query={list} />}
      {list.isSuccess && list.data.items.length === 0 && <EmptyState icon={Users} title={t`No members`} noAction="The search above holds the way back" />}
      <div className="divide-y rounded-xl border empty:hidden">
        {list.data?.items.map((m) => {
          const role = roleLabels[m.role];
          const name = m.actor.displayName;
          return (
          <div key={m.actor.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
            <div className="min-w-40 flex-1 wrap-anywhere">
              <Link to="/access" search={{ actorId: m.actor.id }} className="font-medium hover:underline">
                {m.actor.displayName}
              </Link>
              {m.actor.kind === "agent" && (
                <AgentBadge className="ml-1" />
              )}
              {role && <span className="ml-1 text-meta text-muted-foreground">{i18n._(role)}</span>}
              <div className="truncate text-meta text-muted-foreground">
                @{m.actor.handle}
                {m.email && ` · ${m.email}`}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {RESTRICTIONS.filter((r) => m.restrictions[r.key]).map((r) => (
                <Badge key={r.key} className="hidden sm:inline-flex">
                  {r.label}
                </Badge>
              ))}
              <Badge tone={stateTone[m.state]}>{i18n._(stateLabels[m.state])}</Badge>
              {m.actor.kind === "human" && m.state === "active" && m.actor.id !== me.data?.id && (
                <select
                  aria-label={t`Role of ${name}`}
                  className="h-8 rounded-lg border border-input bg-transparent px-1.5 text-meta"
                  value={m.role}
                  disabled={setRole.isPending}
                  onChange={(e) => setRole.mutate({ actorId: m.actor.id, role: e.target.value as typeof m.role })}
                >
                  <option value="member">{t`Member`}</option>
                  <option value="moderator">{t`Moderator`}</option>
                  <option value="admin">{t`Admin`}</option>
                </select>
              )}
              {m.role === "member" && m.actor.kind === "human" && (
                <Button size="sm" variant="ghost" onClick={() => setDetails(m.actor.id)}>
                  <Trans context="verb">Restrict</Trans>
                </Button>
              )}
              {m.state === "banned" ? (
                <Button size="sm" variant="ghost" disabled={setStatus.isPending} onClick={() => setStatus.mutate({ actorId: m.actor.id, status: "active" })}>
                  <Trans>Unban</Trans>
                </Button>
              ) : (
                m.role !== "admin" &&
                m.actor.kind === "human" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setBanning(m.actor)}
                  >
                    <Trans context="verb">Ban</Trans>
                  </Button>
                )
              )}
            </div>
          </div>
          );
        })}
      </div>
      {banning && <BanDialog actor={banning} open onOpenChange={(o) => !o && setBanning(null)} />}
      {details && <MemberPanel actorId={details} isAdmin open onOpenChange={(o) => !o && setDetails(null)} />}
    </div>
  );
}

/** Community-wide DM rules: DMs on or off, and how long new members wait before DMing other members. */
function DmSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const update = useMutation(orpc.chat.updateCommunitySettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  const c = settings.data?.community;
  if (!c) return null;
  return (
    <section className="space-y-3 rounded-xl border p-5">
      <h2 className="text-body font-semibold">
        <Trans>Direct messages</Trans>
      </h2>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={c.dmsEnabled} disabled={update.isPending} onChange={(e) => update.mutate({ dmsEnabled: e.target.checked })} />
        <span>
          <Trans>Members can message each other</Trans>
          <span className="block text-meta text-muted-foreground">
            <Trans>When off, members can only message admins and moderators; existing conversations are hidden from members.</Trans>
          </span>
        </span>
      </label>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <Trans>Days a new member must wait before messaging other members (0 for no limit)</Trans>
        <input
          type="number"
          min={0}
          max={365}
          className="h-8 w-16 rounded-lg border border-input bg-transparent px-2"
          defaultValue={c.dmMinDaysSinceJoin}
          onBlur={(e) => {
            const days = Math.max(0, Math.min(365, Number(e.target.value) || 0));
            if (days !== c.dmMinDaysSinceJoin) update.mutate({ dmMinDaysSinceJoin: days });
          }}
        />
      </label>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </section>
  );
}

/** Imported members whose source directory visibility is unknown stay hidden; a human admin can list them all. */
function ImportedHidden() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const hidden = useQuery(orpc.members.importedHidden.queryOptions());
  const reveal = useMutation(
    orpc.members.revealImported.mutationOptions({
      onSuccess: ({ revealed }) => {
        setConfirming(false);
        queryClient.invalidateQueries();
        toast({ message: t`Made ${revealed} imported members visible` });
      },
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  const count = hidden.data?.count ?? 0;
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4 text-sm">
      <span className="min-w-0 flex-1">
        <Plural value={count} one="# imported member is hidden because their visibility is unknown" other="# imported members are hidden because their visibility is unknown" />
      </span>
      <Button size="sm" onClick={() => setConfirming(true)}>
        <Trans>Make all visible</Trans>
      </Button>
      {confirming && (
        <Dialog open onOpenChange={setConfirming} title={t`Make these imported members visible?`}
          description={t`${count} imported members who haven't claimed their accounts will appear in the member directory, marked "Unclaimed". Members explicitly set to hidden are not affected; they can decide for themselves once they claim their accounts. This is recorded in the audit log.`}>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              <Trans>Cancel</Trans>
            </Button>
            <Button disabled={reveal.isPending} onClick={() => reveal.mutate({})}>
              <Trans>Make all visible</Trans>
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
