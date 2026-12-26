import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, Bell, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { PROFILE_FIELD_TYPE_LABELS } from "@terminus/client";
import { inputClass, type ProfileField } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/profile-fields")({ component: ProfileFields });

type FieldType = keyof typeof PROFILE_FIELD_TYPE_LABELS;
const FLAGS = [
  { key: "required", label: msg`Required` },
  { key: "onSignup", label: msg`Ask at sign-up` },
  { key: "memberEditable", label: msg`Members can edit` },
  { key: "adminOnly", label: msg`Admins only` },
  { key: "showOnProfile", label: msg`Show on profile` },
] as const;
type Flag = (typeof FLAGS)[number]["key"];

/** Admin: custom profile fields (types, the five settings, order), asking members to fill one in, and default directory filters. */
function ProfileFields() {
  const { t, i18n } = useLingui();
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
        <h1 className="font-sans font-semibold text-title">
          <Trans>Profile fields</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Custom fields on member profiles. Admin-only fields don't appear on profiles or in directory filters, and aren't shared with Agents.</Trans>
        </p>
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {ask.data && (
        <p className="text-sm text-muted-foreground">
          <Plural value={ask.data.notified} one="Asked # member to fill it in." other="Asked # members to fill it in." />
        </p>
      )}
      <div className="divide-y rounded-xl border">
        {items.length === 0 && <EmptyState compact title={t`No profile fields yet`} noAction="The create form is on this page" />}
        {items.map((f, i) => (
          <div key={f.id} className="space-y-2 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 font-medium break-words">{f.label}</span>
              <Badge>{i18n._(PROFILE_FIELD_TYPE_LABELS[f.type])}</Badge>
              {f.options.length > 0 && <span className="truncate text-meta text-muted-foreground">{f.options.join(" / ")}</span>}
              <span className="ml-auto flex flex-wrap justify-end gap-1">
                <Button size="icon" variant="ghost" aria-label={t`Move up`} disabled={i === 0 || reorder.isPending} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button size="icon" variant="ghost" aria-label={t`Move down`} disabled={i === items.length - 1 || reorder.isPending} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
                <Button size="sm" variant="ghost" disabled={ask.isPending || (!f.memberEditable && !f.onSignup)} onClick={() => ask.mutate({ fieldId: f.id })}>
                  <Bell /> <Trans>Ask members to fill in</Trans>
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="text-destructive"
                  aria-label={t`Delete`}
                  onClick={async () => {
                    const label = f.label;
                    if (await askToConfirm({ title: t`Delete "${label}"?`, description: t`Every member's answer will be deleted too.`, action: t`Delete field` })) remove.mutate({ fieldId: f.id });
                  }}
                >
                  <Trash2 />
                </Button>
              </span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {FLAGS.map((flag) => (
                <label key={flag.key} className="flex items-center gap-1.5 text-meta">
                  <input type="checkbox" checked={f[flag.key]} disabled={update.isPending} onChange={(e) => update.mutate({ fieldId: f.id, [flag.key]: e.target.checked })} />
                  {t(flag.label)}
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
  const { t, i18n } = useLingui();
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
    <form className="space-y-3 rounded-xl border p-4 sm:p-5" onSubmit={submit}>
      <h2 className="text-body font-semibold">
        <Trans>Add field</Trans>
      </h2>
      <div className="flex flex-wrap gap-2">
        <select aria-label={t`Field type`} className={`${inputClass} w-auto max-w-full`} value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {Object.entries(PROFILE_FIELD_TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k} disabled={k === "headline" && hasHeadline}>
              {i18n._(v)}
            </option>
          ))}
        </select>
        <input aria-label={t`Field name`} className={`${inputClass} min-w-0 flex-1 basis-48`} placeholder={t`Field name, e.g. City`} required maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
      </div>
      {withOptions && <textarea aria-label={t`Options`} className={inputClass} rows={3} placeholder={t`One option per line`} value={options} onChange={(e) => setOptions(e.target.value)} />}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {FLAGS.map((flag) => (
          <label key={flag.key} className="flex items-center gap-1.5 text-meta">
            <input type="checkbox" checked={flags[flag.key]} onChange={(e) => setFlags({ ...flags, [flag.key]: e.target.checked })} />
            {t(flag.label)}
          </label>
        ))}
      </div>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <Button type="submit" disabled={create.isPending}>
        <Trans>Add</Trans>
      </Button>
    </form>
  );
}

/** Which filters the member directory shows before members add their own. */
function DefaultFilters({ fields }: { fields: ProfileField[] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.directory.settings.queryOptions());
  const update = useMutation(orpc.directory.updateSettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.directory.key() }) }));
  if (!settings.data) return null;
  const chosen = settings.data.defaultFilters;
  const options = [
    { key: "kind", label: t`Type (member / Agent)` },
    { key: "tag", label: t`Member tags` },
    { key: "online", label: t`Online status` },
    ...fields.filter((f) => f.showOnProfile && !f.adminOnly).map((f) => ({ key: f.id, label: f.label })),
  ];
  return (
    <section className="space-y-3 rounded-xl border p-4 sm:p-5">
      <h2 className="text-body font-semibold">
        <Trans>Default member directory filters</Trans>
      </h2>
      <p className="text-meta text-muted-foreground">
        <Trans>Members see these filters first when they open the directory. Members can only filter by public fields.</Trans>
      </p>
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
