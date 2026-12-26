import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { msg, plural, t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate, intlTag, type Client } from "@terminus/client";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { formatChatTime } from "@/lib/chat";
import { QueryState, Skeleton } from "@/components/ui/states";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast";

export type LogEntry = Awaited<ReturnType<Client["moderation"]["log"]>>["items"][number];
type Restrictions = Awaited<ReturnType<Client["members"]["moderation"]>>["restrictions"];

export { REVIEW_REASONS } from "@terminus/client";
/** Moderation actions and risk levels. Getters, so each read is in the active language. */
export const ACTIONS = {
  get remove() {
    return t`Hide content`;
  },
  get warn() {
    return t({ message: "Warn", context: "moderation action" });
  },
  get flag() {
    return t`Flag (review posts first)`;
  },
  get ban() {
    return t({ message: "Ban", context: "moderation action" });
  },
};
export const RISK = {
  get low() {
    return t({ message: "Low", context: "risk" });
  },
  get medium() {
    return t({ message: "Medium", context: "risk" });
  },
  get high() {
    return t({ message: "High", context: "risk" });
  },
};

/** The four flags (design: restrictions are independent and can be lifted at any time). */
export const RESTRICTIONS: { key: keyof Restrictions; label: string; note: string }[] = [
  {
    key: "postsNeedApproval",
    get label() {
      return t`Posts need approval first`;
    },
    get note() {
      return t`Posts and comments go to the review queue`;
    },
  },
  {
    key: "dmsDisabled",
    get label() {
      return t`No direct messages`;
    },
    get note() {
      return t`Can still message admins and moderators`;
    },
  },
  {
    key: "chatDisabled",
    get label() {
      return t`Can't post in chat spaces`;
    },
    get note() {
      return t`Can still read`;
    },
  },
  {
    key: "connectionRequestsDisabled",
    get label() {
      return t`Can't send follow or connection requests`;
    },
    get note() {
      return t`Takes effect once connections launch`;
    },
  },
];

const LOG_TEXT = {
  "reviews.approve": msg`Approved pending content`,
  "reviews.reject": msg`Rejected pending content`,
  "reports.resolve": msg`Resolved a report`,
  "reports.dismiss": msg`Dismissed a report and kept the content`,
  "content.remove": msg`Hid content`,
  "content.restore": msg`Restored hidden content`,
  "members.warn": msg`Warned a member`,
  "members.restrict": msg`Changed a member's restrictions`,
  "members.ban": msg`Banned a member`,
  "members.unban": msg`Lifted a ban`,
  "moderation.undo": msg`Undid a decision`,
  "moderation.settings": msg`Changed moderation settings`,
} as const;

/** Approved-looking decisions get the green tag, removals and bans the red one (design: moderation log). */
function logTag(action: string) {
  if (action === "reviews.approve" || action === "reports.dismiss" || action === "content.restore" || action === "members.unban") {
    return { label: msg({ message: "Approved", context: "moderation decision" }), tone: "success" as const };
  }
  if (action === "moderation.undo" || action === "moderation.settings" || action === "members.restrict" || action === "members.warn") {
    return { label: msg({ message: "Adjusted", context: "moderation decision" }), tone: "neutral" as const };
  }
  return { label: msg({ message: "Rejected", context: "moderation decision" }), tone: "danger" as const };
}

/** One decision in the moderation log, with undo and restore of hidden content. */
export function LogEntryRow({ entry }: { entry: LogEntry }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => toast({ message: e.message, tone: "error" }) };
  const undo = useMutation(orpc.moderation.undo.mutationOptions(opts));
  const restore = useMutation(orpc.moderation.restore.mutationOptions(opts));
  const tag = logTag(entry.action);
  const restrictions = entry.action === "members.restrict" ? (entry.payload.after as Restrictions | undefined) : undefined;
  const known = LOG_TEXT[entry.action as keyof typeof LOG_TEXT];
  const what = known ? t(known) : entry.action;
  const targetName = entry.target?.displayName;
  const removed = entry.removedCount;
  const note = entry.note;
  const agentName = entry.viaAgent?.displayName;
  const undoneBy = entry.undoneBy?.displayName ?? "";
  return (
    <div className="flex flex-wrap items-start gap-3 py-3 text-sm">
      <Badge tone={tag.tone} className="mt-0.5">{t(tag.label)}</Badge>
      <div className="min-w-0 flex-1">
        <p>
          {targetName ? (
            <Trans>
              {what}: <span className="font-medium">{targetName}</span>
            </Trans>
          ) : (
            what
          )}
          {removed > 0 && (
            <span className="text-muted-foreground">
              {" "}
              {entry.payload.restoredAt ? (
                <Plural value={removed} one="(# item hidden, restored)" other="(# items hidden, restored)" />
              ) : (
                <Plural value={removed} one="(# item hidden)" other="(# items hidden)" />
              )}
            </span>
          )}
        </p>
        {restrictions && (
          <p className="text-meta text-muted-foreground">
            {new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(RESTRICTIONS.filter((r) => restrictions[r.key]).map((r) => r.label)) || t`All restrictions lifted`}
          </p>
        )}
        {note && (
          <p className="text-meta text-muted-foreground">
            <Trans>Note: {note}</Trans>
          </p>
        )}
        <p className="text-meta text-muted-foreground">
          {entry.actor.displayName}
          {agentName && ` · ${t`via ${agentName}`}`} · {formatChatTime(entry.createdAt)}
          {entry.undoneAt && ` · ${t`undone by ${undoneBy}`}`}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-1">
        {entry.canRestore && (
          <Button size="sm" variant="ghost" disabled={restore.isPending} onClick={() => restore.mutate({ entryId: entry.id })}>
            <Trans>Restore content</Trans>
          </Button>
        )}
        {entry.canUndo && (
          <Button size="sm" variant="ghost" disabled={undo.isPending} onClick={() => undo.mutate({ entryId: entry.id })}>
            <Trans>Undo</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * The ban dialog: the banned person cannot sign in, see the community or apply again with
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
  const { t } = useLingui();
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
  const name = actor.displayName;
  const days = recent?.days ?? 7;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Ban ${name}?`} description={t`They won't be able to sign in or see the community, and can't register or apply again with the same email.`}>
      <label className="flex items-start gap-2 rounded-xl border p-3 text-sm">
        <input type="checkbox" className="mt-1" checked={purge} onChange={(e) => setPurge(e.target.checked)} />
        <span>
          <Plural value={days} one="Also delete their content from the last day" other="Also delete their content from the last # days" />
          {recent && (
            <span className="block text-meta text-muted-foreground">
              <RecentCounts posts={recent.posts} comments={recent.comments} messages={recent.messages} />
            </span>
          )}
        </span>
      </label>
      <label className="space-y-1 text-sm">
        <span className="font-medium">
          <Trans>Internal note (only admins can see it)</Trans>
        </span>
        <textarea
          className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm"
          rows={2}
          maxLength={1000}
          placeholder={t`For example: posted spam ads in several spaces`}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="destructive" disabled={ban.isPending || viaReport.isPending} onClick={confirm}>
          <Trans context="moderation action">Ban</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

function RecentCounts({ posts, comments, messages }: { posts: number; comments: number; messages: number }) {
  const postsText = plural(posts, { one: "# post", other: "# posts" });
  const commentsText = plural(comments, { one: "# comment", other: "# comments" });
  const messagesText = plural(messages, { one: "# message", other: "# messages" });
  return <>{t`${postsText}, ${commentsText}, ${messagesText}. You can restore them from the moderation log.`}</>;
}

const STATE = {
  invited: msg`Invited`,
  pending: msg`Pending approval`,
  active: msg({ message: "Active", context: "member state" }),
  banned: msg`Banned`,
  deactivated: msg`Deactivated`,
} as const;

/**
 * Member detail for moderators: state, how often reported, the four independent flags,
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
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const summary = useQuery(orpc.members.moderation.queryOptions({ input: { actorId } }));
  const log = useQuery(orpc.moderation.log.queryOptions({ input: { actorId, limit: 20 } }));
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const restrict = useMutation(orpc.members.setRestrictions.mutationOptions(opts));
  const warn = useMutation(orpc.members.warn.mutationOptions({ ...opts, onSuccess: () => (setWarning(""), queryClient.invalidateQueries()) }));
  const [warning, setWarning] = useState("");
  const [banning, setBanning] = useState(false);
  const m = summary.data;
  const name = m?.actor.displayName;
  const joined = m ? formatDate(m.joinedAt) : "";
  const reports = m?.reports.total ?? 0;
  const byAgents = m?.reports.byAgents ?? 0;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={m ? t`Member details · ${name}` : t`Member details`} className="w-[36rem]">
      {m && (
        <>
          <div className="flex items-center gap-3">
            <ActorAvatar actor={m.actor} size={40} />
            <div className="min-w-0 text-sm">
              <div className="font-medium">
                {m.actor.displayName} <span className="text-muted-foreground">@{m.actor.handle}</span>
              </div>
              <div className="text-meta text-muted-foreground">
                {t(STATE[m.state])} · {t`Joined ${joined}`} · {plural(reports, { one: "Reported # time", other: "Reported # times" })}
                {byAgents > 0 && ` · ${plural(byAgents, { one: "Flagged by an Agent # time", other: "Flagged by an Agent # times" })}`}
              </div>
            </div>
          </div>
          {m.role === "member" ? (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">
                <Trans>Restrictions (independent of each other, can be lifted at any time)</Trans>
              </h3>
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
                    <span className="block text-meta text-muted-foreground">{r.note}</span>
                  </span>
                </label>
              ))}
              {restrict.error && <p className="text-sm text-destructive">{restrict.error.message}</p>}
            </section>
          ) : (
            <p className="text-sm text-muted-foreground">
              <Trans>Admins and moderators can't be restricted.</Trans>
            </p>
          )}
          {m.role === "member" && m.state !== "banned" && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">
                <Trans context="noun">Warning</Trans>
              </h3>
              <div className="flex flex-wrap gap-2">
                <input aria-label={t`Warning message`}
                  className="h-9 min-w-0 flex-1 basis-48 rounded-lg border border-input bg-transparent px-3 text-sm"
                  placeholder={t`They'll receive this as a reminder`}
                  maxLength={1000}
                  value={warning}
                  onChange={(e) => setWarning(e.target.value)}
                />
                <Button size="sm" variant="outline" disabled={!warning.trim() || warn.isPending} onClick={() => warn.mutate({ actorId, note: warning.trim() })}>
                  <Trans>Send warning</Trans>
                </Button>
              </div>
              {warn.isSuccess && (
                <p className="text-meta text-muted-foreground">
                  <Trans>Sent.</Trans>
                </p>
              )}
            </section>
          )}
          {isAdmin && m.role === "member" && m.state !== "banned" && (
            <div className="flex justify-end">
              <Button variant="destructive" size="sm" onClick={() => setBanning(true)}>
                <Trans context="moderation action">Ban</Trans>
              </Button>
            </div>
          )}
          <section>
            <h3 className="text-sm font-semibold">
              <Trans>Moderation log</Trans>
            </h3>
            {log.data?.items.length === 0 && (
              <p className="py-2 text-sm text-muted-foreground">
                <Trans>No entries yet.</Trans>
              </p>
            )}
            <div className="divide-y">
              {log.data?.items.map((e) => (
                <LogEntryRow key={e.id} entry={e} />
              ))}
            </div>
          </section>
          {banning && <BanDialog actor={m.actor} open onOpenChange={setBanning} />}
        </>
      )}
      {!summary.data && <QueryState compact query={summary} skeleton={<Skeleton className="h-32 rounded-xl" />} />}
    </Dialog>
  );
}

/** A small badge for the inbox count in the nav. */
export function useModerationCount(enabled: boolean) {
  const counts = useQuery({ ...orpc.moderation.counts.queryOptions(), enabled, refetchInterval: 60_000 });
  return counts.data ? counts.data.reviews + counts.data.reports : 0;
}
