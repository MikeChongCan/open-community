import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Copy, Link2, Upload } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";

export const Route = createFileRoute("/_app/admin/invites")({ component: Invites });

const problemLabels = { revoked: "已撤销", expired: "已过期", used_up: "次数已用完" } as const;
const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

/** Admin: invite links (with access groups, expiry and a use limit) and bulk email invites from a CSV. */
function Invites() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">邀请</h1>
        <p className="mt-1 text-sm text-muted-foreground">通过邀请链接或邮件邀请加入的人无需审批，"仅邀请"的社区也能注册。</p>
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
      <div className="font-medium">加入后自动获得的访问组</div>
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
      <div className="font-medium">加入后自动获得的成员标签</div>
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
      <h2 className="text-h2 font-semibold">邀请链接</h2>
      <div className="space-y-3 rounded-xl border p-4">
        <input className={inputClass} placeholder="名称（可选），例如：春季班" maxLength={100} value={label} onChange={(e) => setLabel(e.target.value)} />
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex items-center gap-2">
            有效期
            <select
              className="h-8 rounded-md border border-input bg-transparent px-2"
              value={expiresInDays ?? ""}
              onChange={(e) => setExpiresInDays(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="1">1 天</option>
              <option value="7">7 天</option>
              <option value="30">30 天</option>
              <option value="">永久</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            最多使用
            <input
              className="h-8 w-24 rounded-md border border-input bg-transparent px-2"
              type="number"
              min={1}
              placeholder="不限"
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
            次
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
            <Link2 /> 生成链接
          </Button>
        </div>
      </div>

      {links.isSuccess && links.data.items.length === 0 && <p className="text-sm text-muted-foreground">还没有邀请链接。</p>}
      <div className="space-y-2">
        {links.data?.items.map((l) => (
          <div key={l.id} className={`space-y-1 rounded-lg border p-3 text-sm ${l.problem ? "text-muted-foreground" : ""}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">
                {l.label ?? "未命名链接"}
                {l.problem && <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-normal">{problemLabels[l.problem]}</span>}
              </span>
              <span className="flex shrink-0 gap-1">
                {!l.problem && (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => copy(l.token)}>
                      <Copy /> {copied === l.token ? "已复制" : "复制"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={revoke.isPending}
                      onClick={() => confirm("撤销后链接立即失效，已加入的人不受影响。") && revoke.mutate({ inviteLinkId: l.id })}
                    >
                      撤销
                    </Button>
                  </>
                )}
              </span>
            </div>
            {!l.problem && <code className="block truncate text-xs text-muted-foreground">{inviteUrl(l.token)}</code>}
            <div className="text-xs text-muted-foreground">
              已使用 {l.useCount}
              {l.maxUses !== null && ` / ${l.maxUses}`} 次 · {l.expiresAt ? `${l.expiresAt.toLocaleDateString("zh-CN")} 过期` : "永久有效"}
              {l.accessGroups.length > 0 && ` · 访问组：${l.accessGroups.map((g) => g.name).join("、")}`}
              {l.tags.length > 0 && ` · 标签：${l.tags.map((t) => `${t.emoji ?? ""}${t.name}`).join("、")}`}
            </div>
          </div>
        ))}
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

const reasonLabels = { invalid: "邮箱格式不对", duplicate: "重复", exists: "已是成员或已邀请" } as const;

function EmailInvites() {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [tagIds, setTagIds] = useState<string[]>([]);
  const send = useMutation(orpc.invites.email.mutationOptions({ onSuccess: () => (setText(""), queryClient.invalidateQueries()) }));
  const rows = parseCsv(text);

  return (
    <section className="space-y-4">
      <h2 className="text-h2 font-semibold">邮件邀请（CSV）</h2>
      <div className="space-y-3 rounded-xl border p-4">
        <p className="text-sm text-muted-foreground">每行一位：邮箱，名字（可选）。被邀请的人会收到邮件，用该邮箱获取验证码即可登录，无需审批。</p>
        <textarea className={`${inputClass} font-mono`} rows={5} placeholder={"ann@example.com, Ann\nbo@example.com"} value={text} onChange={(e) => setText(e.target.value)} />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-accent-foreground hover:underline">
          <Upload className="size-4" /> 选择 CSV 文件
          <input type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? "")} />
        </label>
        <GroupPicker value={groupIds} onChange={setGroupIds} />
        <TagPicker value={tagIds} onChange={setTagIds} />
        {send.error && <p className="text-sm text-destructive">{send.error.message}</p>}
        <div className="flex items-center justify-end gap-3">
          <span className="text-sm text-muted-foreground">识别到 {rows.length} 个邮箱</span>
          <Button size="sm" disabled={rows.length === 0 || rows.length > 500 || send.isPending} onClick={() => send.mutate({ invitees: rows, accessGroupIds: groupIds, tagIds })}>
            发送邀请
          </Button>
        </div>
        {send.data && (
          <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
            <div>已邀请 {send.data.invited.length} 人。</div>
            {send.data.skipped.map((s) => (
              <div key={s.email} className="text-muted-foreground">
                跳过 {s.email}：{reasonLabels[s.reason]}
              </div>
            ))}
            {send.data.undelivered.length > 0 && <div className="text-destructive">邮件发送失败：{send.data.undelivered.join("、")}</div>}
          </div>
        )}
      </div>
    </section>
  );
}
