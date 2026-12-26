import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { useState, type ReactNode } from "react";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { intlTag } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { ACTIONS, BanDialog, LogEntryRow, MemberPanel, REVIEW_REASONS, RISK } from "@/components/moderation";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { formatChatTime, REPORT_REASONS } from "@/lib/chat";
import { QueryState, EmptyState, SkeletonList } from "@/components/ui/states";
import { ShieldCheck } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";

type Tab = "pending" | "approved" | "rejected" | "log" | "risky" | "settings";
type InboxItem = Awaited<ReturnType<Client["moderation"]["inbox"]>>["items"][number];
type Review = Extract<InboxItem, { kind: "review" }>["review"];
type Report = Extract<InboxItem, { kind: "report" }>["report"];

export const Route = createFileRoute("/_app/admin/moderation")({
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => ({ tab: typeof search.tab === "string" ? (search.tab as Tab) : undefined }),
  component: Moderation,
});

const TABS: Record<Tab, MessageDescriptor> = {
  pending: msg({ message: "Pending", context: "moderation tab" }),
  approved: msg({ message: "Approved", context: "moderation tab" }),
  rejected: msg({ message: "Rejected", context: "moderation tab" }),
  log: msg`Moderation log`,
  risky: msg`Risky members`,
  settings: msg`Settings`,
};
const SUBJECT = {
  message: msg({ message: "Message", context: "report subject" }),
  post: msg({ message: "Post", context: "report subject" }),
  comment: msg({ message: "Comment", context: "report subject" }),
  member: msg({ message: "Member", context: "report subject" }),
} as const;
const REPORTED = { message: msg`Reported message`, post: msg`Reported post`, comment: msg`Reported comment`, member: msg`Reported member` } as const;
const ROOM = { dm: msg`Direct message`, group: msg`Group message`, space: msg`Chat space` } as const;
const list = (items: string[]) => new Intl.ListFormat(intlTag()).format(items);
/** Shared label tables may hold plain strings or message descriptors. */
const text = (i18n: { _: (d: MessageDescriptor) => string }, label: string | MessageDescriptor) => (typeof label === "string" ? label : i18n._(label));

/**
 * The moderation inbox (design: "Moderation"): held posts and comments, member reports and agent suggestions
 * (approval cards) in one queue with pending / approved / rejected tabs; the log with undo; risky members;
 * first-post review and the word filter.
 */
function Moderation() {
  const { i18n } = useLingui();
  const { tab = "pending" } = Route.useSearch();
  const navigate = Route.useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  const [member, setMember] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Moderation</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            Posts and comments awaiting review, member reports and Agent suggestions all land here. Every decision is recorded and can be undone. Base your decisions on the{" "}
            <Link to="/rules" className="text-accent-foreground hover:underline">
              community rules
            </Link>
            .
          </Trans>
        </p>
      </div>
      <div className="flex flex-wrap gap-1">
        {(Object.keys(TABS) as Tab[])
          .filter((key) => key !== "settings" || isAdmin)
          .map((key) => (
            <Button
              key={key}
              size="sm"
              variant={tab === key ? "selected" : "ghost"}
              onClick={() => navigate({ search: { tab: key === "pending" ? undefined : key } })}
            >
              {i18n._(TABS[key])}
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
  const { t } = useLingui();
  const list = useQuery(orpc.moderation.inbox.queryOptions({ input: { tab, limit: 50 } }));
  return (
    <div className="space-y-3">
      {!list.data && <QueryState query={list} />}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState icon={ShieldCheck} title={tab === "pending" ? t`The queue is empty` : tab === "approved" ? t`No approved content` : t`No rejected content`} description={tab === "pending" ? t`Nothing needs your attention.` : undefined} noAction="Nothing to decide" />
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

const Pill = ({ children, tone = "neutral" }: { children: ReactNode; tone?: BadgeTone }) => (
  <Badge tone={tone} className="shrink whitespace-normal">
    {children}
  </Badge>
);

function Person({ actor, onClick }: { actor: Review["author"]; onClick?: () => void }) {
  return (
    <button type="button" className="flex min-w-0 items-center gap-2 text-left text-sm hover:underline disabled:no-underline" disabled={!onClick} onClick={onClick}>
      <ActorAvatar actor={actor} size={28} />
      <span className="truncate font-medium">{actor.displayName}</span>
      <span className="truncate text-muted-foreground">@{actor.handle}</span>
    </button>
  );
}

function Excerpt({ title, text }: { title?: string | null; text?: string }) {
  if (!title && !text) return null;
  return (
    <blockquote className="rounded-lg bg-muted px-3 py-2 text-body whitespace-pre-wrap">
      {title && <span className="block font-medium">{title}</span>}
      {text}
    </blockquote>
  );
}

function NoteInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input aria-label={placeholder}
      className="h-9 w-full rounded-lg border border-input bg-transparent px-3 text-sm"
      maxLength={1000}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** A held post or comment: approve publishes it; reject keeps it hidden and tells the author why. */
function ReviewCard({ review }: { review: Review }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const decide = useMutation(orpc.moderation.decide.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const reviewer = review.reviewedBy?.displayName ?? t`A moderator`;
  const reviewNote = review.note;
  const title = review.content?.title;
  const kind =
    review.subjectType === "post"
      ? review.status === "pending"
        ? t`Pending post`
        : t({ message: "Post", context: "noun" })
      : review.status === "pending"
        ? t`Pending comment`
        : t({ message: "Comment", context: "noun" });
  return (
    <article className="space-y-3 rounded-xl border p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {review.reasons.map((r) => {
          const reason = text(i18n, REVIEW_REASONS[r]);
          const words = list(review.matchedWords);
          return <Pill key={r}>{r === "keyword" && review.matchedWords.length > 0 ? t`${reason}: ${words}` : reason}</Pill>;
        })}
        <span className="text-muted-foreground">{kind}</span>
        <span className="ml-auto text-meta whitespace-nowrap text-muted-foreground">{formatChatTime(review.createdAt)}</span>
      </div>
      <Person actor={review.author} />
      {review.content && (
        <>
          <Excerpt title={review.subjectType === "post" ? review.content.title : null} text={review.content.excerpt} />
          {review.subjectType === "comment" && title && (
            <p className="text-meta text-muted-foreground">
              <Trans>Comment on "{title}"</Trans>
            </p>
          )}
          <Link to="/posts/$postId" params={{ postId: review.content.postId }} className="inline-block text-sm text-accent-foreground hover:underline">
            <Trans>View post</Trans>
          </Link>
        </>
      )}
      {review.status === "pending" ? (
        <div className="space-y-2">
          <NoteInput value={note} onChange={setNote} placeholder={t`Reason for rejection (optional, the author can see it)`} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ reviewId: review.id, decision: "approve" })}>
              <Trans>Approve</Trans>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-destructive"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ reviewId: review.id, decision: "reject", note: note || null })}
            >
              <Trans>Reject</Trans>
            </Button>
          </div>
          {decide.error && <p className="text-sm text-destructive">{decide.error.message}</p>}
        </div>
      ) : (
        <p className="text-meta text-muted-foreground">
          {review.status === "approved" ? <Trans>Approved by {reviewer}</Trans> : <Trans>Rejected by {reviewer}</Trans>}
          {reviewNote && (
            <>
              {" · "}
              <Trans>Note: {reviewNote}</Trans>
            </>
          )}
          {" · "}
          <Trans>You can undo this in the moderation log</Trans>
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
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [banning, setBanning] = useState(false);
  const review = useMutation(orpc.reports.review.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const act = (action: "remove" | "warn" | "flag" | null) => review.mutate({ reportId: report.id, decision: "resolve", action, note: note || null });
  const target = report.subjectActor;
  const isContent = report.subjectType !== "member";
  const recommended = report.suggestedAction;
  const action = recommended ? ACTIONS[recommended] : "";
  return (
    <div className="space-y-2">
      <NoteInput value={note} onChange={setNote} placeholder={t`Note (sent to them if you warn)`} />
      <div className="flex flex-wrap gap-2">
        {suggested && recommended && (recommended !== "ban" || isAdmin) && (
          <Button size="sm" disabled={review.isPending} onClick={() => (recommended === "ban" ? setBanning(true) : act(recommended))}>
            {t`Approve: ${action}`}
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={review.isPending}
          onClick={() => review.mutate({ reportId: report.id, decision: "dismiss", note: note || null })}
        >
          {suggested ? t`Reject suggestion` : t`Ignore`}
        </Button>
        {isContent && recommended !== "remove" && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act("remove")}>
            <Trans context="verb">Hide</Trans>
          </Button>
        )}
        {target && recommended !== "warn" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={review.isPending || !note.trim()}
            title={note.trim() ? undefined : t`Write a note first`}
            onClick={() => act("warn")}
          >
            <Trans context="verb">Warn</Trans>
          </Button>
        )}
        {target && recommended !== "flag" && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act("flag")}>
            <Trans context="verb">Flag</Trans>
          </Button>
        )}
        {target && isAdmin && recommended !== "ban" && (
          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setBanning(true)}>
            <Trans context="verb">Ban</Trans>
          </Button>
        )}
        {!suggested && (
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act(null)}>
            <Trans>Mark as handled</Trans>
          </Button>
        )}
      </div>
      {review.error && <p className="text-sm text-destructive">{review.error.message}</p>}
      {banning && target && <BanDialog actor={target} reportId={report.id} open onOpenChange={setBanning} />}
    </div>
  );
}

function Decided({ report }: { report: Report }) {
  const { t } = useLingui();
  const reviewer = report.reviewedBy?.displayName ?? t`A moderator`;
  const action = report.actionTaken ? ACTIONS[report.actionTaken] : null;
  const note = report.reviewNote;
  return (
    <p className="text-meta text-muted-foreground">
      {report.status === "dismissed" ? (
        <Trans>Dismissed by {reviewer}, content kept</Trans>
      ) : action ? (
        <Trans>
          Handled by {reviewer} ({action})
        </Trans>
      ) : (
        <Trans>Handled by {reviewer}</Trans>
      )}
      {note && (
        <>
          {" · "}
          <Trans>Note: {note}</Trans>
        </>
      )}
      {" · "}
      <Trans>You can undo this in the moderation log</Trans>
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
          <Trans>View post</Trans>
        </Link>
      )}
    </>
  );
}

/** A member's report. */
function ReportCard({ report, isAdmin, onMember }: { report: Report; isAdmin: boolean; onMember: (id: string) => void }) {
  const { t, i18n } = useLingui();
  const { snap } = reportExcerpt(report);
  const name = report.reporter.displayName;
  const note = report.note;
  return (
    <article className="space-y-3 rounded-xl border p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Pill tone="danger">{text(i18n, REPORT_REASONS[report.reason])}</Pill>
        <span className="text-muted-foreground">
          {i18n._(REPORTED[report.subjectType])}
          {snap.roomKind && ` · ${i18n._(ROOM[snap.roomKind])}`}
        </span>
        <span className="ml-auto text-meta whitespace-nowrap text-muted-foreground">{formatChatTime(report.createdAt)}</span>
      </div>
      <ReportBody report={report} onMember={onMember} />
      <p className="text-sm text-muted-foreground">
        {note ? t`Reported by ${name}: ${note}` : t`Reported by ${name}`}
      </p>
      {report.status === "open" ? <ReportActions report={report} isAdmin={isAdmin} /> : <Decided report={report} />}
    </article>
  );
}

/** An agent's suggestion as an approval card (amber, design §5.5): what it recommends, why, and the decision. */
function SuggestionCard({ report, isAdmin, onMember }: { report: Report; isAdmin: boolean; onMember: (id: string) => void }) {
  const { t, i18n } = useLingui();
  const subject = i18n._(SUBJECT[report.subjectType]);
  const note = report.note;
  const risk = report.risk ? RISK[report.risk] : "";
  return (
    <article className="space-y-3 rounded-xl border border-agent-border bg-agent-surface p-5">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ActorAvatar actor={report.reporter} size={28} />
        <span className="font-medium text-agent">{report.reporter.displayName}</span>
        <Pill tone="approval">
          <Trans>Agent suggestion</Trans>
        </Pill>
        {report.suggestedAction && <Pill tone="approval">{ACTIONS[report.suggestedAction]}</Pill>}
        {report.risk && <Pill tone={report.risk === "high" ? "danger" : "neutral"}>{t`Risk: ${risk}`}</Pill>}
        <span className="ml-auto text-meta whitespace-nowrap text-muted-foreground">{formatChatTime(report.createdAt)}</span>
      </div>
      <p className="text-body">
        {note ? t`${subject}: ${note}` : subject}
      </p>
      <ReportBody report={report} onMember={onMember} />
      {report.status === "open" ? <ReportActions report={report} isAdmin={isAdmin} suggested /> : <Decided report={report} />}
    </article>
  );
}

function Log() {
  const { t } = useLingui();
  const log = useQuery(orpc.moderation.log.queryOptions({ input: { limit: 100 } }));
  return (
    <section className="rounded-xl border px-5">
      {!log.data && <QueryState compact query={log} skeleton={<SkeletonList className="border-0" />} />}
      {log.isSuccess && log.data.items.length === 0 && <EmptyState compact title={t`No moderation log entries yet`} noAction="The log fills as moderators act" />}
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
  const { t } = useLingui();
  const list = useQuery(orpc.moderation.riskyMembers.queryOptions({ input: { limit: 50 } }));
  return (
    <section className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <Trans>Ranked by reports, rejected or word-filtered content, and new members posting a lot in a short time. These are leads, not conclusions.</Trans>
      </p>
      {!list.data && <QueryState query={list} />}
      {list.isSuccess && list.data.items.length === 0 && <EmptyState icon={ShieldCheck} title={t`No risk signals right now`} noAction="Nothing to decide" />}
      <div className="divide-y rounded-xl border empty:hidden">
        {list.data?.items.map((m) => {
          const { openReports, upheldReports, rejectedContent, filteredContent, postsLastDay } = m.signals;
          return (
          <div key={m.actor.id} className="flex items-center justify-between gap-3 p-4 text-sm">
            <div className="min-w-0 space-y-1">
              <Person actor={m.actor} onClick={() => onMember(m.actor.id)} />
              <p className="text-meta text-muted-foreground">
                {[
                  openReports && t`Open reports: ${openReports}`,
                  upheldReports && t`Upheld reports: ${upheldReports}`,
                  rejectedContent && t`Rejected content: ${rejectedContent}`,
                  filteredContent && t`Word filter hits: ${filteredContent}`,
                  m.isNew && postsLastDay && t`Posts in 24 hours by a new member: ${postsLastDay}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onMember(m.actor.id)}>
              <Trans>View</Trans>
            </Button>
          </div>
          );
        })}
      </div>
    </section>
  );
}

/** First-post review and the word filter (admins). */
function Settings() {
  const { t } = useLingui();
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
      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-body font-semibold">
          <Trans>Review new members' first posts</Trans>
        </h2>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1 shrink-0"
            checked={s.firstPostReview}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ firstPostReview: e.target.checked })}
          />
          <span>
            <Trans>A new member's first post goes to the review queue first</Trans>
            <span className="block text-meta text-muted-foreground">
              <Trans>Until approved, only the author, admins and moderators can see it. Posts by admins and moderators are not affected.</Trans>
            </span>
          </span>
        </label>
      </section>
      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-body font-semibold">
          <Trans>Word filter</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>
            One word per line, not case-sensitive. Posts and comments containing these words go to the review queue first; chat and direct messages are blocked outright and the sender sees a notice. Admins and moderators are not affected.
          </Trans>
        </p>
        <textarea aria-label={t`Blocked words`}
          className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm"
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
            <Trans>Save</Trans>
          </Button>
          <span className="text-meta text-muted-foreground">
            <Plural value={s.blockedWords.length} one="# word" other="# words" />
          </span>
        </div>
        {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
      </section>
    </div>
  );
}
