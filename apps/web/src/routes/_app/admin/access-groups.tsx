import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, Plus, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { commerce, commerceKeys } from "@/lib/commerce";
import { inputClass } from "@/components/ui/input";
import { QueryState, EmptyState } from "@/components/ui/states";
import { selectedClass } from "@/components/ui/selected";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/access-groups")({ component: AccessGroups });

type Group = NonNullable<ReturnType<typeof useGroups>["data"]>["items"][number];
const useGroups = () => useQuery(orpc.accessGroups.list.queryOptions());

/** Stripe subscriptions still charging for this group (0 without the commerce module or a listing). */
function useChargingSubscriptions(accessGroupId: string) {
  const chargeable = useQuery({ queryKey: commerceKeys.groups, queryFn: () => commerce.groups(), retry: false });
  return chargeable.data?.items.find((g) => g.accessGroupId === accessGroupId)?.chargingSubscriptions ?? 0;
}


/** Admin: access groups bundle spaces (static) or whole space groups (dynamic) and hand them to members. */
function AccessGroups() {
  const { t } = useLingui();
  const groups = useGroups();
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const current = groups.data?.items.find((g) => g.id === selected);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-title">
            <Trans>Access groups</Trans>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            <Trans>Grant members a bundle of spaces. Member roles don't change, and access adds to each space's own visibility.</Trans>
          </p>
        </div>
        <Button size="sm" onClick={() => setSelected("new")}>
          <Plus /> <Trans context="verb">New</Trans>
        </Button>
      </div>
      {!groups.data && <QueryState query={groups} />}
      {groups.isSuccess && groups.data.items.length === 0 && selected !== "new" && (
        <EmptyState icon={ShieldCheck} title={t`No access groups yet`} description={t`Create one to bundle spaces such as a paid area or course area for the right members.`} noAction="The create button is on this page" />
      )}
      <div className="space-y-2">
        {groups.data?.items.map((g) => {
          const spaces = g.spaceIds.length;
          const spaceGroups = g.spaceGroupIds.length;
          const members = g.memberCount;
          return (
          <button
            key={g.id}
            type="button"
            onClick={() => setSelected(g.id === selected ? null : g.id)}
            className={cn("block w-full rounded-lg border p-3 text-left text-sm hover:bg-muted", g.id === selected && selectedClass)}
          >
            <span className="font-medium break-words">{g.name}</span>
            {g.isDefault && (
              <Badge className="ml-2">
                <Trans context="access group">Default</Trans>
              </Badge>
            )}
            <span className={cn("font-normal", g.id !== selected && "text-muted-foreground")}>
              {" "}
              · <Plural value={spaces} one="# space" other="# spaces" /> · <Plural value={spaceGroups} one="# space group" other="# space groups" /> ·{" "}
              <Plural value={members} one="# member" other="# members" />
            </span>
          </button>
          );
        })}
      </div>
      {selected === "new" && <GroupEditor key="new" onDone={(id) => setSelected(id)} />}
      {current && <GroupEditor key={current.id} group={current} onDone={(id) => setSelected(id)} />}
      {current && <GroupMembers key={`m-${current.id}`} group={current} />}
    </div>
  );
}

function GroupEditor({ group, onDone }: { group?: Group; onDone: (id: string | null) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const charging = useChargingSubscriptions(group?.id ?? "");
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [isDefault, setIsDefault] = useState(group?.isDefault ?? false);
  const [spaceIds, setSpaceIds] = useState<string[]>(group?.spaceIds ?? []);
  const [spaceGroupIds, setSpaceGroupIds] = useState<string[]>(group?.spaceGroupIds ?? []);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const invalidate = () => queryClient.invalidateQueries();
  const opts = { onError: (e: Error) => setError(e.message) };
  const create = useMutation(orpc.accessGroups.create.mutationOptions(opts));
  const update = useMutation(orpc.accessGroups.update.mutationOptions(opts));
  const setSpaces = useMutation(orpc.accessGroups.setSpaces.mutationOptions(opts));
  const remove = useMutation(orpc.accessGroups.delete.mutationOptions(opts));
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const save = async () => {
    setError(null);
    if (group) {
      await update.mutateAsync({ accessGroupId: group.id, name, description: description || null, isDefault });
      await setSpaces.mutateAsync({ accessGroupId: group.id, spaceIds, spaceGroupIds });
      await invalidate();
    } else {
      const created = await create.mutateAsync({ name, description: description || null, isDefault, spaceIds, spaceGroupIds });
      await invalidate();
      onDone(created.id);
    }
  };
  const busy = create.isPending || update.isPending || setSpaces.isPending || remove.isPending;
  const ungrouped = sidebar.data?.spaces.filter((s) => !s.groupId) ?? [];

  return (
    <div className="space-y-4 rounded-xl border p-4">
      <h2 className="text-h2 font-semibold">{group ? t`Edit access group` : t`New access group`}</h2>
      <Field label={t`Name`}>
        <input className={inputClass} placeholder={t`Name, for example: Paid members`} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t`Description (optional)`}>
        <textarea className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
        <Trans>Default access group: new members join it automatically</Trans>
      </label>

      <div className="space-y-3">
        <div className="text-sm font-medium">
          <Trans>Included spaces</Trans>
        </div>
        {sidebar.data?.groups.map((sg) => {
          const whole = spaceGroupIds.includes(sg.id);
          const groupName = sg.name;
          return (
            <div key={sg.id} className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
              <label className="flex items-start gap-2 font-medium">
                <input type="checkbox" className="mt-1 shrink-0" checked={whole} onChange={() => setSpaceGroupIds(toggle(spaceGroupIds, sg.id))} />
                <span className="min-w-0">
                  <Trans>{groupName}: the whole space group</Trans>{" "}
                  <span className="font-normal text-muted-foreground">
                    <Trans>(dynamic, spaces created later are included too)</Trans>
                  </span>
                </span>
              </label>
              {sidebar.data.spaces
                .filter((s) => s.groupId === sg.id)
                .map((s) => (
                  <label key={s.id} className={`ml-6 flex items-center gap-2 ${whole ? "text-muted-foreground" : ""}`}>
                    <input
                      type="checkbox"
                      disabled={whole}
                      checked={whole || spaceIds.includes(s.id)}
                      onChange={() => setSpaceIds(toggle(spaceIds, s.id))}
                    />
                    {s.emoji ?? "#"} {s.name}
                  </label>
                ))}
            </div>
          );
        })}
        {ungrouped.map((s) => (
          <label key={s.id} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={spaceIds.includes(s.id)} onChange={() => setSpaceIds(toggle(spaceIds, s.id))} />
            {s.emoji ?? "#"} {s.name}
          </label>
        ))}
        <p className="text-meta text-muted-foreground">
          <Trans>Picking individual spaces is static. When a space is removed, members who had it only through this access group lose access; members who joined it themselves keep it.</Trans>
        </p>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {group && confirmDelete && charging > 0 && (
        <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
          <Plural
            value={charging}
            one="# subscription to this group is still being charged. Deleting the group does not cancel it; cancel it in Stripe first."
            other="# subscriptions to this group are still being charged. Deleting the group does not cancel them; cancel them in Stripe first."
          />
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-2">
        {group ? (
          confirmDelete ? (
            <div className="flex flex-wrap items-center gap-2">
              {charging > 0 && (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                  <Trans>I understand</Trans>
                </label>
              )}
              <Button
                variant="destructive"
                size="sm"
                disabled={busy || (charging > 0 && !understood)}
                onClick={async () => {
                  await remove.mutateAsync({ accessGroupId: group.id });
                  await invalidate();
                  onDone(null);
                }}
              >
                <Trans>Delete</Trans>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setConfirmDelete(false);
                  setUnderstood(false);
                }}
              >
                <Trans>Cancel</Trans>
              </Button>
            </div>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={async () => {
                if (charging > 0) {
                  setConfirmDelete(true);
                  return;
                }
                const name = group.name;
                if (!(await askToConfirm({ title: t`Delete the access group "${name}"?`, description: t`Members lose the spaces only it granted.`, action: t`Delete access group` }))) return;
                void remove.mutateAsync({ accessGroupId: group.id }).then(async () => {
                  await invalidate();
                  onDone(null);
                });
              }}
            >
              <Trans>Delete</Trans>
            </Button>
          )
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onDone(null)}>
            <Trans>Cancel</Trans>
          </Button>
        )}
        <Button size="sm" disabled={busy || !name.trim()} onClick={() => save().catch(() => {})}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </div>
  );
}

function GroupMembers({ group }: { group: Group }) {
  const { t } = useLingui();
  const count = group.memberCount;
  const queryClient = useQueryClient();
  const members = useQuery(orpc.accessGroups.members.queryOptions({ input: { accessGroupId: group.id, limit: 100 } }));
  const [handles, setHandles] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [group.id]);
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => setError(e.message) };
  const add = useMutation(orpc.accessGroups.addMembers.mutationOptions(opts));
  const remove = useMutation(orpc.accessGroups.removeMember.mutationOptions(opts));
  const list = handles.split(/[\s,，]+/).filter(Boolean);

  return (
    <div className="space-y-3 rounded-xl border p-4">
      <h2 className="text-h2 font-semibold">
        <Trans>Members ({count})</Trans>
      </h2>
      <div className="flex flex-wrap gap-2 sm:flex-nowrap">
        <input aria-label={t`Usernames to add`} className={inputClass} placeholder={t`Enter usernames separated by spaces, for example @mia`} value={handles} onChange={(e) => setHandles(e.target.value)} />
        <Button
          size="sm"
          className="h-auto"
          disabled={list.length === 0 || add.isPending}
          onClick={() => {
            setError(null);
            add.mutate({ accessGroupId: group.id, handles: list }, { onSuccess: () => setHandles("") });
          }}
        >
          <Trans>Add</Trans>
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {members.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          <Trans>No members yet.</Trans>
        </p>
      )}
      {members.data?.items.map((m) => (
        <div key={m.actor.id} className="flex items-center justify-between gap-2 text-sm">
          <Link to="/access" search={{ actorId: m.actor.id }} className="flex min-w-0 items-center gap-1 hover:underline">
            {m.actor.kind === "agent" && <Bot className="size-4 shrink-0" />}
            <span className="truncate">
              {m.actor.displayName} <span className="text-muted-foreground">@{m.actor.handle}</span>
            </span>
          </Link>
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            title={m.source === "purchase" ? t`This member paid for this group` : undefined}
            onClick={async () => {
              setError(null);
              if (
                m.source === "purchase" &&
                !(await askToConfirm({
                  title: t`Remove a member who paid for this group?`,
                  description: t`They will be added back at the next sync while their subscription or purchase is active. Cancel or refund it in Stripe to remove them for good.`,
                  action: t`Remove member`,
                }))
              )
                return;
              remove.mutate({ accessGroupId: group.id, actorId: m.actor.id });
            }}
          >
            <Trans>Remove</Trans>
          </Button>
        </div>
      ))}
      <p className="text-meta text-muted-foreground">
        <Trans>Removing a member only takes back the spaces this access group controls; spaces they joined themselves or got from other access groups stay. Agents get read-only access through access groups.</Trans>
      </p>
    </div>
  );
}
