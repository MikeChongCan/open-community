import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, CalendarClock, Check, CircleHelp, ClipboardList, Eye, EyeOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatClock } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { DocView } from "@/components/course-blocks";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import type { AssignmentBlock, QuizAttemptResult, QuizBlock, QuizState, Submission } from "@/lib/courses";
import { formatTime } from "@/lib/posts";
import { EMPTY_DOC, isEmptyDoc, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";
import { QueryState, Skeleton } from "@/components/ui/states";
import { Badge, type BadgeTone } from "@/components/ui/badge";

// --- Quiz ----------------------------------------------------------------------------------------

type Answers = Record<string, { optionIds?: string[]; text?: string }>;

/**
 * A quiz block (Teachable-style): questions, the pass mark and attempts left; after an attempt the score and, with
 * instant feedback, the right answers and explanations. A gating quiz says that later lessons wait for it.
 */
export function QuizBlockView({ lessonId, block, state, canTake, teaches }: { lessonId: string; block: QuizBlock; state?: QuizState; canTake: boolean; teaches: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Answers>({});
  const [result, setResult] = useState<QuizAttemptResult | null>(null);
  const attempt = useMutation(
    orpc.courseOps.attemptQuiz.mutationOptions({
      onSuccess: (r) => {
        setResult(r);
        queryClient.invalidateQueries();
      },
    }),
  );
  const outOfAttempts = state?.attemptsLeft === 0;
  const title = block.title || t`Quiz`;
  const questionCount = block.questions.length;
  const passPercent = block.passPercent;
  const maxAttempts = block.maxAttempts;
  const bestScore = state?.bestScore;
  const attempts = state?.attempts ?? 0;
  const attemptsLeft = state?.attemptsLeft ?? 0;
  const byQuestion = new Map(result?.results.map((r) => [r.questionId, r]));
  const locked = !!result || outOfAttempts || !canTake;
  const toggle = (qid: string, oid: string, multiple: boolean) =>
    setAnswers((a) => {
      const current = a[qid]?.optionIds ?? [];
      const next = multiple ? (current.includes(oid) ? current.filter((x) => x !== oid) : [...current, oid]) : [oid];
      return { ...a, [qid]: { optionIds: next } };
    });

  return (
    <section className="space-y-4 rounded-xl border p-5" aria-label={title}>
      <header className="flex flex-wrap items-center gap-2">
        <CircleHelp className="size-5 shrink-0 text-muted-foreground" />
        <h3 className="min-w-0 font-sans font-semibold text-h2">{title}</h3>
        <span className="text-meta text-muted-foreground">
          <Plural value={questionCount} one="# question" other="# questions" /> · <Trans>{passPercent}% to pass</Trans>
          {maxAttempts ? (
            <>
              {" · "}
              <Plural value={maxAttempts} one="# attempt allowed" other="# attempts allowed" />
            </>
          ) : null}
        </span>
        {state?.passed && (
          <span className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-success">
            <Check className="size-4 shrink-0" /> <Trans>Passed (best score {bestScore})</Trans>
          </span>
        )}
      </header>
      {block.gate && !state?.passed && !teaches && (
        <p className="rounded-xl bg-muted px-3 py-2 text-sm">
          <Trans>Pass this quiz to unlock the lessons after it.</Trans>
        </p>
      )}
      {teaches && (
        <p className="text-meta text-muted-foreground">
          <Trans>Instructor preview: your answers don't count toward student stats.</Trans>
        </p>
      )}

      <ol className="space-y-4">
        {block.questions.map((q, i) => {
          const r = byQuestion.get(q.id);
          return (
            <li key={q.id} className="space-y-2">
              <p id={`question-${q.id}`} className="text-body font-medium">
                {i + 1}. {q.prompt}
                {q.kind === "multiple" && <span className="ml-1 text-meta font-normal text-muted-foreground">{t`(select all that apply)`}</span>}
                {r && (r.correct ? <Check className="ml-1 inline size-4 text-success" aria-label={t`Correct`} /> : <X className="ml-1 inline size-4 text-destructive" aria-label={t`Incorrect`} />)}
              </p>
              {q.kind === "short" ? (
                <input
                  aria-labelledby={`question-${q.id}`}
                  className={inputClass}
                  placeholder={t`Your answer`}
                  disabled={locked}
                  value={answers[q.id]?.text ?? ""}
                  onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: { text: e.target.value } }))}
                />
              ) : (
                <div className="space-y-1">
                  {(q.options ?? []).map((o) => {
                    const right = r?.correctOptionIds?.includes(o.id);
                    return (
                      <label key={o.id} className={cn("flex min-h-10 items-center gap-2 rounded-lg border px-3 text-sm", right && "border-success")}>
                        <input
                          type={q.kind === "multiple" ? "checkbox" : "radio"}
                          name={`${block.id}-${q.id}`}
                          disabled={locked}
                          checked={answers[q.id]?.optionIds?.includes(o.id) ?? false}
                          onChange={() => toggle(q.id, o.id, q.kind === "multiple")}
                        />
                        <span className="min-w-0 flex-1">{o.text}</span>
                        {right && (
                          <span className="shrink-0 text-meta text-success">
                            <Trans>Correct answer</Trans>
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
              {r?.acceptedAnswers && r.acceptedAnswers.length > 0 && !r.correct && <p className="text-sm text-muted-foreground">{t`Accepted answers: ${r.acceptedAnswers.join(" / ")}`}</p>}
              {r?.explanation && <p className="text-sm text-muted-foreground">{t`Explanation: ${r.explanation}`}</p>}
            </li>
          );
        })}
      </ol>

      {result && (
        <div className={cn("rounded-xl px-4 py-3 text-sm", result.attemptPassed ? "bg-success/10" : "bg-muted")} role="status">
          <p className="font-medium">
            <ResultLine score={result.score} passed={result.attemptPassed} short={Math.max(0, block.passPercent - result.score)} />
          </p>
          {!result.attemptPassed && (
            <p className="text-muted-foreground">
              {result.attemptsLeft === 0 ? (
                <Trans>You're out of attempts. Your instructor has been notified and can reset them for you.</Trans>
              ) : result.attemptsLeft === null ? (
                <Trans>You can try again.</Trans>
              ) : (
                <Plural value={result.attemptsLeft} one="You can try # more time." other="You can try # more times." />
              )}
            </p>
          )}
          {result.certificate && (
            <Link to="/certificates/$code" params={{ code: result.certificate.code }} className="text-accent-foreground hover:underline">
              <Trans>You earned a course certificate. Take a look</Trans>
            </Link>
          )}
        </div>
      )}
      {attempt.error && <p className="text-sm text-destructive">{attempt.error.message}</p>}

      <div className="flex flex-wrap items-center gap-3">
        {result ? (
          result.attemptsLeft !== 0 && (
            <Button variant="outline" onClick={() => (setResult(null), setAnswers({}))}>
              <Trans>Try again</Trans>
            </Button>
          )
        ) : (
          <Button
            disabled={!canTake || outOfAttempts || attempt.isPending}
            onClick={() => attempt.mutate({ lessonId, blockId: block.id, answers: Object.entries(answers).map(([questionId, a]) => ({ questionId, ...a })) })}
          >
            <Trans>Submit answers</Trans>
          </Button>
        )}
        {state && state.attempts > 0 && !result && (
          <span className="text-sm text-muted-foreground">
            <Plural value={attempts} one="# attempt" other="# attempts" />
            {state.bestScore !== null && (
              <>
                {", "}
                <Trans>best score {bestScore}</Trans>
              </>
            )}
            {state.attemptsLeft !== null && (
              <>
                {", "}
                <Plural value={attemptsLeft} one="# left" other="# left" />
              </>
            )}
          </span>
        )}
        {outOfAttempts && !result && !state?.passed && (
          <span className="text-sm text-muted-foreground">
            <Trans>You're out of attempts. Ask your instructor to reset them.</Trans>
          </span>
        )}
      </div>
    </section>
  );
}

// --- Assignment ----------------------------------------------------------------------------------

const STATUS: Record<Submission["status"], { label: MessageDescriptor; tone: BadgeTone }> = {
  draft: { label: msg`Draft`, tone: "neutral" },
  submitted: { label: msg`Submitted`, tone: "neutral" },
  reviewed: { label: msg`Reviewed`, tone: "success" },
};

export function StatusPill({ status, late }: { status: Submission["status"]; late?: boolean }) {
  const { t } = useLingui();
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={STATUS[status].tone}>{t(STATUS[status].label)}</Badge>
      {late && (
        <Badge tone="danger">
          <Trans>Late</Trans>
        </Badge>
      )}
    </span>
  );
}

/** The score after an attempt: passed, or how far from the pass mark. */
function ResultLine({ score, passed, short }: { score: number; passed: boolean; short: number }) {
  return passed ? <Trans>Score {score}. You passed 🎉</Trans> : <Trans>Score {score}. {short} more to pass.</Trans>;
}

/**
 * An assignment block (Maven projects): instructions and due date; the student writes in place with drafts saved
 * automatically, then submits; feedback and comments follow. Classmates' work shows when the assignment is shared
 * with the course. Instructors see a link to the review queue instead of a form.
 */
export function AssignmentBlockView({ lessonId, courseId, block }: { lessonId: string; courseId: string; block: AssignmentBlock }) {
  const { t } = useLingui();
  const view = useQuery(orpc.courseOps.assignment.queryOptions({ input: { lessonId, blockId: block.id } }));
  const due = block.dueAt ? new Date(block.dueAt) : null;
  const v = view.data;
  const dueText = due ? formatTime(due) : "";
  const received = v?.submissions.length ?? 0;
  return (
    <section className="space-y-4 rounded-xl border p-5" aria-label={block.title}>
      <header className="space-y-1">
        <h3 className="flex items-center gap-2 font-sans font-semibold text-h2">
          <ClipboardList className="size-5 text-muted-foreground" /> {block.title}
        </h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted-foreground">
          {due && (
            <span className={cn("inline-flex items-center gap-1", due < new Date() && "text-destructive")}>
              <CalendarClock className="size-3.5 shrink-0" /> {due < new Date() ? t`Due ${dueText} (passed)` : t`Due ${dueText}`}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            {block.visibility === "course" ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            {block.visibility === "course" ? t`Classmates can see and review it after you submit` : t`Only instructors and TAs can see your submission`}
          </span>
        </p>
      </header>
      <DocView doc={block.instructions} />
      {v?.teaches ? (
        <p className="text-sm">
          <Plural value={received} one="# submission received" other="# submissions received" /> ·{" "}
          <Link to="/courses/$courseId/submissions" params={{ courseId }} className="text-accent-foreground hover:underline">
            <Trans>Review</Trans>
          </Link>
        </p>
      ) : v ? (
        <>
          {v.canSubmit || v.mine ? <MyWork lessonId={lessonId} blockId={block.id} mine={v.mine} canSubmit={v.canSubmit} /> : null}
          {v.submissions.length > 0 && (
            <details className="space-y-3">
              <summary className="cursor-pointer text-sm font-medium">
                <Trans>Classmates' work ({received})</Trans>
              </summary>
              <div className="mt-3 space-y-3">
                {v.submissions.map((sub) => (
                  <SubmissionCard key={sub.id} submission={sub} teaches={false} />
                ))}
              </div>
            </details>
          )}
        </>
      ) : (
        <QueryState compact query={view} skeleton={<Skeleton className="h-24 rounded-xl" />} />
      )}
    </section>
  );
}

/** The student's own work: an autosaving editor (text, images and files) while it is a draft, then the submission with its feedback. */
function MyWork({ lessonId, blockId, mine, canSubmit }: { lessonId: string; blockId: string; mine: Submission | null; canSubmit: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(!mine || mine.status === "draft");
  const [body, setBody] = useState<Doc>(() => mine?.body ?? EMPTY_DOC);
  const [uploading, setUploading] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(mine?.status === "draft" ? mine.updatedAt : null);
  const dirty = useRef(false);
  const save = useMutation(orpc.courseOps.saveSubmission.mutationOptions());
  const draftMode = !mine || mine.status === "draft";

  // Drafts save themselves a moment after typing stops (and nothing is lost when leaving the page).
  useEffect(() => {
    if (!dirty.current || !draftMode || !editing) return;
    const timer = setTimeout(() => {
      dirty.current = false;
      save.mutate({ lessonId, blockId, body }, { onSuccess: (r) => setSavedAt(r.updatedAt) });
    }, 1200);
    return () => clearTimeout(timer);
  }, [body, draftMode, editing, lessonId, blockId]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () =>
    save.mutate(
      { lessonId, blockId, body, submit: true },
      {
        onSuccess: () => {
          dirty.current = false;
          setEditing(false);
          queryClient.invalidateQueries();
        },
      },
    );

  if (!editing && mine) {
    return (
      <div className="space-y-2">
        <SubmissionCard submission={mine} teaches={false} own />
        {canSubmit && (
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
            <Trans>Edit and resubmit</Trans>
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {canSubmit ? (
        <RichTextEditor
          value={body}
          label={t`My assignment`}
          placeholder={t`Write your assignment here. Drag in images and files; drafts save automatically.`}
          onChange={(doc) => {
            dirty.current = true;
            setBody(doc);
          }}
          onUploadingChange={setUploading}
          uploads={{ image: { purpose: "assignment_submission", lessonId, blockId }, file: { purpose: "assignment_submission", lessonId, blockId } }}
          contentClassName="min-h-32"
        />
      ) : (
        <DocView doc={body} />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!canSubmit || isEmptyDoc(body) || uploading || save.isPending} onClick={submit}>
          {mine && mine.status !== "draft" ? t`Resubmit` : t`Submit assignment`}
        </Button>
        {mine && mine.status !== "draft" && (
          <Button variant="ghost" onClick={() => (setEditing(false), setBody(mine.body))}>
            <Trans>Cancel</Trans>
          </Button>
        )}
        <span className="text-meta text-muted-foreground" aria-live="polite">
          {save.isPending ? t`Saving…` : draftMode && savedAt ? t`Draft saved ${formatClock(new Date(savedAt))}` : ""}
        </span>
      </div>
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
    </div>
  );
}

/**
 * A submission with its thread: feedback (marked, with the agent that drafted it), comments, and a reply box. For
 * people who teach: agent feedback drafts as approval cards (edit, send or discard) and the review status.
 */
export function SubmissionCard({ submission: sub, teaches, own }: { submission: Submission; teaches: boolean; own?: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [reply, setReply] = useState<Doc>(EMPTY_DOC);
  const replyBox = useRef<RichTextEditorHandle>(null);
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const comment = useMutation(
    orpc.courseOps.comment.mutationOptions({ onSuccess: () => (setReply(EMPTY_DOC), replyBox.current?.clear(), queryClient.invalidateQueries()) }),
  );
  const status = useMutation(orpc.courseOps.setSubmissionStatus.mutationOptions(opts));
  const published = sub.comments.filter((c) => c.status === "published");
  const drafts = sub.comments.filter((c) => c.status === "draft");
  return (
    <article className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ActorAvatar actor={sub.author} size={28} />
        <span className="font-medium">{own ? t`My submission` : sub.author.displayName}</span>
        <StatusPill status={sub.status} late={sub.late} />
        {sub.submittedAt && <span className="text-meta text-muted-foreground">{t`Submitted ${formatTime(sub.submittedAt)}`}</span>}
        {teaches && sub.status !== "draft" && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={status.isPending}
            onClick={() => status.mutate({ submissionId: sub.id, status: sub.status === "reviewed" ? "submitted" : "reviewed" })}
          >
            {sub.status === "reviewed" ? t`Mark as not reviewed` : t`Mark as reviewed`}
          </Button>
        )}
      </div>
      <DocView doc={sub.body} />
      {published.length > 0 && (
        <ul className="space-y-2 border-l-2 pl-3">
          {published.map((c) => (
            <li key={c.id} className="space-y-1 text-sm">
              <p className="flex flex-wrap items-center gap-2 text-meta text-muted-foreground">
                <span className="font-medium text-foreground">{c.author.displayName}</span>
                {c.kind === "feedback" && <Badge>{t`Feedback`}</Badge>}
                {c.draftedBy && <span>{t`Drafted by ${c.draftedBy.displayName} (Agent)`}</span>}
                <span>{formatTime(c.createdAt)}</span>
              </p>
              <DocView doc={c.body} />
            </li>
          ))}
        </ul>
      )}
      {teaches && drafts.map((d) => <FeedbackDraftCard key={d.id} draft={d} />)}
      {sub.status !== "draft" && (
        <RichTextEditor
          ref={replyBox}
          compact
          label={teaches ? t`Write feedback` : t({ message: "Reply", context: "noun" })}
          placeholder={teaches ? t`Write feedback (marked as reviewed once sent)` : own ? t`Reply to the instructor` : t`Suggestions for your classmate`}
          onChange={setReply}
          contentClassName="min-h-10"
          actions={
            <Button size="sm" disabled={isEmptyDoc(reply) || comment.isPending} onClick={() => comment.mutate({ submissionId: sub.id, body: reply })}>
              {teaches ? t`Send feedback` : t`Send`}
            </Button>
          }
        />
      )}
      {(comment.error ?? status.error) && <p className="text-sm text-destructive">{(comment.error ?? status.error)!.message}</p>}
    </article>
  );
}

/** An agent TA's feedback draft on an approval card (amber: a person decides): edit it, send it, or discard it. */
function FeedbackDraftCard({ draft }: { draft: Submission["comments"][number] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [body, setBody] = useState<Doc>(draft.body);
  const [edited, setEdited] = useState(false);
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const approve = useMutation(orpc.courseOps.approveFeedback.mutationOptions(opts));
  const discard = useMutation(orpc.courseOps.discardFeedback.mutationOptions(opts));
  return (
    <div className="space-y-2 rounded-xl border border-agent-border bg-agent-surface p-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Bot className="size-4 text-agent" />
        <span className="font-medium text-agent">{draft.author.displayName}</span>
        <span className="rounded-sm border border-agent-border px-1 text-xs font-medium text-agent">
          <Trans>Agent draft</Trans>
        </span>
        <span className="text-meta text-muted-foreground">
          <Trans>Students can't see this. Once you confirm, it's sent in your name.</Trans>
        </span>
      </p>
      <RichTextEditor value={draft.body} onChange={(doc) => (setBody(doc), setEdited(true))} label={t`Feedback draft`} className="bg-background" contentClassName="min-h-20" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isEmptyDoc(body) || approve.isPending} onClick={() => approve.mutate({ commentId: draft.id, body: edited ? body : undefined })}>
          {edited ? t`Send edited feedback` : t`Confirm and send`}
        </Button>
        <Button size="sm" variant="ghost" disabled={discard.isPending} onClick={() => discard.mutate({ commentId: draft.id })}>
          <Trans>Discard</Trans>
        </Button>
      </div>
      {(approve.error ?? discard.error) && <p className="text-sm text-destructive">{(approve.error ?? discard.error)!.message}</p>}
    </div>
  );
}
