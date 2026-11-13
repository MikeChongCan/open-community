import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trash2, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { MemberHoverCard, MemberTags, inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/member-tags")({ component: MemberTagsAdmin });

/** Warm-neutral backgrounds that keep the dark tag text readable. */
const COLORS = ["#F3F1EC", "#FFF4E5", "#E8EDFF", "#E6F4EA", "#FDE8E8", "#F1E8FD"];

/** Admin: member tags (icon, colour, name, public or admin-only) and who carries each. */
function MemberTagsAdmin() {
  const queryClient = useQueryClient();
  const list = useQuery(orpc.memberTags.list.queryOptions());
  const invalidate = () => queryClient.invalidateQueries();
  const update = useMutation(orpc.memberTags.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.memberTags.delete.mutationOptions({ onSuccess: invalidate }));
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">成员标签</h1>
        <p className="mt-1 text-sm text-muted-foreground">标签显示在作者名字旁、资料页和成员目录。仅管理员可见的标签只有管理员能看到。邀请链接也可以自动加标签。</p>
      </div>
      {(update.error ?? remove.error) && <p className="text-sm text-destructive">{(update.error ?? remove.error)!.message}</p>}
      <div className="divide-y rounded-2xl border">
        {list.data?.items.length === 0 && <EmptyState compact title="还没有成员标签" />}
        {list.data?.items.map((t) => (
          <div key={t.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <MemberTags tags={[t]} />
              <span className="text-meta text-muted-foreground">{t.memberCount} 位成员</span>
              <label className="flex items-center gap-1.5 text-meta">
                <input type="checkbox" checked={!t.isPublic} disabled={update.isPending} onChange={(e) => update.mutate({ tagId: t.id, isPublic: !e.target.checked })} />
                仅管理员可见
              </label>
              <span className="flex gap-1">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`背景色 ${c}`}
                    className={cn("size-5 rounded-full border", t.color.toUpperCase() === c && "ring-2 ring-ring")}
                    style={{ backgroundColor: c }}
                    onClick={() => update.mutate({ tagId: t.id, color: c })}
                  />
                ))}
              </span>
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setOpen(open === t.id ? null : t.id)}>
                  {open === t.id ? "收起" : "成员"}
                </Button>
                <Button size="icon" variant="ghost" className="text-destructive" aria-label="删除" onClick={() => confirm(`删除标签"${t.name}"？`) && remove.mutate({ tagId: t.id })}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            {open === t.id && <TagMembers tagId={t.id} />}
          </div>
        ))}
      </div>
      <NewTag />
    </div>
  );
}

function TagMembers({ tagId }: { tagId: string }) {
  const queryClient = useQueryClient();
  const members = useQuery(orpc.memberTags.members.queryOptions({ input: { tagId, limit: 100 } }));
  const [handles, setHandles] = useState("");
  const invalidate = () => queryClient.invalidateQueries();
  const assign = useMutation(orpc.memberTags.assign.mutationOptions({ onSuccess: () => (setHandles(""), invalidate()) }));
  const unassign = useMutation(orpc.memberTags.unassign.mutationOptions({ onSuccess: invalidate }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    assign.mutate({ tagId, handles: handles.split(/[\s,，]+/).filter(Boolean) });
  };
  return (
    <div className="space-y-2 rounded-xl bg-muted/50 p-3">
      <form className="flex gap-2" onSubmit={submit}>
        <input className={inputClass} placeholder="@用户名，多个用空格分隔" value={handles} onChange={(e) => setHandles(e.target.value)} />
        <Button type="submit" disabled={assign.isPending || !handles.trim()}>
          添加
        </Button>
      </form>
      {(assign.error ?? unassign.error) && <p className="text-sm text-destructive">{(assign.error ?? unassign.error)!.message}</p>}
      <div className="flex flex-wrap gap-2">
        {members.data?.items.map((m) => (
          <span key={m.actor.id} className="inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pr-1 pl-2.5 text-sm">
            <MemberHoverCard actorId={m.actor.id}>{m.actor.displayName}</MemberHoverCard>
            <button type="button" aria-label="移除" className="rounded-full p-0.5 hover:bg-muted" onClick={() => unassign.mutate({ tagId, actorId: m.actor.id })}>
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        {members.data?.items.length === 0 && <span className="text-sm text-muted-foreground">还没有成员。</span>}
      </div>
    </div>
  );
}

function NewTag() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("");
  const [isPublic, setIsPublic] = useState(true);
  const [color, setColor] = useState(COLORS[0]!);
  const create = useMutation(
    orpc.memberTags.create.mutationOptions({
      onSuccess: () => {
        setName("");
        setIcon("");
        return queryClient.invalidateQueries({ queryKey: orpc.memberTags.key() });
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const image = /^https?:\/\//.test(icon.trim());
    create.mutate({ name, color, isPublic, emoji: image ? null : icon.trim() || null, imageUrl: image ? icon.trim() : null });
  };
  return (
    <form className="space-y-3 rounded-2xl border p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">新建标签</h2>
      <div className="flex flex-wrap gap-2">
        <input className={`${inputClass} w-40`} placeholder="emoji 或图片链接" value={icon} onChange={(e) => setIcon(e.target.value)} />
        <input className={`${inputClass} flex-1`} placeholder="标签名称，例如：九月之星" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex gap-1">
          {COLORS.map((c) => (
            <button key={c} type="button" aria-label={`背景色 ${c}`} className={cn("size-5 rounded-full border", color === c && "ring-2 ring-ring")} style={{ backgroundColor: c }} onClick={() => setColor(c)} />
          ))}
        </span>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={!isPublic} onChange={(e) => setIsPublic(!e.target.checked)} />
          仅管理员可见
        </label>
      </div>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending}>
        创建
      </Button>
    </form>
  );
}
