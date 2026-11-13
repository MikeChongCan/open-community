import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Bell, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { PROFILE_FIELD_TYPE_LABELS } from "@terminus/client";
import { inputClass, type ProfileField } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { EmptyState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/profile-fields")({ component: ProfileFields });

type FieldType = keyof typeof PROFILE_FIELD_TYPE_LABELS;
const FLAGS = [
  { key: "required", label: "必填" },
  { key: "onSignup", label: "注册时填写" },
  { key: "memberEditable", label: "成员可编辑" },
  { key: "adminOnly", label: "仅管理员可见" },
  { key: "showOnProfile", label: "在资料页显示" },
] as const;
type Flag = (typeof FLAGS)[number]["key"];

/** Admin: custom profile fields (types, the five settings, order), asking members to fill one in, and default directory filters. */
function ProfileFields() {
  const queryClient = useQueryClient();
  const list = useQuery(orpc.profileFields.list.queryOptions());
  const invalidate = () => Promise.all([queryClient.invalidateQueries({ queryKey: orpc.profileFields.key() }), queryClient.invalidateQueries({ queryKey: orpc.directory.key() })]);
  const update = useMutation(orpc.profileFields.update.mutationOptions({ onSuccess: invalidate }));
  const remove = useMutation(orpc.profileFields.delete.mutationOptions({ onSuccess: invalidate }));
  const reorder = useMutation(orpc.profileFields.reorder.mutationOptions({ onSuccess: invalidate }));
  const ask = useMutation(orpc.profileFields.askMembers.mutationOptions());
  const items = list.data?.items ?? [];
  const move = (i: number, by: -1 | 1) => {
    const ids = items.map((f) => f.id);
    [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!];
    reorder.mutate({ fieldIds: ids });
  };
  const error = update.error ?? remove.error ?? reorder.error ?? ask.error;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">资料字段</h1>
        <p className="mt-1 text-sm text-muted-foreground">成员资料页上的自定义字段。仅管理员可见的字段不会出现在资料页和目录筛选中，也不会提供给 Agent。</p>
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {ask.data && <p className="text-sm text-muted-foreground">已通知 {ask.data.notified} 位成员补填。</p>}
      <div className="divide-y rounded-2xl border">
        {items.length === 0 && <EmptyState compact title="还没有资料字段" />}
        {items.map((f, i) => (
          <div key={f.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{f.label}</span>
              <span className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{PROFILE_FIELD_TYPE_LABELS[f.type]}</span>
              {f.options.length > 0 && <span className="truncate text-xs text-muted-foreground">{f.options.join(" / ")}</span>}
              <span className="ml-auto flex gap-1">
                <Button size="icon" variant="ghost" aria-label="上移" disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button size="icon" variant="ghost" aria-label="下移" disabled={i === items.length - 1 || reorder.isPending} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
                <Button size="sm" variant="ghost" disabled={ask.isPending || (!f.memberEditable && !f.onSignup)} onClick={() => ask.mutate({ fieldId: f.id })}>
                  <Bell /> 通知成员补填
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-destructive"
                  aria-label="删除"
                  onClick={() => confirm(`删除"${f.label}"？所有成员填写的内容都会被删除。`) && remove.mutate({ fieldId: f.id })}
                >
                  <Trash2 />
                </Button>
              </span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {FLAGS.map((flag) => (
                <label key={flag.key} className="flex items-center gap-1.5 text-meta">
                  <input type="checkbox" checked={f[flag.key]} disabled={update.isPending} onChange={(e) => update.mutate({ fieldId: f.id, [flag.key]: e.target.checked })} />
                  {flag.label}
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
      <NewField onCreated={invalidate} hasHeadline={items.some((f) => f.type === "headline")} />
      <DefaultFilters fields={items} />
    </div>
  );
}

function NewField({ onCreated, hasHeadline }: { onCreated: () => void; hasHeadline: boolean }) {
  const [type, setType] = useState<FieldType>("short_text");
  const [label, setLabel] = useState("");
  const [options, setOptions] = useState("");
  const [flags, setFlags] = useState<Record<Flag, boolean>>({ required: false, onSignup: false, memberEditable: true, adminOnly: false, showOnProfile: true });
  const create = useMutation(
    orpc.profileFields.create.mutationOptions({
      onSuccess: () => {
        setLabel("");
        setOptions("");
        onCreated();
      },
    }),
  );
  const withOptions = type === "dropdown" || type === "multi_select";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate({ type, label, ...flags, options: withOptions ? options.split("\n").map((o) => o.trim()).filter(Boolean) : undefined });
  };
  return (
    <form className="space-y-3 rounded-2xl border p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">添加字段</h2>
      <div className="flex flex-wrap gap-2">
        <select className={`${inputClass} w-auto`} value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {Object.entries(PROFILE_FIELD_TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k} disabled={k === "headline" && hasHeadline}>
              {v}
            </option>
          ))}
        </select>
        <input className={`${inputClass} flex-1`} placeholder="字段名称，例如：所在城市" required maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      {withOptions && <textarea className={inputClass} rows={3} placeholder="每行一个选项" value={options} onChange={(e) => setOptions(e.target.value)} />}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {FLAGS.map((flag) => (
          <label key={flag.key} className="flex items-center gap-1.5 text-meta">
            <input type="checkbox" checked={flags[flag.key]} onChange={(e) => setFlags({ ...flags, [flag.key]: e.target.checked })} />
            {flag.label}
          </label>
        ))}
      </div>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending}>
        添加
      </Button>
    </form>
  );
}

/** Which filters the member directory shows before members add their own. */
function DefaultFilters({ fields }: { fields: ProfileField[] }) {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.directory.settings.queryOptions());
  const update = useMutation(orpc.directory.updateSettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.directory.key() }) }));
  if (!settings.data) return null;
  const chosen = settings.data.defaultFilters;
  const options = [
    { key: "kind", label: "类型（成员 / Agent）" },
    { key: "tag", label: "成员标签" },
    { key: "online", label: "在线状态" },
    ...fields.filter((f) => f.showOnProfile && !f.adminOnly).map((f) => ({ key: f.id, label: f.label })),
  ];
  return (
    <section className="space-y-3 rounded-2xl border p-5">
      <h2 className="text-body font-semibold">成员目录默认筛选</h2>
      <p className="text-meta text-muted-foreground">成员打开目录时先看到这些筛选项。成员只能按公开字段筛选。</p>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((o) => (
          <label key={o.key} className="flex items-center gap-1.5 text-sm">
            <input
              type="checkbox"
              checked={chosen.includes(o.key)}
              disabled={update.isPending}
              onChange={(e) => update.mutate({ defaultFilters: e.target.checked ? [...chosen, o.key] : chosen.filter((k) => k !== o.key) })}
            />
            {o.label}
          </label>
        ))}
      </div>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </section>
  );
}
