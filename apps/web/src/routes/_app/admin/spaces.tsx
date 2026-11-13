import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, EyeOff, GripVertical, Lock, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ErrorState, SkeletonList } from "@/components/ui/states";
import { AgentBadge } from "@/components/actor";

/** `?spaceId=` opens a space's settings (`new` for a new space). */
export const Route = createFileRoute("/_app/admin/spaces")({
  validateSearch: (search: Record<string, unknown>) => ({ spaceId: typeof search.spaceId === "string" ? search.spaceId : undefined }),
  component: AdminSpaces,
});

type Sidebar = NonNullable<ReturnType<typeof useSidebar>["data"]>;
type SpaceRow = Sidebar["spaces"][number];
type Group = Sidebar["groups"][number];
const useSidebar = () => useQuery(orpc.spaces.list.queryOptions());

const VISIBILITY = { open: "公开", private: "私密", secret: "秘密" } as const;
const VISIBILITY_HINT = {
  open: "所有成员可见，可以自己加入、退出和重新加入。",
  private: "非成员只能看到名称和介绍（锁屏页），可以申请加入；也可以由管理员、访问组或邀请链接加入。退出或被移出后不能自己回来。",
  secret: "只有成员能看到；对其他人在侧边栏、搜索、提及和通知里都不存在。",
} as const;
const TYPES = { posts: "帖子", chat: "聊天", events: "活动", course: "课程", images: "图片", members: "成员" } as const;

const move = <T,>(list: T[], i: number, by: -1 | 1) => {
  const next = [...list];
  const j = i + by;
  if (j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};

/** Admin: space groups and spaces (order, visibility, sidebar placement), members of a space, and the 30-day trash. */
function AdminSpaces() {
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
  // Drag to reorder (design: 空间组与空间拖动排序): spaces within or across groups, and groups among themselves.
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
        <h1 className="text-title">空间与空间组</h1>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => createGroup.mutate({ name: "新空间组" })}>
            <Plus /> 空间组
          </Button>
          <Button size="sm" onClick={() => select("new")}>
            <Plus /> 空间
          </Button>
        </div>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {sidebar.isPending && <SkeletonList />}
      {sidebar.error && <ErrorState error={sidebar.error} onRetry={() => sidebar.refetch()} />}
      {data && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={data.sidebarJoinedOnly} onChange={(e) => settings.mutate({ joinedOnly: e.target.checked })} />
          侧边栏只显示成员已加入的空间（其余空间在"浏览空间"里）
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
              className={cn("space-y-2 rounded-2xl border p-4 transition-colors", over === (group?.id ?? "none") && "border-primary bg-accent/40")}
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
                    aria-label="拖动空间组排序"
                    title="拖动排序"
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
                <div className="text-sm font-medium text-muted-foreground">未分组</div>
              )}
              {spaces.length === 0 && <p className="text-sm text-muted-foreground">空的空间组。把空间拖进来，或新建空间时选择它。</p>}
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
                    s.id === spaceId && "bg-accent",
                    drag?.id === s.id && "opacity-40",
                    over === s.id && drag?.id !== s.id && "border-t-primary",
                  )}
                >
                  <GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground" aria-hidden />
                  <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => select(s.id)}>
                    {s.emoji ?? "#"} {s.name}
                  </button>
                  {s.visibility !== "open" && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                      <Lock className="size-3" /> {VISIBILITY[s.visibility]}
                    </span>
                  )}
                  {s.hiddenFromSidebar && <EyeOff className="size-3.5 text-muted-foreground" aria-label="不在侧边栏显示" />}
                  <Button size="icon" variant="ghost" aria-label="上移" disabled={i === 0} onClick={() => reorder.mutate({ groupId: s.groupId, spaceIds: move(spaces, i, -1).map((x) => x.id) })}>
                    <ArrowUp />
                  </Button>
                  <Button size="icon" variant="ghost" aria-label="下移" disabled={i === spaces.length - 1} onClick={() => reorder.mutate({ groupId: s.groupId, spaceIds: move(spaces, i, 1).map((x) => x.id) })}>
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
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => onError(e.message) };
  const update = useMutation(orpc.spaceGroups.update.mutationOptions(opts));
  const remove = useMutation(orpc.spaceGroups.delete.mutationOptions(opts));
  const [name, setName] = useState(group.name);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <input
          className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none"
          value={name}
          aria-label="空间组名称"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== group.name && update.mutate({ spaceGroupId: group.id, name })}
        />
        <Button size="icon" variant="ghost" aria-label="上移空间组" onClick={() => onMove(-1)}>
          <ArrowUp />
        </Button>
        <Button size="icon" variant="ghost" aria-label="下移空间组" onClick={() => onMove(1)}>
          <ArrowDown />
        </Button>
        <Button size="icon" variant="ghost" aria-label="删除空间组" onClick={() => confirm(`删除空间组「${group.name}」？`) && remove.mutate({ spaceGroupId: group.id })}>
          <Trash2 />
        </Button>
      </div>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <input type="checkbox" checked={group.hideFromNonMembers} onChange={(e) => update.mutate({ spaceGroupId: group.id, hideFromNonMembers: e.target.checked })} />
        对不在组内任何空间的成员隐藏
      </label>
    </div>
  );
}

function SpaceEditor({ space, groups, onDone }: { space?: SpaceRow; groups: Group[]; onDone: (id: string | undefined) => void }) {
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
    <div className="space-y-4 rounded-2xl border p-4">
      <div className="flex items-center justify-between">
        <h2 className="text-h2 font-semibold">{space ? "空间设置" : "新建空间"}</h2>
        {space && (
          <Link to="/spaces/$spaceId" params={{ spaceId: space.id }} className="text-sm text-accent-foreground hover:underline">
            打开空间
          </Link>
        )}
      </div>
      <div className="flex gap-2">
        <input className={`${inputClass} w-16`} placeholder="😀" aria-label="图标" value={form.emoji} onChange={(e) => set("emoji", e.target.value)} />
        <input className={inputClass} placeholder="空间名称" value={form.name} onChange={(e) => set("name", e.target.value)} />
      </div>
      <FieldError error={create.error ?? update.error} name={["name", "emoji"]} />
      <textarea className={inputClass} rows={3} placeholder="空间介绍：显示在空间顶部，也显示在私密空间的锁屏页上" value={form.description} onChange={(e) => set("description", e.target.value)} />
      <FieldError error={create.error ?? update.error} name="description" />
      <div className="grid gap-3 sm:grid-cols-2">
        {!space && (
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">类型</span>
            <select className={inputClass} value={form.type} onChange={(e) => set("type", e.target.value as typeof form.type)}>
              {Object.entries(TYPES).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">空间组</span>
          <select className={inputClass} value={form.groupId ?? ""} onChange={(e) => set("groupId", e.target.value || null)}>
            <option value="">不分组</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <fieldset className="space-y-2 text-sm">
        <legend className="mb-1 text-muted-foreground">谁能访问</legend>
        {(Object.keys(VISIBILITY) as (keyof typeof VISIBILITY)[]).map((v) => (
          <label key={v} className="flex items-start gap-2">
            <input type="radio" name="visibility" className="mt-1" checked={form.visibility === v} onChange={() => set("visibility", v)} />
            <span>
              {VISIBILITY[v]}
              <span className="block text-xs text-muted-foreground">{VISIBILITY_HINT[v]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {form.visibility === "private" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.acceptsJoinRequests} onChange={(e) => set("acceptsJoinRequests", e.target.checked)} />
          允许非成员申请加入（关闭后锁屏页提示联系管理员）
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.hiddenFromSidebar} onChange={(e) => set("hiddenFromSidebar", e.target.checked)} />
        不在侧边栏显示（访问权限不变，链接和"浏览空间"仍可进入）
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-between gap-2">
        {space ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`删除空间「${space.name}」？30 天内可以在回收站恢复。`)) return;
              await remove.mutateAsync({ spaceId: space.id });
              // Close the panel and drop the deleted space's queries (its members list) instead of refetching them into a 404.
              onDone(undefined);
              const gone = (key: readonly unknown[]) => JSON.stringify(key).includes(space.id);
              queryClient.removeQueries({ predicate: (q) => gone(q.queryKey) });
              await queryClient.invalidateQueries({ predicate: (q) => !gone(q.queryKey) });
            }}
          >
            删除
          </Button>
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={() => onDone(undefined)}>
            关闭
          </Button>
          <Button size="sm" disabled={busy || !form.name.trim()} onClick={() => save().catch(() => {})}>
            保存
          </Button>
        </div>
      </div>
      {space && <SpaceMembers spaceId={space.id} />}
    </div>
  );
}

const ROLE = { admin: "空间管理员", moderator: "版主", member: "" } as const;
const SOURCE = { manual: "", access_group: "访问组", import: "迁移" } as const;

/** Who is in the space; admins add people (the way into private and secret spaces) and remove them. */
function SpaceMembers({ spaceId }: { spaceId: string }) {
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
      <h3 className="text-sm font-medium">成员（{members.data?.items.length ?? 0}）</h3>
      <div className="flex gap-2">
        <select className={inputClass} value={adding} aria-label="选择成员" onChange={(e) => setAdding(e.target.value)}>
          <option value="">选择要加入的成员</option>
          {candidates.map((m) => (
            <option key={m.actor.id} value={m.actor.id}>
              {m.actor.displayName} @{m.actor.handle}
            </option>
          ))}
        </select>
        <Button size="sm" disabled={!adding || add.isPending} onClick={() => add.mutate({ spaceId, actorIds: [adding] }, { onSuccess: () => setAdding("") })}>
          加入
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="divide-y text-sm">
        {members.data?.items.map((m) => (
          <div key={m.actor.id} className="flex items-center justify-between gap-2 py-2">
            <span className="min-w-0 truncate">
              {m.actor.displayName}
              {m.actor.kind === "agent" && <AgentBadge className="ml-1" />}
              {ROLE[m.role] && <span className="ml-1 text-xs text-muted-foreground">{ROLE[m.role]}</span>}
              {SOURCE[m.source] && <span className="ml-1 text-xs text-muted-foreground">· {SOURCE[m.source]}</span>}
            </span>
            {m.source === "access_group" ? (
              <span className="text-xs text-muted-foreground">在访问组里移除</span>
            ) : (
              <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate({ spaceId, actorId: m.actor.id })}>
                移出
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

const date = (d: Date) => d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });

function Trash() {
  const queryClient = useQueryClient();
  const deleted = useQuery(orpc.spaces.deleted.queryOptions());
  const restore = useMutation(orpc.spaces.restore.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  if (!deleted.data?.items.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-h2 font-semibold">回收站</h2>
      <p className="text-sm text-muted-foreground">删除的空间保留 30 天，恢复后成员和帖子都会回来。</p>
      <div className="divide-y rounded-2xl border">
        {deleted.data.items.map((s) => (
          <div key={s.id} className="flex items-center justify-between gap-2 p-3 text-sm">
            <span>
              {s.emoji ?? "#"} {s.name}
              <span className="ml-2 text-xs text-muted-foreground">{date(s.restorableUntil)} 前可恢复</span>
            </span>
            <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ spaceId: s.id })}>
              恢复
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
