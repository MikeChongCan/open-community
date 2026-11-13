import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Bot, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { ErrorState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/access-groups")({ component: AccessGroups });

type Group = NonNullable<ReturnType<typeof useGroups>["data"]>["items"][number];
const useGroups = () => useQuery(orpc.accessGroups.list.queryOptions());


/** Admin: access groups bundle spaces (static) or whole space groups (dynamic) and hand them to members. */
function AccessGroups() {
  const groups = useGroups();
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const current = groups.data?.items.find((g) => g.id === selected);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-title">访问组</h1>
          <p className="mt-1 text-sm text-muted-foreground">把一组空间打包授予成员。不改变成员角色，叠加在空间自身的可见性之上。</p>
        </div>
        <Button size="sm" onClick={() => setSelected("new")}>
          <Plus /> 新建
        </Button>
      </div>
      {groups.error && <ErrorState error={groups.error} onRetry={() => groups.refetch()} />}
      {groups.isSuccess && groups.data.items.length === 0 && selected !== "new" && (
        <div className="rounded-xl border p-6 text-center text-sm text-muted-foreground">
          还没有访问组。新建一个，把付费区、课程区等空间打包给对应成员。
        </div>
      )}
      <div className="space-y-2">
        {groups.data?.items.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setSelected(g.id === selected ? null : g.id)}
            className={`block w-full rounded-lg border p-3 text-left text-sm hover:bg-muted ${g.id === selected ? "bg-accent" : ""}`}
          >
            <span className="font-medium">{g.name}</span>
            {g.isDefault && <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5 text-xs">默认</span>}
            <span className="text-muted-foreground">
              {" "}
              · {g.spaceIds.length} 个空间 · {g.spaceGroupIds.length} 个空间组 · {g.memberCount} 位成员
            </span>
          </button>
        ))}
      </div>
      {selected === "new" && <GroupEditor key="new" onDone={(id) => setSelected(id)} />}
      {current && <GroupEditor key={current.id} group={current} onDone={(id) => setSelected(id)} />}
      {current && <GroupMembers key={`m-${current.id}`} group={current} />}
    </div>
  );
}

function GroupEditor({ group, onDone }: { group?: Group; onDone: (id: string | null) => void }) {
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const [name, setName] = useState(group?.name ?? "");
  const [description, setDescription] = useState(group?.description ?? "");
  const [isDefault, setIsDefault] = useState(group?.isDefault ?? false);
  const [spaceIds, setSpaceIds] = useState<string[]>(group?.spaceIds ?? []);
  const [spaceGroupIds, setSpaceGroupIds] = useState<string[]>(group?.spaceGroupIds ?? []);
  const [error, setError] = useState<string | null>(null);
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
      <h2 className="text-h2 font-semibold">{group ? "编辑访问组" : "新建访问组"}</h2>
      <input className={inputClass} placeholder="名称，例如：付费会员" value={name} onChange={(e) => setName(e.target.value)} />
      <textarea className={inputClass} placeholder="说明（可选）" value={description} onChange={(e) => setDescription(e.target.value)} />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
        默认访问组：新成员入群后自动加入
      </label>

      <div className="space-y-3">
        <div className="text-sm font-medium">包含的空间</div>
        {sidebar.data?.groups.map((sg) => {
          const whole = spaceGroupIds.includes(sg.id);
          return (
            <div key={sg.id} className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
              <label className="flex items-center gap-2 font-medium">
                <input type="checkbox" checked={whole} onChange={() => setSpaceGroupIds(toggle(spaceGroupIds, sg.id))} />
                {sg.name}：整个空间组
                <span className="font-normal text-muted-foreground">（动态，以后新建的空间也包含）</span>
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
        <p className="text-xs text-muted-foreground">只勾选单个空间是静态的；移除空间后，只因此访问组获得该空间的成员会失去访问，手动加入的保留。</p>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-between gap-2">
        {group ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`删除访问组「${group.name}」？成员会失去只由它授予的空间。`)) return;
              await remove.mutateAsync({ accessGroupId: group.id });
              await invalidate();
              onDone(null);
            }}
          >
            删除
          </Button>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => onDone(null)}>
            取消
          </Button>
        )}
        <Button size="sm" disabled={busy || !name.trim()} onClick={() => save().catch(() => {})}>
          保存
        </Button>
      </div>
    </div>
  );
}

function GroupMembers({ group }: { group: Group }) {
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
      <h2 className="text-h2 font-semibold">成员（{group.memberCount}）</h2>
      <div className="flex gap-2">
        <input className={inputClass} placeholder="输入用户名，多个用空格分隔，例如 @mia" value={handles} onChange={(e) => setHandles(e.target.value)} />
        <Button
          size="sm"
          className="h-auto"
          disabled={list.length === 0 || add.isPending}
          onClick={() => {
            setError(null);
            add.mutate({ accessGroupId: group.id, handles: list }, { onSuccess: () => setHandles("") });
          }}
        >
          添加
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {members.data?.items.length === 0 && <p className="text-sm text-muted-foreground">还没有成员。</p>}
      {members.data?.items.map((m) => (
        <div key={m.actor.id} className="flex items-center justify-between gap-2 text-sm">
          <Link to="/access" search={{ actorId: m.actor.id }} className="flex items-center gap-1 hover:underline">
            {m.actor.kind === "agent" && <Bot className="size-4" />}
            {m.actor.displayName} <span className="text-muted-foreground">@{m.actor.handle}</span>
          </Link>
          <Button
            size="sm"
            variant="ghost"
            disabled={remove.isPending}
            onClick={() => {
              setError(null);
              remove.mutate({ accessGroupId: group.id, actorId: m.actor.id });
            }}
          >
            移出
          </Button>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">移出后只收回这个访问组控制的空间；成员手动加入或由其他访问组授予的空间保留。Agent 通过访问组只获得阅读权限。</p>
    </div>
  );
}
