import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, Bot, Check, Download } from "lucide-react";
import { Fragment, useState } from "react";
import { SUBMISSION_STATUS_LABELS } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { downloadCsv, type CourseNudge, type ProgressReport } from "@/lib/courses";
import { formatTime } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { EmptyState, Skeleton } from "@/components/ui/states";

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
  if (report.isError) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">只有讲师和助教能看学员进度</h1>
        <Link to="/courses/$courseId" params={{ courseId }} className="text-sm text-accent-foreground hover:underline">
          回到课程
        </Link>
      </div>
    );
  }
  const r = report.data;
  return (
    <div className="space-y-8">
      <Link to="/courses/$courseId" params={{ courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {r?.courseName ?? "课程"}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-title">学员进度</h1>
        <div className="flex gap-2">
          <Link to="/courses/$courseId/submissions" params={{ courseId }} className="inline-flex h-9 items-center rounded-lg border px-3 text-sm hover:bg-muted">
            作业批阅
          </Link>
          <Button variant="outline" disabled={!r || exportCsv.isPending} onClick={() => exportCsv.mutate()}>
            <Download /> 导出 CSV
          </Button>
        </div>
      </header>
      {!r ? (
        <Skeleton className="h-64 rounded-2xl" />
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
  const tiles = [
    { label: "学员", value: String(r.completion.students) },
    { label: "完成率", value: `${r.completion.percent}%`, hint: `${r.completion.completed} 人学完` },
    { label: "已颁发证书", value: String(r.completion.certificates) },
    { label: "已发布课时", value: String(r.lessons.length) },
  ];
  return (
    <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-2xl border p-4">
          <p className="text-xs text-muted-foreground">{t.label}</p>
          <p className="font-heading text-title tabular-nums">{t.value}</p>
          {t.hint && <p className="text-xs text-muted-foreground">{t.hint}</p>}
        </div>
      ))}
    </section>
  );
}

/** Completed per lesson as one bar each (one series, the success colour), and how many students are stuck there. */
function Funnel({ report: r }: { report: ProgressReport }) {
  const total = r.completion.students;
  const worst = Math.max(0, ...r.funnel.map((f) => f.stuck));
  return (
    <section className="space-y-3">
      <div>
        <h2 className="font-heading text-h2">课程漏斗</h2>
        <p className="text-sm text-muted-foreground">每个课时有多少学员完成；"卡在这里"是第一节未完成的课时停在这里的学员数。</p>
      </div>
      {r.funnel.length === 0 || total === 0 ? (
        <EmptyState compact title="还没有学员或已发布的课时" />
      ) : (
        <ol className="space-y-2 rounded-2xl border p-4">
          {r.funnel.map((f, i) => {
            const pct = Math.round((f.completed / total) * 100);
            return (
              <li key={f.lessonId} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm" title={`${f.title}：${f.completed} / ${total} 人完成（${pct}%），卡在这里 ${f.stuck} 人`}>
                <span className="truncate">
                  {i + 1}. {f.title}
                </span>
                <span className="h-3 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
                </span>
                <span className="w-32 text-right text-xs text-muted-foreground tabular-nums">
                  {f.completed} 人 · {pct}%
                  {f.stuck > 0 && <span className={cn("block", f.stuck === worst && "font-medium text-foreground")}>卡在这里 {f.stuck} 人</span>}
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
        <h2 className="font-heading text-h2">落后学员</h2>
        <p className="text-sm text-muted-foreground">作业逾期、一周没有学习或测验次数用完的学员。系统和 AI 助教会给出提醒建议，由你决定是否发送。</p>
      </div>
      {suggested.data?.items.map((n) => <NudgeCard key={n.id} nudge={n} />)}
      {others.length > 0 && (
        <ul className="divide-y rounded-2xl border">
          {others.map((b) => (
            <li key={b.actor.id} className="flex flex-wrap items-center gap-3 p-3 text-sm">
              <ActorAvatar actor={b.actor} size={28} />
              <span className="font-medium">{b.actor.displayName}</span>
              <span className="text-muted-foreground">{b.reasons.map((x) => reasonText(x)).join(" · ")}</span>
              <Button size="sm" variant="outline" className="ml-auto" disabled={remind.isPending} onClick={() => remind.mutate({ courseId, actorIds: [b.actor.id] })}>
                提醒
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const reasonText = (r: CourseNudge["reasons"][number]) => (r.kind === "overdue" ? `作业逾期：${r.label}` : r.kind === "quiz_failed" ? `测验次数用完：${r.label}` : r.label);

function NudgeCard({ nudge: n }: { nudge: CourseNudge }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState(n.message ?? "");
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const send = useMutation(orpc.courseOps.sendNudge.mutationOptions(opts));
  const dismiss = useMutation(orpc.courseOps.dismissNudge.mutationOptions(opts));
  return (
    <article className="space-y-2 rounded-2xl border border-agent-border bg-agent-surface p-4">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Bot className="size-4 text-agent" />
        <span className="text-agent">{n.suggestedBy ? `${n.suggestedBy.displayName} 建议提醒` : "系统建议提醒"}</span>
        <ActorAvatar actor={n.student} size={24} showLevel={false} />
        <span className="font-medium">{n.student.displayName}</span>
        <span className="ml-auto text-xs text-muted-foreground">{formatTime(n.createdAt)}</span>
      </p>
      <p className="text-sm text-muted-foreground">{n.reasons.map(reasonText).join(" · ") || "进度落后"}</p>
      <textarea className={inputClass} rows={2} placeholder="附一句话（可选）" value={message} onChange={(e) => setMessage(e.target.value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={send.isPending} onClick={() => send.mutate({ nudgeId: n.id, message: message.trim() || null })}>
          发送提醒
        </Button>
        <Button size="sm" variant="ghost" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ nudgeId: n.id })}>
          忽略
        </Button>
      </div>
    </article>
  );
}

/** Every student × lesson: a tick per completed lesson, the best quiz score, the assignment status. */
function StudentTable({ report: r }: { report: ProgressReport }) {
  if (r.students.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="font-heading text-h2">每位学员</h2>
      <div className="overflow-x-auto rounded-2xl border">
        <table className="w-full min-w-max text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="sticky left-0 bg-muted p-2 text-left font-medium">学员</th>
              <th className="p-2 text-right font-medium">进度</th>
              {r.lessons.map((l) => (
                <Fragment key={l.id}>
                  <th className="max-w-32 truncate p-2 font-medium" title={`${l.sectionTitle} · ${l.title}`}>
                    {l.title}
                  </th>
                  {l.quizzes.map((q) => (
                    <th key={q.blockId} className="p-2 font-medium">
                      测验
                    </th>
                  ))}
                  {l.assignments.map((a) => (
                    <th key={a.blockId} className="max-w-32 truncate p-2 font-medium" title={a.title}>
                      作业
                    </th>
                  ))}
                </Fragment>
              ))}
              <th className="p-2 text-left font-medium">最近活动</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {r.students.map((s) => {
              const done = new Set(s.lessons.map((l) => l.lessonId));
              return (
                <tr key={s.actor.id}>
                  <td className="sticky left-0 bg-background p-2">
                    <span className="flex items-center gap-2">
                      <ActorAvatar actor={s.actor} size={24} showLevel={false} />
                      {s.actor.displayName}
                      {s.certificateCode && <span className="text-xs text-success">证书</span>}
                    </span>
                  </td>
                  <td className="p-2 text-right tabular-nums">{s.progress.percent}%</td>
                  {r.lessons.map((l) => (
                    <Fragment key={l.id}>
                      <td className="p-2 text-center">{done.has(l.id) ? <Check className="mx-auto size-4 text-success" aria-label="已完成" /> : <span className="text-muted-foreground">·</span>}</td>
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
                          <td key={a.blockId} className={cn("p-2 text-center text-xs", x?.late && x.status !== "reviewed" && "text-destructive")}>
                            {x ? SUBMISSION_STATUS_LABELS[x.status] : "·"}
                            {x?.late && "（逾期）"}
                          </td>
                        );
                      })}
                    </Fragment>
                  ))}
                  <td className="p-2 text-xs text-muted-foreground">{s.lastActivityAt ? formatTime(s.lastActivityAt) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
