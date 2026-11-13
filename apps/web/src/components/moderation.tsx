import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Client } from "@terminus/client";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { formatChatTime } from "@/lib/chat";
import { ErrorState } from "@/components/ui/states";

export type LogEntry = Awaited<ReturnType<Client["moderation"]["log"]>>["items"][number];
type Restrictions = Awaited<ReturnType<Client["members"]["moderation"]>>["restrictions"];

export { REVIEW_REASONS } from "@terminus/client";
export const ACTIONS = { remove: "隐藏内容", warn: "警告", flag: "标记（发帖先审）", ban: "封禁" } as const;
export const RISK = { low: "低", medium: "中", high: "高" } as const;

/** The four flags (design: 限制，各自独立，可随时取消). */
export const RESTRICTIONS: { key: keyof Restrictions; label: string; note: string }[] = [
  { key: "postsNeedApproval", label: "发帖需先审核", note: "帖子和评论进入审核队列" },
  { key: "dmsDisabled", label: "禁止发私信", note: "仍可和管理员、版主私信" },
  { key: "chatDisabled", label: "禁止在聊天空间发言", note: "仍可阅读" },
  { key: "connectionRequestsDisabled", label: "禁止发送关注 / 连接请求", note: "连接功能上线后生效" },
];

const LOG_TEXT: Record<string, string> = {
  "reviews.approve": "通过了待审内容",
  "reviews.reject": "拒绝了待审内容",
  "reports.resolve": "处理了举报",
  "reports.dismiss": "驳回了举报，内容保留",
  "content.remove": "隐藏了内容",
  "content.restore": "恢复了被隐藏的内容",
  "members.warn": "警告了成员",
  "members.restrict": "调整了成员限制",
  "members.ban": "封禁了成员",
  "members.unban": "解除了封禁",
  "moderation.undo": "撤回了一项决定",
  "moderation.settings": "修改了审核设置",
};

/** Approved-looking decisions get the green tag, removals and bans the red one (design: 审核记录). */
function logTag(action: string) {
  if (action === "reviews.approve" || action === "reports.dismiss" || action === "content.restore" || action === "members.unban") {
    return { label: "已批准", className: "bg-success-surface text-success" };
  }
  if (action === "moderation.undo" || action === "moderation.settings" || action === "members.restrict" || action === "members.warn") {
    return { label: "调整", className: "bg-muted text-muted-foreground" };
  }
  return { label: "已拒绝", className: "bg-destructive/10 text-destructive" };
}

/** One decision in the moderation log, with undo ("撤回") and restore of hidden content. */
export function LogEntryRow({ entry }: { entry: LogEntry }) {
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => alert(e.message) };
  const undo = useMutation(orpc.moderation.undo.mutationOptions(opts));
  const restore = useMutation(orpc.moderation.restore.mutationOptions(opts));
  const tag = logTag(entry.action);
  const restrictions = entry.action === "members.restrict" ? (entry.payload.after as Restrictions | undefined) : undefined;
  return (
    <div className="flex items-start gap-3 py-3 text-sm">
      <span className={`mt-0.5 inline-flex h-6 shrink-0 items-center rounded-sm px-2 text-xs font-semibold ${tag.className}`}>{tag.label}</span>
      <div className="min-w-0 flex-1">
        <p>
          {LOG_TEXT[entry.action] ?? entry.action}
          {entry.target && <span className="font-medium">：{entry.target.displayName}</span>}
          {entry.removedCount > 0 && (
            <span className="text-muted-foreground">
              （隐藏 {entry.removedCount} 条内容{entry.payload.restoredAt ? "，已恢复" : ""}）
            </span>
          )}
        </p>
        {restrictions && (
          <p className="text-meta text-muted-foreground">
            {RESTRICTIONS.filter((r) => restrictions[r.key])
              .map((r) => r.label)
              .join("、") || "取消全部限制"}
          </p>
        )}
        {entry.note && <p className="text-meta text-muted-foreground">备注：{entry.note}</p>}
        <p className="text-meta text-muted-foreground">
          {entry.actor.displayName}
          {entry.viaAgent && ` · 经由 ${entry.viaAgent.displayName}`} · {formatChatTime(entry.createdAt)}
          {entry.undoneAt && ` · 已被 ${entry.undoneBy?.displayName ?? ""} 撤回`}
        </p>
      </div>
      <div className="flex shrink-0 gap-1">
        {entry.canRestore && (
          <Button size="sm" variant="ghost" disabled={restore.isPending} onClick={() => restore.mutate({ entryId: entry.id })}>
            恢复内容
          </Button>
        )}
        {entry.canUndo && (
          <Button size="sm" variant="ghost" disabled={undo.isPending} onClick={() => undo.mutate({ entryId: entry.id })}>
            撤回
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The ban dialog (design: 封禁对话框): the banned person cannot sign in, see the community or apply again with
 * the same email; optionally hide what they wrote in the last 7 days (restorable from the log). Admins only.
 * From a report, the ban resolves that report.
 */
export function BanDialog({
  actor,
  reportId,
  open,
  onOpenChange,
}: {
  actor: { id: string; displayName: string };
  reportId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const summary = useQuery(orpc.members.moderation.queryOptions({ input: { actorId: actor.id } }));
  const [purge, setPurge] = useState(true);
  const [note, setNote] = useState("");
  const done = { onSuccess: () => (queryClient.invalidateQueries(), onOpenChange(false)) };
  const ban = useMutation(orpc.members.setStatus.mutationOptions(done));
  const viaReport = useMutation(orpc.reports.review.mutationOptions(done));
  const recent = summary.data?.recent;
  const error = ban.error ?? viaReport.error;
  const confirm = () =>
    reportId
      ? viaReport.mutate({ reportId, decision: "resolve", action: "ban", deleteRecentContent: purge, note: note || null })
      : ban.mutate({ actorId: actor.id, status: "banned", deleteRecentContent: purge, note: note || null });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`封禁${actor.displayName}？`}
      description="对方将无法登录和查看社区，也不能用同一邮箱重新注册或申请。"
    >
      <label className="flex items-start gap-2 rounded-xl border p-3 text-sm">
        <input type="checkbox" className="mt-1" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
        <span>
          同时删除近 {recent?.days ?? 7} 天的内容
          {recent && (
            <span className="block text-meta text-muted-foreground">
              帖子 {recent.posts} 篇、评论 {recent.comments} 条、消息 {recent.messages} 条。可在审核记录里恢复。
            </span>
          )}
        </span>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium">内部备注（只有管理员可见）</span>
        <textarea
          className="w-full rounded-[10px] border border-input bg-transparent px-3 py-2 text-sm"
          rows={2}
          maxLength={1000}
          placeholder="例如：多个空间发布引流广告"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button variant="destructive" disabled={ban.isPending || viaReport.isPending} onClick={confirm}>
          封禁
        </Button>
      </div>
    </Dialog>
  );
}

const STATE = { invited: "已邀请", pending: "待审批", active: "正常", banned: "已封禁", deactivated: "已停用" } as const;

/**
 * Member detail for moderators (design: 成员详情): state, how often reported, the four independent flags,
 * a warning, ban (admins), and the member's moderation log.
 */
export function MemberPanel({
  actorId,
  isAdmin,
  open,
  onOpenChange,
}: {
  actorId: string;
  isAdmin: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const summary = useQuery(orpc.members.moderation.queryOptions({ input: { actorId } }));
  const log = useQuery(orpc.moderation.log.queryOptions({ input: { actorId, limit: 20 } }));
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const restrict = useMutation(orpc.members.setRestrictions.mutationOptions(opts));
  const warn = useMutation(orpc.members.warn.mutationOptions({ ...opts, onSuccess: () => (setWarning(""), queryClient.invalidateQueries()) }));
  const [warning, setWarning] = useState("");
  const [banning, setBanning] = useState(false);
  const m = summary.data;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={m ? `成员详情 · ${m.actor.displayName}` : "成员详情"} className="w-[36rem]">
      {m && (
        <>
          <div className="flex items-center gap-3">
            <ActorAvatar actor={m.actor} size={40} />
            <div className="text-sm">
              <div className="font-medium">
                {m.actor.displayName} <span className="text-muted-foreground">@{m.actor.handle}</span>
              </div>
              <div className="text-meta text-muted-foreground">
                {STATE[m.state]} · {m.joinedAt.toLocaleDateString("zh-CN")} 加入 · 被举报 {m.reports.total} 次
                {m.reports.byAgents > 0 && ` · Agent 标记 ${m.reports.byAgents} 次`}
              </div>
            </div>
          </div>
          {m.role === "member" ? (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">限制（各自独立，可随时取消）</h3>
              {RESTRICTIONS.map((r) => (
                <label key={r.key} className="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={m.restrictions[r.key]}
                    disabled={restrict.isPending}
                    onChange={(e) => restrict.mutate({ actorId, [r.key]: e.target.checked })}
                  />
                  <span>
                    {r.label}
                    <span className="block text-xs text-muted-foreground">{r.note}</span>
                  </span>
                </label>
              ))}
              {restrict.error && <p className="text-sm text-destructive">{restrict.error.message}</p>}
            </section>
          ) : (
            <p className="text-sm text-muted-foreground">管理员和版主不能被限制。</p>
          )}
          {m.role === "member" && m.state !== "banned" && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">警告</h3>
              <div className="flex gap-2">
                <input
                  className="h-9 flex-1 rounded-[10px] border border-input bg-transparent px-3 text-sm"
                  placeholder="对方会收到这条提醒"
                  maxLength={1000}
                  value={warning}
                  onChange={(e) => setWarning(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!warning.trim() || warn.isPending}
                  onClick={() => warn.mutate({ actorId, note: warning.trim() })}
                >
                  发送警告
                </Button>
              </div>
              {warn.isSuccess && <p className="text-meta text-muted-foreground">已发送。</p>}
            </section>
          )}
          {isAdmin && m.role === "member" && m.state !== "banned" && (
            <div className="flex justify-end">
              <Button variant="destructive" size="sm" onClick={() => setBanning(true)}>
                封禁
              </Button>
            </div>
          )}
          <section>
            <h3 className="text-sm font-semibold">审核记录</h3>
            {log.data?.items.length === 0 && <p className="py-2 text-sm text-muted-foreground">还没有记录。</p>}
            <div className="divide-y">
              {log.data?.items.map((e) => (
                <LogEntryRow key={e.id} entry={e} />
              ))}
            </div>
          </section>
          {banning && <BanDialog actor={m.actor} open onOpenChange={setBanning} />}
        </>
      )}
      {summary.error && <ErrorState error={summary.error} onRetry={() => summary.refetch()} />}
    </Dialog>
  );
}

/** A small badge for the inbox count in the nav. */
export function useModerationCount(enabled: boolean) {
  const counts = useQuery({ ...orpc.moderation.counts.queryOptions(), enabled, refetchInterval: 60_000 });
  return counts.data ? counts.data.reviews + counts.data.reports : 0;
}
