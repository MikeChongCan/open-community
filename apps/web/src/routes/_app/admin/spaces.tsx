import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, EyeOff, GripVertical, Lock, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDate } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { client, orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { QueryState } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";
import { askToConfirm } from "@/components/ui/confirm-dialog";
import { toast, undoToast } from "@/components/ui/toast";

/** `?spaceId=` opens a space's settings (`new` for a new space). */
export const Route = createFileRoute("/_app/admin/spaces")({
  validateSearch: (search: Record<string, unknown>) => ({ spaceId: typeof search.spaceId === "string" ? search.spaceId : undefined }),
  component: AdminSpaces,
});

type Sidebar = NonNullable<ReturnType<typeof useSidebar>["data"]>;
type SpaceRow = Sidebar["spaces"][number];
type Group = Sidebar["groups"][number];
const useSidebar = () => useQuery(orpc.spaces.list.queryOptions());

const VISIBILITY = { open: msg({ message: "Open", context: "space visibility" }), private: msg`Private`, secret: msg`Secret` } as const;
const VISIBILITY_HINT = {
  open: msg`Visible to all members, who can join, leave and rejoin on their own.`,
  private: msg`Non-members only see the name and description (a locked page) and can ask to join; people can also be added by an admin, an access group or an invite link. Someone who leaves or is removed can't come back on their own.`,
  secret: msg`Only members can see it; for everyone else it doesn't exist in the sidebar, search, mentions or notifications.`,
} as const;
const TYPES = { posts: msg`Posts`, chat: msg`Chat`, events: msg`Events`, course: msg`Course`, images: msg`Images`, members: msg`Members` } as const;

const move = <T,>(list: T[], i: number, by: -1 | 1) => {
  const next = [...list];
  const j = i + by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

/** Admin: space groups and spaces (order, visibility, sidebar placement), members of a space, and the 30-day trash. */
function AdminSpaces() {
  const { t } = useLingui();
  const { spaceId } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const sidebar = useSidebar();
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => setError(e.message) };
  const reorder = useMutation(orpc.spaces.reorder.mutationOptions(opts));
  const reorderGroups = useMutation(orpc.spaceGroups.reorder.mutationOptions(opts));
  const createGroup = useMutation(orpc.spaceGroups.create.mutationOptions(opts));
  const settings = useMutation(orpc.spaces.updateSidebarSettings.mutationOptions(opts));
  const select = (id: string | undefined) => navigate({ to: "/admin/spaces", search: { spaceId: id } });

  const data = sidebar.data;
  const groups = data?.groups ?? [];
  const sections: { group: Group | null; spaces: SpaceRow[] }[] = [
    { group: null, spaces: data?.spaces.filter((s) => !s.groupId) ?? [] },
    ...groups.map((g) => ({ group: g, spaces: data?.spaces.filter((s) => s.groupId === g.id) ?? [] })),
  ];
  const current = data?.spaces.find((s) => s.id === spaceId);
  // Drag to reorder (design: "drag to reorder space groups and spaces"): spaces within or across groups, and groups among themselves.
  // The arrow buttons stay for keyboards and touch screens.
  const [drag, setDrag] = useState<{ kind: "space" | "group"; id: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dropSpace = (groupId: string | null, beforeId: string | null) => {
    if (drag?.kind !== "space") return;
    const target = (data?.spaces ?? []).filter((x) => (x.groupId ?? null) === groupId && x.id !== drag.id).map((x) => x.id);
    const at = beforeId ? target.indexOf(beforeId) : -1;
    target.splice(at < 0 ? target.length : at, 0, drag.id);
    reorder.mutate({ groupId, spaceIds: target });
  };
  const dropGroup = (beforeId: string) => {
    if (drag?.kind !== "group" || drag.id === beforeId) return;
    const ids = groups.map((g) => g.id).filter((id) => id !== drag.id);
    ids.splice(ids.indexOf(beforeId), 0, drag.id);
    reorderGroups.mutate({ spaceGroupIds: ids });
  };
  const endDrag = () => (setDrag(null), setOver(null));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-title">
          <Trans>Spaces and space groups</Trans>
        </h1>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => createGroup.mutate({ name: t`New space group` })}>
            <Plus /> <Trans>Space group</Trans>
          </Button>
          <Button size="sm" onClick={() => select("new")}>
            <Plus /> <Trans>Space</Trans>
          </Button>
        </div>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {!sidebar.data && <QueryState query={sidebar} />}
      {data && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 shrink-0" checked={data.sidebarJoinedOnly} onChange={(e) => settings.mutate({ joinedOnly: e.target.checked })} />
          <Trans>Show only the spaces a member has joined in the sidebar (the rest are under "Browse spaces")</Trans>
        </label>
      )}

      {spaceId === "new" && <SpaceEditor key="new" groups={groups} onDone={select} />}
      {current && <SpaceEditor key={current.id} space={current} groups={groups} onDone={select} />}

      <div className="space-y-4">
        {sections.map(({ group, spaces }) => {
          const gi = group ? groups.indexOf(group) : -1;
          if (!group && spaces.length === 0) return null;
          return (
            <section
              key={group?.id ?? "none"}
              className={cn("space-y-2 rounded-xl border p-4 transition-colors", over === (group?.id ?? "none") && "border-primary bg-accent/40")}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                setOver(group?.id ?? "none");
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                if (drag?.kind === "space") dropSpace(group?.id ?? null, null);
                else if (drag?.kind === "group" && group) dropGroup(group.id);
                endDrag();
              }}
            >
              {group ? (
                <div className="flex items-start gap-1">
                  <span
                    draggable
                    onDragStart={(e) => (e.dataTransfer.setData("text/plain", group.id), setDrag({ kind: "group", id: group.id }))}
                    onDragEnd={endDrag}
                    className="mt-1 cursor-grab text-muted-foreground active:cursor-grabbing"
                    aria-label={t`Drag to reorder space group`}
                    title={t`Drag to reorder`}
                  >
                    <GripVertical className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <GroupHeader
                      group={group}
                      onMove={(by) => reorderGroups.mutate({ spaceGroupIds: move(groups, gi, by).map((g) => g.id) })}
                      onError={setError}
                    />
                  </div>
                </div>
              ) : (
                <div className="text-sm font-medium text-muted-foreground">
                  <Trans>Ungrouped</Trans>
                </div>
              )}
              {spaces.length === 0 && <p className="text-sm text-muted-foreground"><Trans>Empty space group. Drag spaces here, or choose it when creating a space.</Trans></p>}
              {spaces.map((s, i) => (
                <div
                  key={s.id}
                  draggable
                  onDragStart={(e) => (e.stopPropagation(), e.dataTransfer.setData("text/plain", s.id), setDrag({ kind: "space", id: s.id }))}
                  onDragEnd={endDrag}
                  onDragOver={(e) => {
                    if (drag?.kind !== "space") return;
                    e.preventDefault();
                    e.stopPropagation();
                    setOver(s.id);
                  }}
                  onDrop={(e) => {
                    if (drag?.kind !== "space") return;
                    e.preventDefault();
                    e.stopPropagation();
                    dropSpace(s.groupId ?? null, s.id);
                    endDrag();
                  }}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border border-transparent px-2 py-1.5 text-sm",
                    s.id === spaceId && "bg-control-selected text-control-selected-foreground",
                    drag?.id === s.id && "opacity-40",
                    over === s.id && drag?.id !== s.id && "border-t-primary",
                  )}
                >
                  <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
                  <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => select(s.id)}>
                    {s.emoji ?? "#"} {s.name}
                  </button>
                  {s.visibility !== "open" && (
                    <span className={cn("flex shrink-0 items-center gap-1 text-meta", s.id !== spaceId && "text-muted-foreground")}>
                      <Lock className="size-3" /> {t(VISIBILITY[s.visibility])}
                    </span>
                  )}
                  {s.hiddenFromSidebar && <EyeOff className="size-3.5 shrink-0 text-muted-foreground" aria-label={t`Hidden from sidebar`} />}
                  <Button size="icon" variant="ghost" aria-label={t`Move up`} disabled={i === 0} onClick={() => reorder.mutate({ groupId: s.groupId, spaceIds: move(spaces, i, -1).map((x) => x.id) })}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label={t`Move down`} disabled={i === spaces.length - 1} onClick={() => reorder.mutate({ groupId: s.groupId, spaceIds: move(spaces, i, 1).map((x) => x.id) })}>
                    <ArrowDown />
                  </Button>
                </div>
              ))}
            </section>
          );
        })}
      </div>
      <Trash />
    </div>
  );
}

function GroupHeader({ group, onMove, onError }: { group: Group; onMove: (by: -1 | 1) => void; onError: (m: string) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => onError(e.message) };
  const update = useMutation(orpc.spaceGroups.update.mutationOptions(opts));
  const remove = useMutation(orpc.spaceGroups.delete.mutationOptions(opts));
  const [name, setName] = useState(group.name);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input
          className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          value={name}
          aria-label={t`Space group name`}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== group.name && update.mutate({ spaceGroupId: group.id, name })}
        />
        <Button size="icon" variant="ghost" aria-label={t`Move space group up`} onClick={() => onMove(-1)}>
          <ArrowUp />
        </Button>
        <Button size="icon" variant="ghost" aria-label={t`Move space group down`} onClick={() => onMove(1)}>
          <ArrowDown />
        </Button>
        <Button size="icon" variant="ghost" aria-label={t`Delete space group`}
          onClick={async () => {
            const name = group.name;
            if (await askToConfirm({ title: t`Delete the space group "${name}"?`, action: t`Delete group` })) remove.mutate({ spaceGroupId: group.id });
          }}
        >
          <Trash2 />
        </Button>
      </div>
      <label className="flex items-start gap-2 text-meta text-muted-foreground">
        <input type="checkbox" checked={group.hideFromNonMembers} className="mt-0.5 shrink-0" onChange={(e) => update.mutate({ spaceGroupId: group.id, hideFromNonMembers: e.target.checked })} />
        <Trans>Hide from members who aren't in any space in this group</Trans>
      </label>
    </div>
  );
}

function SpaceEditor({ space, groups, onDone }: { space?: SpaceRow; groups: Group[]; onDone: (id: string | undefined) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: space?.name ?? "",
    emoji: space?.emoji ?? "",
    description: space?.description ?? "",
    type: space?.type ?? ("posts" as const),
    visibility: space?.visibility ?? ("open" as const),
    groupId: space ? space.groupId : (groups[0]?.id ?? null),
    hiddenFromSidebar: space?.hiddenFromSidebar ?? false,
    acceptsJoinRequests: space?.acceptsJoinRequests ?? true,
  });
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm({ ...form, [key]: value });
  const opts = { onError: (e: Error) => setError(e.message) };
  const create = useMutation(orpc.spaces.create.mutationOptions(opts));
  const update = useMutation(orpc.spaces.update.mutationOptions(opts));
  const remove = useMutation(orpc.spaces.delete.mutationOptions(opts));
  const busy = create.isPending || update.isPending || remove.isPending;

  const save = async () => {
    setError(null);
    const body = { ...form, emoji: form.emoji || null, description: form.description || null };
    if (space) {
      const { type: _, ...edit } = body;
      await update.mutateAsync({ spaceId: space.id, ...edit });
    } else {
      const created = await create.mutateAsync(body);
      onDone(created.id);
    }
    await queryClient.invalidateQueries();
  };

  return (
    <div className="space-y-4 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-h2 font-semibold">{space ? t`Space settings` : t`New space`}</h2>
        {space && (
          <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
            <Trans>Open space</Trans>
          </Link>
        )}
      </div>
      <div className="flex gap-2">
        <Field label={t`Icon`} className="w-16 shrink-0">
          <input className={inputClass} placeholder="😀" value={form.emoji} onChange={(e) => set("emoji", e.target.value)} />
        </Field>
        <Field label={t`Space name`} className="min-w-0 flex-1">
          <input className={inputClass} value={form.name} onChange={(e) => set("name", e.target.value)} />
        </Field>
      </div>
      <FieldError error={create.error ?? update.error} name={["name", "emoji"]} />
      <Field label={t`Description`}>
        <textarea className={inputClass} rows={3} placeholder={t`Space description: shown at the top of the space and on the locked page of a private space`} value={form.description} onChange={(e) => set("description", e.target.value)} />
      </Field>
      <FieldError error={create.error ?? update.error} name="description" />
      <div className="grid gap-3 sm:grid-cols-2">
        {!space && (
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">
              <Trans>Type</Trans>
            </span>
            <select className={inputClass} value={form.type} onChange={(e) => set("type", e.target.value as typeof form.type)}>
              {Object.entries(TYPES).map(([v, label]) => (
                <option key={v} value={v}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Space group</Trans>
          </span>
          <select className={inputClass} value={form.groupId ?? ""} onChange={(e) => set("groupId", e.target.value || null)}>
            <option value="">{t`No group`}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="space-y-2 text-sm">
        <legend className="mb-1 text-muted-foreground">
          <Trans>Who can access</Trans>
        </legend>
        {(Object.keys(VISIBILITY) as (keyof typeof VISIBILITY)[]).map((v) => (
          <label key={v} className="flex items-start gap-2">
            <input type="radio" name="visibility" className="mt-1" checked={form.visibility === v} onChange={() => set("visibility", v)} />
            <span>
              {t(VISIBILITY[v])}
              <span className="block text-meta text-muted-foreground">{t(VISIBILITY_HINT[v])}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {form.visibility === "private" && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 shrink-0" checked={form.acceptsJoinRequests} onChange={(e) => set("acceptsJoinRequests", e.target.checked)} />
          <Trans>Let non-members ask to join (when off, the locked page tells them to contact an admin)</Trans>
        </label>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.hiddenFromSidebar} onChange={(e) => set("hiddenFromSidebar", e.target.checked)} />
        <Trans>Hide from the sidebar (access doesn't change; links and "Browse spaces" still work)</Trans>
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-between gap-2">
        {space ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={async () => {
              const name = space.name;
              const spaceId = space.id;
              await remove.mutateAsync({ spaceId });
              // Close the panel and drop the deleted space's queries (its members list) instead of refetching them into a 404.
              onDone(undefined);
              const gone = (key: readonly unknown[]) => JSON.stringify(key).includes(space.id);
              queryClient.removeQueries({ predicate: (q) => gone(q.queryKey) });
              await queryClient.invalidateQueries({ predicate: (q) => !gone(q.queryKey) });
              undoToast(t`Deleted “${name}”. It stays in the trash for 30 days.`, () =>
                client.spaces.restore({ spaceId }).then(
                  () => queryClient.invalidateQueries(),
                  (e: Error) => toast({ message: e.message, tone: "error" }),
                ),
              );
            }}
          >
            <Trans>Delete</Trans>
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => onDone(undefined)}>
            <Trans>Close</Trans>
          </Button>
          <Button size="sm" disabled={busy || !form.name.trim()} onClick={() => save().catch(() => {})}>
            <Trans>Save</Trans>
          </Button>
        </div>
      </div>
      {space && <SpaceMembers spaceId={space.id} />}
    </div>
  );
}

const ROLE = { admin: msg`Space admin`, moderator: msg`Moderator`, member: null } as const;
const SOURCE = { manual: null, access_group: msg`Access group`, import: msg`Migration` } as const;

/** Who is in the space; admins add people (the way into private and secret spaces) and remove them. */
function SpaceMembers({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => setError(e.message) };
  const members = useQuery(orpc.spaces.members.queryOptions({ input: { spaceId, limit: 100 } }));
  const everyone = useQuery(orpc.members.list.queryOptions({ input: { state: "active", limit: 100 } }));
  const add = useMutation(orpc.spaces.addMembers.mutationOptions(opts));
  const remove = useMutation(orpc.spaces.removeMember.mutationOptions(opts));
  const inside = new Set(members.data?.items.map((m) => m.actor.id));
  const candidates = everyone.data?.items.filter((m) => !inside.has(m.actor.id)) ?? [];

  return (
    <div className="space-y-2 border-t pt-4">
      <h3 className="text-sm font-medium">
        <MemberCount count={members.data?.items.length ?? 0} />
      </h3>
      <div className="flex gap-2">
        <select className={`${inputClass} min-w-0`} value={adding} aria-label={t`Choose a member`} onChange={(e) => setAdding(e.target.value)}>
          <option value="">{t`Choose a member to add`}</option>
          {candidates.map((m) => (
            <option key={m.actor.id} value={m.actor.id}>
              {m.actor.displayName} @{m.actor.handle}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={!adding || add.isPending} onClick={() => add.mutate({ spaceId, actorIds: [adding] }, { onSuccess: () => setAdding("") })}>
          <Trans context="add member to space">Add</Trans>
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="divide-y text-sm">
        {members.data?.items.map((m) => (
          <div key={m.actor.id} className="flex items-center justify-between gap-2 py-2">
            <span className="min-w-0 truncate">
              {m.actor.displayName}
              {m.actor.kind === "agent" && <AgentBadge className="ml-1" />}
              {ROLE[m.role] && <span className="ml-1 text-meta text-muted-foreground">{t(ROLE[m.role]!)}</span>}
              {SOURCE[m.source] && <span className="ml-1 text-meta text-muted-foreground">· {t(SOURCE[m.source]!)}</span>}
            </span>
            {m.source === "access_group" ? (
              <span className="shrink-0 text-right text-meta text-muted-foreground">
                <Trans>Remove in the access group</Trans>
              </span>
            ) : (
              <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate({ spaceId, actorId: m.actor.id })}>
                <Trans>Remove</Trans>
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const date = (d: Date) => formatDate(d, { month: "long", day: "numeric" });

function Trash() {
  const queryClient = useQueryClient();
  const deleted = useQuery(orpc.spaces.deleted.queryOptions());
  const restore = useMutation(orpc.spaces.restore.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  if (!deleted.data?.items.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-h2 font-semibold">
        <Trans>Trash</Trans>
      </h2>
      <p className="text-sm text-muted-foreground">
        <Trans>Deleted spaces are kept for 30 days. Restoring one brings back its members and posts.</Trans>
      </p>
      <div className="divide-y rounded-xl border">
        {deleted.data.items.map((s) => (
          <div key={s.id} className="flex items-center justify-between gap-2 p-3 text-sm">
            <span className="min-w-0">
              {s.emoji ?? "#"} {s.name}
              <span className="ml-2 text-meta text-muted-foreground">
                <RestorableUntil until={date(s.restorableUntil)} />
              </span>
            </span>
            <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ spaceId: s.id })}>
              <Trans>Restore</Trans>
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

function MemberCount({ count }: { count: number }) {
  return <Trans>Members ({count})</Trans>;
}

function RestorableUntil({ until }: { until: string }) {
  return <Trans>Can be restored until {until}</Trans>;
}
