import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Bot, Check, Download } from "lucide-react";
import { Fragment, useState } from "react";
import { formatNumber, SUBMISSION_STATUS_LABELS } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { Button, buttonVariants } from "@/components/ui/button";
import { orpc, isMissing } from "@/lib/api";
import { downloadCsv, type CourseNudge, type ProgressReport } from "@/lib/courses";
import { formatTime } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { plural, t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { EmptyState, Skeleton, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/courses/$courseId_/progress")({ component: ProgressPage });

/**
 * The instructor's view of a course (Teachable reports, Maven projects): completion rate, the funnel (where students
 * get stuck), reminders for students who are behind (approval cards: the worker and agent TAs suggest, a person
 * sends), and every student × lesson with quiz scores and assignment status. CSV export.
 */
function ProgressPage() {
  const { courseId } = Route.useParams();
  const report = useQuery({ ...orpc.courseOps.progress.queryOptions({ input: { courseId } }), retry: false });
  const exportCsv = useMutation({
    mutationFn: () => orpc.courseOps.exportProgress.call({ courseId }),
    onSuccess: (r) => downloadCsv(r.filename, r.csv),
  });
  if (isMissing(report.error)) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">
          <Trans>Only instructors and TAs can see student progress</Trans>
        </h1>
        <Link to="/courses/$courseId" params={{ courseId }} className="text-sm text-accent-foreground hover:underline">
          <Trans>Back to course</Trans>
        </Link>
      </div>
    );
  }
  const r = report.data;
  return (
    <div className="space-y-8">
      <Link to="/courses/$courseId" params={{ courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {r?.courseName ?? t`Course`}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-sans font-semibold text-title">
          <Trans>Student progress</Trans>
        </h1>
        <div className="flex flex-wrap gap-2">
          <Link to="/courses/$courseId/submissions" params={{ courseId }} className={buttonVariants({ variant: "outline" })}>
            <Trans>Review assignments</Trans>
          </Link>
          <Button variant="outline" disabled={!r || exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download /> <Trans>Export CSV</Trans>
          </Button>
        </div>
      </header>
      {!r ? (
        <QueryState query={report} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : (
        <>
          <Stats report={r} />
          <Nudges courseId={courseId} />
          <Funnel report={r} />
          <StudentTable report={r} />
        </>
      )}
    </div>
  );
}

function Stats({ report: r }: { report: ProgressReport }) {
  const { t } = useLingui();
  const completed = r.completion.completed;
  const tiles = [
    { key: "students", label: t`Students`, value: formatNumber(r.completion.students) },
    { key: "rate", label: t`Completion rate`, value: formatNumber(r.completion.percent / 100, { style: "percent" }), hint: plural(completed, { one: "# finished", other: "# finished" }) },
    { key: "certs", label: t`Certificates issued`, value: formatNumber(r.completion.certificates) },
    { key: "lessons", label: t`Published lessons`, value: formatNumber(r.lessons.length) },
  ];
  return (
    <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {tiles.map((tile) => (
        <div key={tile.key} className="rounded-xl border p-4">
          <p className="text-meta text-muted-foreground">{tile.label}</p>
          <p className="font-sans font-semibold text-title tabular-nums">{tile.value}</p>
          {tile.hint && <p className="text-meta text-muted-foreground">{tile.hint}</p>}
        </div>
      ))}
    </section>
  );
}

/** Completed per lesson as one bar each (one series, the success colour), and how many students are stuck there. */
function Funnel({ report: r }: { report: ProgressReport }) {
  const { t } = useLingui();
  const total = r.completion.students;
  const worst = Math.max(0, ...r.funnel.map((f) => f.stuck));
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-sans font-semibold text-h2">
          <Trans>Course funnel</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>How many students finished each lesson. "Stuck here" counts students whose first unfinished lesson is this one.</Trans>
        </p>
      </div>
      {r.funnel.length === 0 || total === 0 ? (
        <EmptyState compact title={t`No students or published lessons yet`} noAction="The link back to the course is above" />
      ) : (
        <ol className="space-y-2 rounded-xl border p-4">
          {r.funnel.map((f, i) => {
            const pct = Math.round((f.completed / total) * 100);
            const title = f.title;
            const completed = f.completed;
            const stuck = f.stuck;
            const percent = formatNumber(pct / 100, { style: "percent" });
            return (
              <li key={f.lessonId} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm" title={t`${title}: ${completed} / ${total} finished (${percent}), ${stuck} stuck here`}>
                <span className="truncate">
                  {i + 1}. {f.title}
                </span>
                <span className="h-3 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
                </span>
                <span className="min-w-20 max-w-36 text-right text-meta text-muted-foreground tabular-nums">
                  <Plural value={completed} one="# student" other="# students" /> · {percent}
                  {f.stuck > 0 && (
                    <span className={cn("block", f.stuck === worst && "font-medium text-foreground")}>
                      <Trans>{stuck} stuck here</Trans>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** Reminders for students who are behind: suggestions on approval cards, plus the students behind right now. */
function Nudges({ courseId }: { courseId: string }) {
  const queryClient = useQueryClient();
  const suggested = useQuery(orpc.courseOps.nudges.queryOptions({ input: { courseId, status: "suggested" } }));
  const behind = useQuery(orpc.courseOps.behind.queryOptions({ input: { courseId } }));
  const remind = useMutation(orpc.courseOps.nudge.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const open = new Set(suggested.data?.items.map((n) => n.student.id));
  const others = behind.data?.items.filter((b) => !open.has(b.actor.id)) ?? [];
  if (!suggested.data?.items.length && !others.length) return null;
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-sans font-semibold text-h2">
          <Trans>Students falling behind</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Students with overdue assignments, no activity for a week, or no quiz attempts left. The system and AI TAs suggest reminders; you decide whether to send them.</Trans>
        </p>
      </div>
      {suggested.data?.items.map((n) => <NudgeCard key={n.id} nudge={n} />)}
      {others.length > 0 && (
        <ul className="divide-y rounded-xl border">
          {others.map((b) => (
            <li key={b.actor.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <ActorAvatar actor={b.actor} size={28} />
              <span className="font-medium">{b.actor.displayName}</span>
              <span className="min-w-0 text-muted-foreground">{b.reasons.map((x) => reasonText(x)).join(" · ")}</span>
              <Button size="sm" variant="outline" className="ml-auto" disabled={remind.isPending} onClick={() => remind.mutate({ courseId, actorIds: [b.actor.id] })}>
                <Trans>Remind</Trans>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function reasonText(r: CourseNudge["reasons"][number]) {
  const label = r.label;
  return r.kind === "overdue" ? t`Assignment overdue: ${label}` : r.kind === "quiz_failed" ? t`No quiz attempts left: ${label}` : label;
}

function NudgeCard({ nudge: n }: { nudge: CourseNudge }) {
  const { t } = useLingui();
  const suggester = n.suggestedBy?.displayName;
  const queryClient = useQueryClient();
  const [message, setMessage] = useState(n.message ?? "");
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const send = useMutation(orpc.courseOps.sendNudge.mutationOptions(opts));
  const dismiss = useMutation(orpc.courseOps.dismissNudge.mutationOptions(opts));
  return (
    <article className="space-y-2 rounded-xl border border-agent-border bg-agent-surface p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Bot className="size-4 shrink-0 text-agent" />
        <span className="text-agent">{suggester ? t`${suggester} suggests a reminder` : t`Suggested reminder`}</span>
        <ActorAvatar actor={n.student} size={24} />
        <span className="font-medium">{n.student.displayName}</span>
        <span className="ml-auto text-meta text-muted-foreground">{formatTime(n.createdAt)}</span>
      </p>
      <p className="text-sm text-muted-foreground">{n.reasons.map(reasonText).join(" · ") || t`Behind schedule`}</p>
      <textarea aria-label={t`Note`} className={inputClass} rows={2} placeholder={t`Add a note (optional)`} value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={send.isPending} onClick={() => send.mutate({ nudgeId: n.id, message: message.trim() || null })}>
          <Trans>Send reminder</Trans>
        </Button>
        <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ nudgeId: n.id })}>
          <Trans>Dismiss</Trans>
        </Button>
      </div>
    </article>
  );
}

/** Every student × lesson: a tick per completed lesson, the best quiz score, the assignment status. */
function StudentTable({ report: r }: { report: ProgressReport }) {
  const { t } = useLingui();
  if (r.students.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="font-sans font-semibold text-h2">
        <Trans>All students</Trans>
      </h2>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-muted/50 text-meta text-muted-foreground">
            <tr>
              <th className="sticky left-0 bg-muted p-2 text-left font-medium">
                <Trans>Student</Trans>
              </th>
              <th className="p-2 text-right font-medium">
                <Trans>Progress</Trans>
              </th>
              {r.lessons.map((l) => (
                <Fragment key={l.id}>
                  <th className="max-w-32 truncate p-2 font-medium" title={`${l.sectionTitle} · ${l.title}`}>
                    {l.title}
                  </th>
                  {l.quizzes.map((q) => (
                    <th key={q.blockId} className="p-2 font-medium">
                      <Trans>Quiz</Trans>
                    </th>
                  ))}
                  {l.assignments.map((a) => (
                    <th key={a.blockId} className="max-w-32 truncate p-2 font-medium" title={a.title}>
                      <Trans>Assignment</Trans>
                    </th>
                  ))}
                </Fragment>
              ))}
              <th className="p-2 text-left font-medium">
                <Trans>Last active</Trans>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {r.students.map((s) => {
              const done = new Set(s.lessons.map((l) => l.lessonId));
              return (
                <tr key={s.actor.id}>
                  <td className="sticky left-0 bg-background p-2">
                    <span className="flex items-center gap-2">
                      <ActorAvatar actor={s.actor} size={24} />
                      {s.actor.displayName}
                      {s.certificateCode && <span className="text-meta text-success">
                          <Trans>Certificate</Trans>
                        </span>}
                    </span>
                  </td>
                  <td className="p-2 text-right tabular-nums">{formatNumber(s.progress.percent / 100, { style: "percent" })}</td>
                  {r.lessons.map((l) => (
                    <Fragment key={l.id}>
                      <td className="p-2 text-center">{done.has(l.id) ? <Check className="mx-auto size-4 text-success" aria-label={t`Completed`} /> : <span className="text-muted-foreground">·</span>}</td>
                      {l.quizzes.map((q) => {
                        const x = s.quizzes.find((y) => y.lessonId === l.id && y.blockId === q.blockId);
                        return (
                          <td key={q.blockId} className={cn("p-2 text-center tabular-nums", x?.passed ? "text-success" : x?.attempts ? "text-destructive" : "text-muted-foreground")}>
                            {x?.attempts ? `${x.bestScore}${x.passed ? "" : "✕"}` : "·"}
                          </td>
                        );
                      })}
                      {l.assignments.map((a) => {
                        const x = s.assignments.find((y) => y.lessonId === l.id && y.blockId === a.blockId);
                        return (
                          <td key={a.blockId} className={cn("p-2 text-center text-meta", x?.late && x.status !== "reviewed" && "text-destructive")}>
                            {x ? SUBMISSION_STATUS_LABELS[x.status] : "·"}
                            {x?.late && ` ${t`(late)`}`}
                          </td>
                        );
                      })}
                    </Fragment>
                  ))}
                  <td className="p-2 text-meta text-muted-foreground">{s.lastActivityAt ? formatTime(s.lastActivityAt) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
