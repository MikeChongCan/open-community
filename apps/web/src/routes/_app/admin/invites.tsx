import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Copy, Link2, Upload } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate, intlTag } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { QueryState, EmptyState } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/invites")({ component: Invites });

const problemLabels = { revoked: msg`Revoked`, expired: msg`Expired`, used_up: msg`No uses left` } as const;
const list = (items: string[]) => new Intl.ListFormat(intlTag()).format(items);
const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

/** Admin: invite links (with access groups, expiry and a use limit) and bulk email invites from a CSV. */
function Invites() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Invites</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>People who join through an invite link or email invite skip approval, and can sign up even when the community is invite-only.</Trans>
        </p>
      </div>
      <InviteLinks />
      <EmailInvites />
    </div>
  );
}

function GroupPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const groups = useQuery(orpc.accessGroups.list.queryOptions());
  if (!groups.data?.items.length) return null;
  return (
    <div className="space-y-1 text-sm">
      <div className="font-medium">
        <Trans>Access groups granted on joining</Trans>
      </div>
      <div className="flex flex-wrap gap-3">
        {groups.data.items.map((g) => (
          <label key={g.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={value.includes(g.id)} onChange={() => onChange(value.includes(g.id) ? value.filter((x) => x !== g.id) : [...value, g.id])} />
            {g.name}
          </label>
        ))}
      </div>
    </div>
  );
}

function TagPicker({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) {
  const tags = useQuery(orpc.memberTags.list.queryOptions());
  if (!tags.data?.items.length) return null;
  return (
    <div className="space-y-1 text-sm">
      <div className="font-medium">
        <Trans>Member tags given on joining</Trans>
      </div>
      <div className="flex flex-wrap gap-3">
        {tags.data.items.map((t) => (
          <label key={t.id} className="flex items-center gap-1.5">
            <input type="checkbox" checked={value.includes(t.id)} onChange={() => onChange(value.includes(t.id) ? value.filter((x) => x !== t.id) : [...value, t.id])} />
            {t.emoji} {t.name}
          </label>
        ))}
      </div>
    </div>
  );
}

function InviteLinks() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const links = useQuery(orpc.invites.list.queryOptions());
  const [label, setLabel] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [expiresInDays, setExpiresInDays] = useState<number | null>(7);
  const [maxUses, setMaxUses] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const invalidate = () => queryClient.invalidateQueries();
  const create = useMutation(orpc.invites.create.mutationOptions({ onSuccess: () => (setLabel(""), setMaxUses(""), invalidate()) }));
  const revoke = useMutation(orpc.invites.revoke.mutationOptions({ onSuccess: invalidate }));
  const copy = async (token: string) => {
    await navigator.clipboard?.writeText(inviteUrl(token)).catch(() => {});
    setCopied(token);
  };

  return (
    <section className="space-y-4">
      <h2 className="text-h2 font-semibold">
        <Trans>Invite links</Trans>
      </h2>
      <div className="space-y-3 rounded-xl border p-4">
        <Field label={t`Name`}>
          <input className={inputClass} placeholder={t`Name (optional), for example: Spring cohort`} maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex items-center gap-2">
            <Trans>Expires after</Trans>
            <select
              className="h-8 rounded-lg border border-input bg-transparent px-2"
              value={expiresInDays ?? ""}
              onChange={(e) => setExpiresInDays(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="1">{t`1 day`}</option>
              <option value="7">{t`7 days`}</option>
              <option value="30">{t`30 days`}</option>
              <option value="">{t`Never`}</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <Trans>Max uses</Trans>
            <input
              className="h-8 w-24 rounded-lg border border-input bg-transparent px-2"
              type="number"
              min={1}
              placeholder={t`No limit`}
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </label>
        </div>
        <GroupPicker value={groupIds} onChange={setGroupIds} />
        <TagPicker value={tagIds} onChange={setTagIds} />
        {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
        <div className="flex justify-end">
          <Button
            size="sm"
            disabled={create.isPending}
            onClick={() => create.mutate({ label: label || null, accessGroupIds: groupIds, tagIds, expiresInDays, maxUses: maxUses ? Number(maxUses) : null })}
          >
            <Link2 /> <Trans>Create link</Trans>
          </Button>
        </div>
      </div>

      {!links.data && <QueryState query={links} />}
      {links.isSuccess && links.data.items.length === 0 && <EmptyState compact title={t`No invite links yet`} noAction="The create form is on this page" />}
      <div className="space-y-2">
        {links.data?.items.map((l) => {
          const used = l.useCount;
          const max = l.maxUses;
          const expires = l.expiresAt ? formatDate(l.expiresAt) : null;
          const groups = list(l.accessGroups.map((g) => g.name));
          const tags = list(l.tags.map((tag) => `${tag.emoji ?? ""}${tag.name}`));
          return (
          <div key={l.id} className={`space-y-1 rounded-lg border p-3 text-sm ${l.problem ? "text-muted-foreground" : ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 font-medium break-words">
                {l.label ?? t`Untitled link`}
                {l.problem && <Badge className="ml-2">{i18n._(problemLabels[l.problem])}</Badge>}
              </span>
              <span className="flex shrink-0 flex-wrap gap-1">
                {!l.problem && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => copy(l.token)}>
                      <Copy /> {copied === l.token ? t`Copied` : t`Copy`}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={revoke.isPending}
                      onClick={async () => (await askToConfirm({ title: t`Revoke this invite link?`, description: t`The link stops working right away. People who already joined are not affected.`, action: t`Revoke link` })) && revoke.mutate({ inviteLinkId: l.id })}
                    >
                      <Trans>Revoke</Trans>
                    </Button>
                  </>
                )}
              </span>
            </div>
            {!l.problem && <code className="block truncate text-meta text-muted-foreground">{inviteUrl(l.token)}</code>}
            <div className="text-meta text-muted-foreground">
              {max !== null ? <Trans>Used {used} / {max}</Trans> : <Plural value={used} one="Used # time" other="Used # times" />} ·{" "}
              {expires ? <Trans>Expires {expires}</Trans> : <Trans>Never expires</Trans>}
              {l.accessGroups.length > 0 && (
                <>
                  {" · "}
                  <Trans>Access groups: {groups}</Trans>
                </>
              )}
              {l.tags.length > 0 && (
                <>
                  {" · "}
                  <Trans>Tags: {tags}</Trans>
                </>
              )}
            </div>
          </div>
          );
        })}
      </div>
    </section>
  );
}

/** Reads emails (and an optional name) from CSV text: any cell with an @ is the email, the next non-empty cell the name. */
function parseCsv(text: string) {
  const rows: { email: string; name?: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, ""));
    const i = cells.findIndex((c) => c.includes("@"));
    if (i === -1) continue;
    const name = cells.find((c, j) => j !== i && c);
    rows.push({ email: cells[i]!, ...(name ? { name } : {}) });
  }
  return rows;
}

const reasonLabels = { invalid: msg`Invalid email address`, duplicate: msg`Duplicate`, exists: msg`Already a member or already invited` } as const;

function EmailInvites() {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const send = useMutation(orpc.invites.email.mutationOptions({ onSuccess: () => (setText(""), queryClient.invalidateQueries()) }));
  const rows = parseCsv(text);
  const undelivered = list(send.data?.undelivered ?? []);

  return (
    <section className="space-y-4">
      <h2 className="text-h2 font-semibold">
        <Trans>Email invites (CSV)</Trans>
      </h2>
      <div className="space-y-3 rounded-xl border p-4">
        <p className="text-sm text-muted-foreground">
          <Trans>One person per line: email, name (optional). Invitees get an email and can sign in with a verification code sent to that address, without approval.</Trans>
        </p>
        <textarea aria-label={t`Email addresses and names`} className={`${inputClass} font-mono`} rows={5} placeholder={"ann@example.com, Ann\nbo@example.com"} value={text} onChange={(e) => setText(e.target.value)} />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-accent-foreground hover:underline">
          <Upload className="size-4 shrink-0" /> <Trans>Choose a CSV file</Trans>
          <input type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? "")} />
        </label>
        <GroupPicker value={groupIds} onChange={setGroupIds} />
        <TagPicker value={tagIds} onChange={setTagIds} />
        {send.error && <p className="text-sm text-destructive">{send.error.message}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <span className="text-sm text-muted-foreground">
            <Plural value={rows.length} one="# email found" other="# emails found" />
          </span>
          <Button size="sm" disabled={rows.length === 0 || rows.length > 500 || send.isPending} onClick={() => send.mutate({ invitees: rows, accessGroupIds: groupIds, tagIds })}>
            <Trans>Send invites</Trans>
          </Button>
        </div>
        {send.data && (
          <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
            <div>
              <Plural value={send.data.invited.length} one="Invited # person." other="Invited # people." />
            </div>
            {send.data.skipped.map((s) => {
              const email = s.email;
              const reason = i18n._(reasonLabels[s.reason]);
              return (
                <div key={s.email} className="break-words text-muted-foreground">
                  <Trans>
                    Skipped {email}: {reason}
                  </Trans>
                </div>
              );
            })}
            {send.data.undelivered.length > 0 && (
              <div className="break-words text-destructive">
                <Trans>Couldn't send email to: {undelivered}</Trans>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
