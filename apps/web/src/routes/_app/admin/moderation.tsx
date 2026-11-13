import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { useState, type ReactNode } from "react";
import { ActorAvatar } from "@/components/actor";
import { ACTIONS, BanDialog, LogEntryRow, MemberPanel, REVIEW_REASONS, RISK } from "@/components/moderation";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { formatChatTime, REPORT_REASONS } from "@/lib/chat";
import { ErrorState } from "@/components/ui/states";

type Tab = "pending" | "approved" | "rejected" | "log" | "risky" | "settings";
type InboxItem = Awaited<ReturnType<Client["moderation"]["inbox"]>>["items"][number];
type Review = Extract<InboxItem, { kind: "review" }>["review"];
type Report = Extract<InboxItem, { kind: "report" }>["report"];

export const Route = createFileRoute("/_app/admin/moderation")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: typeof search.tab === "string" ? (search.tab as Tab) : undefined }),
  component: Moderation,
});

const TABS: Record<Tab, string> = { pending: "待处理", approved: "已批准", rejected: "已拒绝", log: "审核记录", risky: "风险成员", settings: "设置" };
const SUBJECT = { message: "消息", post: "帖子", comment: "评论", member: "成员" } as const;
const ROOM = { dm: "私信", group: "群组私信", space: "聊天空间" } as const;

/**
 * The moderation inbox (design: 内容审核): held posts and comments, member reports and agent suggestions
 * (approval cards) in one queue with pending / approved / rejected tabs; the log with undo; risky members;
 * first-post review and the word filter.
 */
function Moderation() {
  const { tab = "pending" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  const [member, setMember] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">内容审核</h1>
        <p className="mt-1 text-sm text-muted-foreground">待审的帖子和评论、成员举报、Agent 的建议都在这里。每个决定都会记录，可以撤回。判断依据见
          <Link to="/rules" className="text-accent-foreground hover:underline">
            社区规则
          </Link>
          。
        </p>
      </div>
      <div className="flex flex-wrap gap-1">
        {(Object.keys(TABS) as Tab[])
          .filter((t) => t !== "settings" || isAdmin)
          .map((t) => (
            <Button
              key={t}
              size="sm"
              variant={tab === t ? "secondary" : "ghost"}
              onClick={() => navigate({ search: { tab: t === "pending" ? undefined : t } })}
            >
              {TABS[t]}
            </Button>
          ))}
      </div>
      {(tab === "pending" || tab === "approved" || tab === "rejected") && <Inbox tab={tab} isAdmin={isAdmin} onMember={setMember} />}
      {tab === "log" && <Log />}
      {tab === "risky" && <Risky onMember={setMember} />}
      {tab === "settings" && isAdmin && <Settings />}
      {member && <MemberPanel actorId={member} isAdmin={isAdmin} open onOpenChange={(o) => !o && setMember(null)} />}
    </div>
  );
}

function Inbox({ tab, isAdmin, onMember }: { tab: "pending" | "approved" | "rejected"; isAdmin: boolean; onMember: (id: string) => void }) {
  const list = useQuery(orpc.moderation.inbox.queryOptions({ input: { tab, limit: 50 } }));
  return (
    <div className="space-y-3">
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && list.data.items.length === 0 && (
        <div className="rounded-2xl border p-8 text-center text-sm text-muted-foreground">
          {tab === "pending" ? "队列是空的，没有需要处理的内容。" : `没有${TABS[tab]}的内容。`}
        </div>
      )}
      {list.data?.items.map((item) =>
        item.kind === "review" ? (
          <ReviewCard key={item.review.id} review={item.review} />
        ) : item.report.reporter.kind === "agent" ? (
          <SuggestionCard key={item.report.id} report={item.report} isAdmin={isAdmin} onMember={onMember} />
        ) : (
          <ReportCard key={item.report.id} report={item.report} isAdmin={isAdmin} onMember={onMember} />
        ),
      )}
    </div>
  );
}

const Pill = ({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "danger" | "agent" }) => (
  <span
    className={
      tone === "danger"
        ? "rounded-sm bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive"
        : tone === "agent"
          ? "rounded-sm border border-agent-border px-1.5 py-0.5 text-xs font-medium text-agent"
          : "rounded-sm bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
    }
  >
    {children}
  </span>
);

function Person({ actor, onClick }: { actor: Review["author"]; onClick?: () => void }) {
  return (
    <button type="button" className="flex items-center gap-2 text-left text-sm hover:underline disabled:no-underline" disabled={!onClick} onClick={onClick}>
      <ActorAvatar actor={actor} size={28} />
      <span className="font-medium">{actor.displayName}</span>
      <span className="text-muted-foreground">@{actor.handle}</span>
    </button>
  );
}

function Excerpt({ title, text }: { title?: string | null; text?: string }) {
  if (!title && !text) return null;
  return (
    <blockquote className="rounded-[10px] bg-muted px-3 py-2 text-body whitespace-pre-wrap">
      {title && <span className="block font-medium">{title}</span>}
      {text}
    </blockquote>
  );
}

function NoteInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      className="h-9 w-full rounded-[10px] border border-input bg-transparent px-3 text-sm"
      maxLength={1000}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** A held post or comment: approve publishes it; reject keeps it hidden and tells the author why. */
function ReviewCard({ review }: { review: Review }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation(orpc.moderation.decide.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  return (
    <article className="space-y-3 rounded-2xl border p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {review.reasons.map((r) => (
          <Pill key={r}>
            {REVIEW_REASONS[r]}
            {r === "keyword" && review.matchedWords.length > 0 && `：${review.matchedWords.join("、")}`}
          </Pill>
        ))}
        <span className="text-muted-foreground">{review.status === "pending" ? "待审" : ""}{review.subjectType === "post" ? "帖子" : "评论"}</span>
        <span className="ml-auto text-meta text-muted-foreground">{formatChatTime(review.createdAt)}</span>
      </div>
      <Person actor={review.author} />
      {review.content && (
        <>
          <Excerpt title={review.subjectType === "post" ? review.content.title : null} text={review.content.excerpt} />
          {review.subjectType === "comment" && review.content.title && <p className="text-meta text-muted-foreground">评论在《{review.content.title}》下</p>}
          <Link to="/posts/$postId" params={{ postId: review.content.postId }} className="inline-block text-sm text-accent-foreground hover:underline">
            查看帖子
          </Link>
        </>
      )}
      {review.status === "pending" ? (
        <div className="space-y-2">
          <NoteInput value={note} onChange={setNote} placeholder="拒绝原因（作者能看到，可选）" />
          <div className="flex gap-2">
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ reviewId: review.id, decision: "approve" })}>
              通过
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ reviewId: review.id, decision: "reject", note: note || null })}
            >
              拒绝
            </Button>
          </div>
          {decide.error && <p className="text-sm text-destructive">{decide.error.message}</p>}
        </div>
      ) : (
        <p className="text-meta text-muted-foreground">
          {review.reviewedBy?.displayName} {review.status === "approved" ? "已通过" : "已拒绝"}
          {review.note && `：${review.note}`} · 在「审核记录」里可以撤回
        </p>
      )}
    </article>
  );
}

function reportExcerpt(r: Report) {
  const snap = r.snapshot as {
    excerpt?: string;
    title?: string | null;
    roomKind?: keyof typeof ROOM;
    postId?: string;
    displayName?: string;
    headline?: string | null;
  };
  const postId = r.subjectType === "post" ? r.subjectId : snap.postId;
  return { snap, postId };
}

/** Actions on a report: keep (dismiss) or act — hide the content, warn, flag (posts need approval), ban (admins). */
function ReportActions({ report, isAdmin, suggested }: { report: Report; isAdmin: boolean; suggested?: boolean }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [banning, setBanning] = useState(false);
  const review = useMutation(orpc.reports.review.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const act = (action: "remove" | "warn" | "flag" | null) => review.mutate({ reportId: report.id, decision: "resolve", action, note: note || null });
  const target = report.subjectActor;
  const isContent = report.subjectType !== "member";
  const recommended = report.suggestedAction;
  return (
    <div className="space-y-2">
      <NoteInput value={note} onChange={setNote} placeholder="备注（警告时会发给对方）" />
      <div className="flex flex-wrap gap-2">
        {suggested && recommended && (recommended !== "ban" || isAdmin) && (
          <Button size="sm" disabled={review.isPending} onClick={() => (recommended === "ban" ? setBanning(true) : act(recommended))}>
            批准：{ACTIONS[recommended]}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={review.isPending}
          onClick={() => review.mutate({ reportId: report.id, decision: "dismiss", note: note || null })}
        >
          {suggested ? "拒绝建议" : "忽略"}
        </Button>
        {isContent && recommended !== "remove" && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act("remove")}>
            隐藏
          </Button>
        )}
        {target && recommended !== "warn" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={review.isPending || !note.trim()}
            title={note.trim() ? undefined : "先写备注"}
            onClick={() => act("warn")}
          >
            警告
          </Button>
        )}
        {target && recommended !== "flag" && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act("flag")}>
            标记
          </Button>
        )}
        {target && isAdmin && recommended !== "ban" && (
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setBanning(true)}>
            封禁
          </Button>
        )}
        {!suggested && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act(null)}>
            标记为已处理
          </Button>
        )}
      </div>
      {review.error && <p className="text-sm text-destructive">{review.error.message}</p>}
      {banning && target && <BanDialog actor={target} reportId={report.id} open onOpenChange={setBanning} />}
    </div>
  );
}

function Decided({ report }: { report: Report }) {
  return (
    <p className="text-meta text-muted-foreground">
      {report.reviewedBy?.displayName}{" "}
      {report.status === "dismissed" ? "已驳回，内容保留" : `已处理${report.actionTaken ? `（${ACTIONS[report.actionTaken]}）` : ""}`}
      {report.reviewNote && `：${report.reviewNote}`} · 在「审核记录」里可以撤回
    </p>
  );
}

function ReportBody({ report, onMember }: { report: Report; onMember: (id: string) => void }) {
  const { snap, postId } = reportExcerpt(report);
  return (
    <>
      {report.subjectActor && <Person actor={report.subjectActor} onClick={() => onMember(report.subjectActor!.id)} />}
      <Excerpt title={snap.title} text={report.subjectType === "member" ? (snap.headline ?? undefined) : snap.excerpt} />
      {postId && (
        <Link to="/posts/$postId" params={{ postId }} className="text-sm text-accent-foreground hover:underline">
          查看帖子
        </Link>
      )}
    </>
  );
}

/** A member's report. */
function ReportCard({ report, isAdmin, onMember }: { report: Report; isAdmin: boolean; onMember: (id: string) => void }) {
  const { snap } = reportExcerpt(report);
  return (
    <article className="space-y-3 rounded-2xl border p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Pill tone="danger">{REPORT_REASONS[report.reason]}</Pill>
        <span className="text-muted-foreground">
          举报{SUBJECT[report.subjectType]}
          {snap.roomKind && ` · ${ROOM[snap.roomKind]}`}
        </span>
        <span className="ml-auto text-meta text-muted-foreground">{formatChatTime(report.createdAt)}</span>
      </div>
      <ReportBody report={report} onMember={onMember} />
      <p className="text-sm text-muted-foreground">
        {report.reporter.displayName} 举报{report.note && `：${report.note}`}
      </p>
      {report.status === "open" ? <ReportActions report={report} isAdmin={isAdmin} /> : <Decided report={report} />}
    </article>
  );
}

/** An agent's suggestion as an approval card (amber, design §5.5): what it recommends, why, and the decision. */
function SuggestionCard({ report, isAdmin, onMember }: { report: Report; isAdmin: boolean; onMember: (id: string) => void }) {
  return (
    <article className="space-y-3 rounded-2xl border border-agent-border bg-agent-surface p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ActorAvatar actor={report.reporter} size={28} />
        <span className="font-medium text-agent">{report.reporter.displayName}</span>
        <Pill tone="agent">Agent 建议</Pill>
        {report.suggestedAction && <Pill tone="agent">{ACTIONS[report.suggestedAction]}</Pill>}
        {report.risk && <Pill tone={report.risk === "high" ? "danger" : "muted"}>风险{RISK[report.risk]}</Pill>}
        <span className="ml-auto text-meta text-muted-foreground">{formatChatTime(report.createdAt)}</span>
      </div>
      <p className="text-body">
        {SUBJECT[report.subjectType]}
        {report.note && `：${report.note}`}
      </p>
      <ReportBody report={report} onMember={onMember} />
      {report.status === "open" ? <ReportActions report={report} isAdmin={isAdmin} suggested /> : <Decided report={report} />}
    </article>
  );
}

function Log() {
  const log = useQuery(orpc.moderation.log.queryOptions({ input: { limit: 100 } }));
  return (
    <section className="rounded-2xl border px-5">
      {log.error && <p className="py-3 text-sm text-destructive">{log.error.message}</p>}
      {log.isSuccess && log.data.items.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">还没有审核记录。</p>}
      <div className="divide-y">
        {log.data?.items.map((e) => (
          <LogEntryRow key={e.id} entry={e} />
        ))}
      </div>
    </section>
  );
}

/** Members with risk signals; the moderator agent reads the same list and turns it into suggestions. */
function Risky({ onMember }: { onMember: (id: string) => void }) {
  const list = useQuery(orpc.moderation.riskyMembers.queryOptions({ input: { limit: 50 } }));
  return (
    <section className="space-y-3">
      <p className="text-sm text-muted-foreground">根据举报、被拒绝或命中敏感词的内容、新成员短时间内大量发帖算出的排序，只是线索，不是结论。</p>
      {list.isSuccess && list.data.items.length === 0 && (
        <div className="rounded-2xl border p-8 text-center text-sm text-muted-foreground">暂时没有风险信号。</div>
      )}
      <div className="divide-y rounded-2xl border">
        {list.data?.items.map((m) => (
          <div key={m.actor.id} className="flex items-center justify-between gap-3 p-4 text-sm">
            <div className="min-w-0 space-y-1">
              <Person actor={m.actor} onClick={() => onMember(m.actor.id)} />
              <p className="text-meta text-muted-foreground">
                {[
                  m.signals.openReports && `待处理举报 ${m.signals.openReports}`,
                  m.signals.upheldReports && `成立的举报 ${m.signals.upheldReports}`,
                  m.signals.rejectedContent && `被拒内容 ${m.signals.rejectedContent}`,
                  m.signals.filteredContent && `命中敏感词 ${m.signals.filteredContent}`,
                  m.isNew && m.signals.postsLastDay && `新成员 24 小时发帖 ${m.signals.postsLastDay}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => onMember(m.actor.id)}>
              查看
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

/** First-post review and the word filter (admins). */
function Settings() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.moderation.settings.queryOptions());
  const update = useMutation(
    orpc.moderation.updateSettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.moderation.key() }) }),
  );
  const [words, setWords] = useState<string | null>(null);
  const s = settings.data;
  if (!s) return null;
  const text = words ?? s.blockedWords.join("\n");
  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-body font-semibold">新成员首帖先审</h2>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={s.firstPostReview}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ firstPostReview: e.target.checked })}
          />
          <span>
            新成员发的第一篇帖子先进入审核队列
            <span className="block text-xs text-muted-foreground">通过前只有作者本人和管理员、版主能看到。管理员和版主发帖不受影响。</span>
          </span>
        </label>
      </section>
      <section className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-body font-semibold">敏感词过滤</h2>
        <p className="text-sm text-muted-foreground">
          每行一个词，不区分大小写。包含这些词的帖子和评论会先进入审核队列；聊天和私信消息会直接被拦下，发送人会看到提示。管理员和版主不受影响。
        </p>
        <textarea
          className="w-full rounded-[10px] border border-input bg-transparent px-3 py-2 text-sm"
          rows={8}
          value={text}
          onChange={(e) => setWords(e.target.value)}
        />
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            disabled={words === null || update.isPending}
            onClick={() => update.mutate({ blockedWords: text.split("\n") }, { onSuccess: () => setWords(null) })}
          >
            保存
          </Button>
          <span className="text-meta text-muted-foreground">{s.blockedWords.length} 个词</span>
        </div>
        {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
      </section>
    </div>
  );
}
