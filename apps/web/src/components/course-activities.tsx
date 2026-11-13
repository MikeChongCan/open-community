import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bot, CalendarClock, Check, CircleHelp, ClipboardList, Eye, EyeOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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

// --- Quiz ----------------------------------------------------------------------------------------

type Answers = Record<string, { optionIds?: string[]; text?: string }>;

/**
 * A quiz block (Teachable-style): questions, the pass mark and attempts left; after an attempt the score and, with
 * instant feedback, the right answers and explanations. A gating quiz says that later lessons wait for it.
 */
export function QuizBlockView({ lessonId, block, state, canTake, teaches }: { lessonId: string; block: QuizBlock; state?: QuizState; canTake: boolean; teaches: boolean }) {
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
  const byQuestion = new Map(result?.results.map((r) => [r.questionId, r]));
  const locked = !!result || outOfAttempts || !canTake;
  const toggle = (qid: string, oid: string, multiple: boolean) =>
    setAnswers((a) => {
      const current = a[qid]?.optionIds ?? [];
      const next = multiple ? (current.includes(oid) ? current.filter((x) => x !== oid) : [...current, oid]) : [oid];
      return { ...a, [qid]: { optionIds: next } };
    });

  return (
    <section className="space-y-4 rounded-2xl border p-5" aria-label={block.title || "测验"}>
      <header className="flex flex-wrap items-center gap-2">
        <CircleHelp className="size-5 text-muted-foreground" />
        <h3 className="font-heading text-lg">{block.title || "测验"}</h3>
        <span className="text-xs text-muted-foreground">
          {block.questions.length} 题 · {block.passPercent} 分及格
          {block.maxAttempts ? ` · 可作答 ${block.maxAttempts} 次` : ""}
        </span>
        {state?.passed && (
          <span className="ml-auto inline-flex items-center gap-1 text-sm font-medium text-success">
            <Check className="size-4" /> 已通过（最高 {state.bestScore} 分）
          </span>
        )}
      </header>
      {block.gate && !state?.passed && !teaches && <p className="rounded-xl bg-muted px-3 py-2 text-sm">通过这个测验后，后面的课时才会解锁。</p>}
      {teaches && <p className="text-xs text-muted-foreground">讲师预览：你的作答不计入学员统计。</p>}

      <ol className="space-y-4">
        {block.questions.map((q, i) => {
          const r = byQuestion.get(q.id);
          return (
            <li key={q.id} className="space-y-2">
              <p className="text-body font-medium">
                {i + 1}. {q.prompt}
                {q.kind === "multiple" && <span className="ml-1 text-xs font-normal text-muted-foreground">（多选）</span>}
                {r && (r.correct ? <Check className="ml-1 inline size-4 text-success" aria-label="正确" /> : <X className="ml-1 inline size-4 text-destructive" aria-label="错误" />)}
              </p>
              {q.kind === "short" ? (
                <input
                  className={inputClass}
                  placeholder="你的答案"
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
                        <span className="flex-1">{o.text}</span>
                        {right && <span className="text-xs text-success">正确答案</span>}
                      </label>
                    );
                  })}
                </div>
              )}
              {r?.acceptedAnswers && r.acceptedAnswers.length > 0 && !r.correct && <p className="text-sm text-muted-foreground">参考答案：{r.acceptedAnswers.join(" / ")}</p>}
              {r?.explanation && <p className="text-sm text-muted-foreground">解析：{r.explanation}</p>}
            </li>
          );
        })}
      </ol>

      {result && (
        <div className={cn("rounded-xl px-4 py-3 text-sm", result.attemptPassed ? "bg-success/10" : "bg-muted")} role="status">
          <p className="font-medium">
            得分 {result.score}，{result.attemptPassed ? "通过了 🎉" : `还差 ${Math.max(0, block.passPercent - result.score)} 分及格`}
          </p>
          {!result.attemptPassed && (
            <p className="text-muted-foreground">{result.attemptsLeft === 0 ? "作答次数已用完，讲师已收到通知，可以为你重置。" : result.attemptsLeft === null ? "可以再试一次。" : `还可以再试 ${result.attemptsLeft} 次。`}</p>
          )}
          {result.certificate && (
            <Link to="/certificates/$code" params={{ code: result.certificate.code }} className="text-accent-foreground hover:underline">
              你获得了课程证书，去看看
            </Link>
          )}
        </div>
      )}
      {attempt.error && <p className="text-sm text-destructive">{attempt.error.message}</p>}

      <div className="flex flex-wrap items-center gap-3">
        {result ? (
          result.attemptsLeft !== 0 && (
            <Button variant="outline" onClick={() => (setResult(null), setAnswers({}))}>
              再试一次
            </Button>
          )
        ) : (
          <Button
            disabled={!canTake || outOfAttempts || attempt.isPending}
            onClick={() => attempt.mutate({ lessonId, blockId: block.id, answers: Object.entries(answers).map(([questionId, a]) => ({ questionId, ...a })) })}
          >
            提交答案
          </Button>
        )}
        {state && state.attempts > 0 && !result && (
          <span className="text-sm text-muted-foreground">
            已作答 {state.attempts} 次{state.bestScore !== null && `，最高 ${state.bestScore} 分`}
            {state.attemptsLeft !== null && `，还剩 ${state.attemptsLeft} 次`}
          </span>
        )}
        {outOfAttempts && !result && !state?.passed && <span className="text-sm text-muted-foreground">作答次数已用完，请联系讲师重置。</span>}
      </div>
    </section>
  );
}

// --- Assignment ----------------------------------------------------------------------------------

const STATUS: Record<Submission["status"], { label: string; className: string }> = {
  draft: { label: "草稿", className: "bg-muted text-muted-foreground" },
  submitted: { label: "已提交", className: "bg-accent text-accent-foreground" },
  reviewed: { label: "已批阅", className: "bg-success/10 text-success" },
};

export const StatusPill = ({ status, late }: { status: Submission["status"]; late?: boolean }) => (
  <span className="inline-flex items-center gap-1">
    <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STATUS[status].className)}>{STATUS[status].label}</span>
    {late && <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">逾期</span>}
  </span>
);

/**
 * An assignment block (Maven projects): instructions and due date; the student writes in place with drafts saved
 * automatically, then submits; feedback and comments follow. Classmates' work shows when the assignment is shared
 * with the course. Instructors see a link to the review queue instead of a form.
 */
export function AssignmentBlockView({ lessonId, courseId, block }: { lessonId: string; courseId: string; block: AssignmentBlock }) {
  const view = useQuery(orpc.courseOps.assignment.queryOptions({ input: { lessonId, blockId: block.id } }));
  const due = block.dueAt ? new Date(block.dueAt) : null;
  const v = view.data;
  return (
    <section className="space-y-4 rounded-2xl border p-5" aria-label={block.title}>
      <header className="space-y-1">
        <h3 className="flex items-center gap-2 font-heading text-lg">
          <ClipboardList className="size-5 text-muted-foreground" /> {block.title}
        </h3>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {due && (
            <span className={cn("inline-flex items-center gap-1", due < new Date() && "text-destructive")}>
              <CalendarClock className="size-3.5" /> {formatTime(due)} 截止{due < new Date() && "（已过）"}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            {block.visibility === "course" ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
            {block.visibility === "course" ? "提交后同学可以看到并互评" : "只有讲师和助教能看到你的提交"}
          </span>
        </p>
      </header>
      <DocView doc={block.instructions} />
      {v?.teaches ? (
        <p className="text-sm">
          已收到 {v.submissions.length} 份提交 ·{" "}
          <Link to="/courses/$courseId/submissions" params={{ courseId }} className="text-accent-foreground hover:underline">
            去批阅
          </Link>
        </p>
      ) : v ? (
        <>
          {v.canSubmit || v.mine ? <MyWork lessonId={lessonId} blockId={block.id} mine={v.mine} canSubmit={v.canSubmit} /> : null}
          {v.submissions.length > 0 && (
            <details className="space-y-3">
              <summary className="cursor-pointer text-sm font-medium">同学的作业（{v.submissions.length}）</summary>
              <div className="mt-3 space-y-3">
                {v.submissions.map((sub) => (
                  <SubmissionCard key={sub.id} submission={sub} teaches={false} />
                ))}
              </div>
            </details>
          )}
        </>
      ) : view.error ? (
        <p className="text-sm text-destructive">{view.error.message}</p>
      ) : null}
    </section>
  );
}

/** The student's own work: an autosaving editor (text, images and files) while it is a draft, then the submission with its feedback. */
function MyWork({ lessonId, blockId, mine, canSubmit }: { lessonId: string; blockId: string; mine: Submission | null; canSubmit: boolean }) {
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
    const t = setTimeout(() => {
      dirty.current = false;
      save.mutate({ lessonId, blockId, body }, { onSuccess: (r) => setSavedAt(r.updatedAt) });
    }, 1200);
    return () => clearTimeout(t);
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
            修改后重新提交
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
          label="我的作业"
          placeholder="在这里写你的作业；图片和文件可以直接拖进来，草稿会自动保存"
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
          {mine && mine.status !== "draft" ? "重新提交" : "提交作业"}
        </Button>
        {mine && mine.status !== "draft" && (
          <Button variant="ghost" onClick={() => (setEditing(false), setBody(mine.body))}>
            取消
          </Button>
        )}
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {save.isPending ? "保存中…" : draftMode && savedAt ? `草稿已保存 ${savedAt.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}` : ""}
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
    <article className="space-y-3 rounded-2xl border p-4">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ActorAvatar actor={sub.author} size={28} />
        <span className="font-medium">{own ? "我的提交" : sub.author.displayName}</span>
        <StatusPill status={sub.status} late={sub.late} />
        {sub.submittedAt && <span className="text-xs text-muted-foreground">{formatTime(sub.submittedAt)} 提交</span>}
        {teaches && sub.status !== "draft" && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={status.isPending}
            onClick={() => status.mutate({ submissionId: sub.id, status: sub.status === "reviewed" ? "submitted" : "reviewed" })}
          >
            {sub.status === "reviewed" ? "改回待批阅" : "标记为已批阅"}
          </Button>
        )}
      </div>
      <DocView doc={sub.body} />
      {published.length > 0 && (
        <ul className="space-y-2 border-l-2 pl-3">
          {published.map((c) => (
            <li key={c.id} className="space-y-1 text-sm">
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{c.author.displayName}</span>
                {c.kind === "feedback" && <span className="rounded-sm bg-accent px-1.5 text-accent-foreground">反馈</span>}
                {c.draftedBy && <span>由 {c.draftedBy.displayName}（Agent）起草</span>}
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
          label={teaches ? "写反馈" : "回复"}
          placeholder={teaches ? "写反馈（发送后标记为已批阅）" : own ? "回复讲师" : "给同学的建议"}
          onChange={setReply}
          contentClassName="min-h-10"
          actions={
            <Button size="sm" disabled={isEmptyDoc(reply) || comment.isPending} onClick={() => comment.mutate({ submissionId: sub.id, body: reply })}>
              {teaches ? "发送反馈" : "发送"}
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
        <span className="rounded-sm border border-agent-border px-1 text-xs font-medium text-agent">Agent 起草</span>
        <span className="text-xs text-muted-foreground">学员看不到，确认后以你的名义发送</span>
      </p>
      <RichTextEditor value={draft.body} onChange={(doc) => (setBody(doc), setEdited(true))} label="反馈草稿" className="bg-background" contentClassName="min-h-20" />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isEmptyDoc(body) || approve.isPending} onClick={() => approve.mutate({ commentId: draft.id, body: edited ? body : undefined })}>
          {edited ? "发送修改后的反馈" : "确认发送"}
        </Button>
        <Button size="sm" variant="ghost" disabled={discard.isPending} onClick={() => discard.mutate({ commentId: draft.id })}>
          放弃
        </Button>
      </div>
      {(approve.error ?? discard.error) && <p className="text-sm text-destructive">{(approve.error ?? discard.error)!.message}</p>}
    </div>
  );
}
