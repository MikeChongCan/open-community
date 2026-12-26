import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trash2, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { MemberHoverCard, MemberTags, inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState } from "@/components/ui/states";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/member-tags")({ component: MemberTagsAdmin });

/** Warm-neutral backgrounds that keep the dark tag text readable. */
const COLORS = ["#F3F1EC", "#FFF4E5", "#E8EDFF", "#E6F4EA", "#FDE8E8", "#F1E8FD"];

/** Admin: member tags (icon, colour, name, public or admin-only) and who carries each. */
function MemberTagsAdmin() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const list = useQuery(orpc.memberTags.list.queryOptions());
  const invalidate = () => queryClient.invalidateQueries();
  const update = useMutation(orpc.memberTags.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.memberTags.delete.mutationOptions({ onSuccess: invalidate }));
  const [open, setOpen] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Member tags</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Tags appear next to author names, on profile pages and in the member directory. Admin-only tags are visible only to admins. Invite links can add tags automatically too.</Trans>
        </p>
      </div>
      {(update.error ?? remove.error) && <p className="text-sm text-destructive">{(update.error ?? remove.error)!.message}</p>}
      <div className="divide-y rounded-xl border">
        {!list.data && <QueryState compact query={list} />}
        {list.data?.items.length === 0 && <EmptyState compact title={t`No member tags yet`} noAction="The create form is on this page" />}
        {list.data?.items.map((tag) => {
          const name = tag.name;
          return (
          <div key={tag.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <MemberTags tags={[tag]} />
              <span className="text-meta text-muted-foreground">
                <Plural value={tag.memberCount} one="# member" other="# members" />
              </span>
              <label className="flex items-center gap-1.5 text-meta">
                <input type="checkbox" checked={!tag.isPublic} disabled={update.isPending} onChange={(e) => update.mutate({ tagId: tag.id, isPublic: !e.target.checked })} />
                <Trans>Admins only</Trans>
              </label>
              <span className="flex gap-1">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={t`Background color ${c}`}
                    className={cn("size-5 rounded-full border", tag.color.toUpperCase() === c && "ring-2 ring-ring")}
                    style={{ backgroundColor: c }}
                    onClick={() => update.mutate({ tagId: tag.id, color: c })}
                  />
                ))}
              </span>
              <span className="ml-auto flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setOpen(open === tag.id ? null : tag.id)}>
                  {open === tag.id ? t`Collapse` : t`Members`}
                </Button>
                <Button size="icon" variant="ghost" className="text-destructive" aria-label={t`Delete`} onClick={async () => (await askToConfirm({ title: t`Delete the tag "${name}"?`, action: t`Delete tag` })) && remove.mutate({ tagId: tag.id })}>
                  <Trash2 />
                </Button>
              </span>
            </div>
            {open === tag.id && <TagMembers tagId={tag.id} />}
          </div>
          );
        })}
      </div>
      <NewTag />
    </div>
  );
}

function TagMembers({ tagId }: { tagId: string }) {
  const { t } = useLingui();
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
      <form className="flex flex-wrap gap-2 sm:flex-nowrap" onSubmit={submit}>
        <input aria-label={t`Usernames to add`} className={inputClass} placeholder={t`@username, separate several with spaces`} value={handles} onChange={(e) => setHandles(e.target.value)} />
        <Button type="submit" disabled={assign.isPending || !handles.trim()}>
          <Trans>Add</Trans>
        </Button>
      </form>
      {(assign.error ?? unassign.error) && <p className="text-sm text-destructive">{(assign.error ?? unassign.error)!.message}</p>}
      <div className="flex flex-wrap gap-2">
        {members.data?.items.map((m) => (
          <span key={m.actor.id} className="inline-flex items-center gap-1 rounded-full border bg-background py-0.5 pr-1 pl-2.5 text-sm">
            <MemberHoverCard actorId={m.actor.id}>{m.actor.displayName}</MemberHoverCard>
            <button type="button" aria-label={t`Remove`} className="rounded-full p-0.5 hover:bg-muted" onClick={() => unassign.mutate({ tagId, actorId: m.actor.id })}>
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        {members.data?.items.length === 0 && (
          <span className="text-sm text-muted-foreground">
            <Trans>No members yet.</Trans>
          </span>
        )}
      </div>
    </div>
  );
}

function NewTag() {
  const { t } = useLingui();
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
    <form className="space-y-3 rounded-xl border p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">
        <Trans>New tag</Trans>
      </h2>
      <div className="flex flex-wrap gap-2">
        <input aria-label={t`Emoji or image URL`} className={`${inputClass} w-full sm:w-40`} placeholder={t`Emoji or image URL`} value={icon} onChange={(e) => setIcon(e.target.value)} />
        <input aria-label={t`Tag name`} className={`${inputClass} min-w-0 flex-1`} placeholder={t`Tag name, for example: Star of September`} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <span className="flex gap-1">
          {COLORS.map((c) => (
            <button key={c} type="button" aria-label={t`Background color ${c}`} className={cn("size-5 rounded-full border", color === c && "ring-2 ring-ring")} style={{ backgroundColor: c }} onClick={() => setColor(c)} />
          ))}
        </span>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={!isPublic} onChange={(e) => setIsPublic(!e.target.checked)} />
          <Trans>Admins only</Trans>
        </label>
      </div>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending}>
        <Trans>Create</Trans>
      </Button>
    </form>
  );
}
