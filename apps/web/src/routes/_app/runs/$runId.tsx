import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, BookOpen, CalendarPlus, MessagesSquare, Plus, Rss } from "lucide-react";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { AgentNoteCard, PhaseBadge, RunEventCard } from "@/components/course-runs";
import { EventFormDialog } from "@/components/events";
import { AgentBadge } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { RestrictedAction } from "@/components/restricted-action";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { errorCode, orpc } from "@/lib/api";
import {
  ADMISSION_LABELS,
  FORM_LABELS,
  parseSeats,
  RUN_SOURCE_LABELS,
  RUN_STATUS_LABELS,
  runDates,
  seatsText,
  weekDates,
  type RunDetail,
  type RunForm,
  type RunMember,
} from "@/lib/course-runs";
import { browserTimeZone, COMMON_TIME_ZONES, fromWallInput, toWallInput } from "@/lib/events";
import { cn } from "@/lib/utils";
import { PageSkeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/runs/$runId")({ component: RunPage });

type Tab = "timeline" | "reflections" | "members" | "results" | "settings";

/**
 * A run (cohort) page, design v0.4 "周 → 模块" timeline: each week's modules and events (加入 before, 看回放 after),
 * enroll / apply / waitlist, the calendar subscription and the discussion space. Those who teach also manage the
 * roster (applications, waitlist, bulk seats), read reflections and survey results, and edit the run.
 */
function RunPage() {
  const { runId } = Route.useParams();
  const run = useQuery({ ...orpc.courseRuns.get.queryOptions({ input: { runId } }), retry: false });
  const [tab, setTab] = useState<Tab>("timeline");

  if (run.isError) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">找不到这一期</h1>
        <p className="text-sm text-muted-foreground">链接可能已失效，或者你没有访问权限。</p>
        <Link to="/courses" className="text-sm text-accent-foreground hover:underline">
          回到课程目录
        </Link>
        {errorCode(run.error) !== "NOT_FOUND" && <p className="text-xs text-muted-foreground">{run.error.message}</p>}
      </div>
    );
  }
  if (!run.data) return <PageSkeleton />;
  const r = run.data;
  const student = r.viewer.status === "enrolled" && r.viewer.role === "student";
  const tabs: [Tab, string][] = [
    ["timeline", "每周安排"],
    ...(student ? ([["reflections", "我的反思"]] as [Tab, string][]) : []),
    ...(r.teaches
      ? ([
          ["members", "学员与申请"],
          ["results", "反思与问卷"],
        ] as [Tab, string][])
      : []),
    ...(r.canManage ? ([["settings", "期次设置"]] as [Tab, string][]) : []),
  ];

  return (
    <div className="space-y-6">
      <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {r.courseEmoji} {r.courseName}
      </Link>
      <header className="space-y-2">
        <h1 className="flex flex-wrap items-center gap-2 font-heading text-title">
          {r.title} <PhaseBadge phase={r.phase} />
        </h1>
        <p className="text-sm text-muted-foreground">
          {runDates(r)}（{r.timezone}）· {r.weekCount} 周 · {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
        </p>
        <RunActions run={r} />
        {r.refundPolicy && (
          <p className="rounded-xl bg-muted px-4 py-2 text-sm whitespace-pre-line text-muted-foreground">
            <span className="font-medium text-foreground">退款政策：</span>
            {r.refundPolicy}
          </p>
        )}
      </header>

      {tabs.length > 1 && (
        <div className="flex flex-wrap gap-1 text-sm" role="tablist">
          {tabs.map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={tab === v}
              className={`rounded-md px-2.5 py-1 ${tab === v ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted"}`}
              onClick={() => setTab(v)}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {tab === "timeline" && <Timeline run={r} />}
      {tab === "reflections" && <Reflections run={r} />}
      {tab === "members" && <Members run={r} />}
      {tab === "results" && <Results run={r} />}
      {tab === "settings" && <Settings run={r} />}
    </div>
  );
}

// --- Joining -------------------------------------------------------------------------------------

/** Members: the discussion, the calendar feed, leaving. Others: enroll, join the waitlist, apply, or why they cannot. */
function RunActions({ run: r }: { run: RunDetail }) {
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const enroll = useMutation(orpc.courseRuns.enroll.mutationOptions(opts));
  const leave = useMutation(orpc.courseRuns.leave.mutationOptions(opts));
  const [applying, setApplying] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);
  const error = enroll.error ?? leave.error;

  if (r.viewer.status === "enrolled" || r.teaches) {
    return (
      <div className="flex flex-wrap gap-2">
        {r.spaceId && (
          <Link to="/spaces/$spaceId" params={{ spaceId: r.spaceId }} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90">
            <MessagesSquare className="size-4" /> 本期讨论区
          </Link>
        )}
        <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-muted">
          <BookOpen className="size-4" /> 课程内容
        </Link>
        {r.calendarFeedPath && (
          <Button variant="outline" onClick={() => setFeedOpen(true)}>
            <Rss /> 订阅本期日历
          </Button>
        )}
        {r.viewer.status === "enrolled" && r.viewer.role === "student" && (
          <Button variant="ghost" disabled={leave.isPending} onClick={() => confirm("退出这一期？你会离开讨论区，活动邀请也会撤回。") && leave.mutate({ runId: r.id })}>
            退出这一期
          </Button>
        )}
        {feedOpen && r.calendarFeedPath && <FeedDialog path={r.calendarFeedPath} onOpenChange={setFeedOpen} />}
        {error && <p className="w-full text-sm text-destructive">{error.message}</p>}
      </div>
    );
  }
  const gate = r.enrollGate;
  if (gate && (gate.code === "applied" || gate.code === "waitlisted")) {
    return (
      <RestrictedAction
        title={gate.code === "applied" ? "申请已提交" : "你在候补名单中"}
        reason={gate.reason}
        blocked="进入本期"
        action={{ label: gate.code === "applied" ? "撤回申请" : "退出候补", onClick: () => leave.mutate({ runId: r.id }), disabled: leave.isPending }}
      />
    );
  }
  if (gate) {
    return (
      <RestrictedAction title={gate.code === "ended" ? "这一期已经结束" : gate.code === "invite_only" ? "这一期只接受邀请" : "暂时不能报名"} reason={gate.reason} blocked="报名">
        {r.application?.status === "rejected" && <p className="text-sm text-muted-foreground">你的申请未通过{r.application.reviewNote ? `：${r.application.reviewNote}` : "。"}</p>}
      </RestrictedAction>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {r.admission === "application" ? (
          <Button onClick={() => setApplying(true)}>申请加入这一期</Button>
        ) : (
          <Button disabled={enroll.isPending} onClick={() => enroll.mutate({ runId: r.id })}>
            {r.full ? "加入候补" : "报名这一期"}
          </Button>
        )}
        <span className="text-sm text-muted-foreground">
          {r.full ? "名额已满，有人退出时按顺序自动转正。" : "加入后会自动收到本期所有活动的邀请，并进入本期讨论区。"}
        </span>
      </div>
      {r.application?.status === "rejected" && <p className="text-sm text-muted-foreground">上次的申请未通过{r.application.reviewNote ? `：${r.application.reviewNote}` : ""}，可以重新申请。</p>}
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {applying && <ApplyDialog run={r} onOpenChange={setApplying} />}
    </div>
  );
}

function FeedDialog({ path, onOpenChange }: { path: string; onOpenChange: (open: boolean) => void }) {
  const url = `${window.location.origin}${path}`;
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={onOpenChange} title="订阅本期日历" description="把链接添加到 Google 日历、Apple 日历或 Outlook，本期活动的时间变化会自动同步。链接只属于你，请不要分享。">
      <input readOnly className={inputClass} value={url} onFocus={(e) => e.target.select()} />
      <div className="flex justify-end gap-2">
        <a className="inline-flex h-9 items-center rounded-md px-3 text-sm text-accent-foreground hover:bg-muted" href={url.replace(/^https?:/, "webcal:")}>
          用日历打开
        </a>
        <Button
          onClick={() => {
            navigator.clipboard?.writeText(url);
            setCopied(true);
          }}
        >
          {copied ? "已复制" : "复制链接"}
        </Button>
      </div>
    </Dialog>
  );
}

function ApplyDialog({ run: r, onOpenChange }: { run: RunDetail; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const apply = useMutation(orpc.courseRuns.apply.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), onOpenChange(false)) }));
  return (
    <Dialog open onOpenChange={onOpenChange} title="申请加入这一期" description="讲师审核通过后，你会收到通知，并自动加入讨论区和所有活动。">
      {r.applicationQuestions.map((q) => (
        <label key={q.id} className="block space-y-1 text-sm">
          <span>
            {q.prompt}
            {!q.required && <span className="text-muted-foreground">（选填）</span>}
          </span>
          <textarea className={inputClass} rows={2} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
        </label>
      ))}
      {r.applicationQuestions.length === 0 && <p className="text-sm text-muted-foreground">这一期不需要回答问题，直接提交即可。</p>}
      {apply.error && <p className="text-sm text-destructive">{apply.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button disabled={apply.isPending} onClick={() => apply.mutate({ runId: r.id, answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })) })}>
          提交申请
        </Button>
      </div>
    </Dialog>
  );
}

// --- Timeline ------------------------------------------------------------------------------------

/** Week by week: the modules (course sections) to study and the events, live or as replays. */
function Timeline({ run: r }: { run: RunDetail }) {
  const [adding, setAdding] = useState(false);
  const now = Date.now();
  return (
    <div className="space-y-4">
      {r.teaches && r.eventSpaceId && (
        <div className="flex items-center justify-between gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
          <span className="text-muted-foreground">活动发布后，本期学员（包括之后加入的）都会收到邀请；活动结束后在活动页填上回放链接，这里就会显示"看回放"。</span>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <CalendarPlus /> 添加活动
          </Button>
        </div>
      )}
      {r.outside.filter((e) => e.weekNumber === 0).length > 0 && <WeekBlock title="开课前" events={r.outside.filter((e) => e.weekNumber === 0)} run={r} />}
      {r.weeks.map((w) => {
        const current = now >= w.startsAt.getTime() && now < w.endsAt.getTime();
        return (
          <section key={w.number} className={cn("space-y-3 rounded-2xl border p-4", current && "border-primary/40")} aria-label={`第 ${w.number} 周`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-heading text-h2">
                第 {w.number} 周{w.title && ` · ${w.title}`}
              </h2>
              <span className="text-xs text-muted-foreground">
                {weekDates(w)}
                {current && " · 本周"}
              </span>
            </div>
            {w.description && <p className="text-sm whitespace-pre-line text-muted-foreground">{w.description}</p>}
            {w.sections.length > 0 && (
              <ul className="space-y-1">
                {w.sections.map((s) => (
                  <li key={s.id}>
                    <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                      <BookOpen className="size-4 text-muted-foreground" /> {s.title}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {w.events.map((e) => (
              <RunEventCard key={e.id} event={e} run={r} />
            ))}
            {w.sections.length === 0 && w.events.length === 0 && <p className="text-sm text-muted-foreground">这一周还没有安排。</p>}
          </section>
        );
      })}
      {r.outside.filter((e) => e.weekNumber > 0).length > 0 && <WeekBlock title="结课后" events={r.outside.filter((e) => e.weekNumber > 0)} run={r} />}
      {adding && r.eventSpaceId && <EventFormDialog open onOpenChange={setAdding} spaceId={r.eventSpaceId} />}
    </div>
  );
}

function WeekBlock({ title, events, run }: { title: string; events: RunDetail["outside"]; run: RunDetail }) {
  return (
    <section className="space-y-3 rounded-2xl border p-4">
      <h2 className="font-heading text-h2">{title}</h2>
      {events.map((e) => (
        <RunEventCard key={e.id} event={e} run={run} />
      ))}
    </section>
  );
}

// --- Reflections (students) ----------------------------------------------------------------------

function Reflections({ run: r }: { run: RunDetail }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">反思只有你和本期讲师、助教看得到。开课目标随时可以写，中期反思在课程过半时开放，结课总结和结课问卷在最后一周开放。</p>
      {r.forms.map((f) => (
        <FormCard key={f.kind} runId={r.id} form={f} />
      ))}
    </div>
  );
}

function FormCard({ runId, form: f }: { runId: string; form: RunForm }) {
  const queryClient = useQueryClient();
  const initial = Object.fromEntries((f.response?.answers ?? []).map((a) => [a.questionId, a.answer]));
  const [answers, setAnswers] = useState<Record<string, string>>(initial);
  const [editing, setEditing] = useState(!f.response);
  const save = useMutation(orpc.courseRuns.respond.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), setEditing(false)) }));
  return (
    <section className="space-y-3 rounded-2xl border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-h2">{FORM_LABELS[f.kind]}</h2>
        {f.response && <span className="text-xs text-success">已提交</span>}
      </div>
      {!f.open ? (
        <p className="text-sm text-muted-foreground">{f.opensAt ? `${f.opensAt.getMonth() + 1}月${f.opensAt.getDate()}日开放` : "暂未开放"}</p>
      ) : editing ? (
        <>
          {f.questions.map((q) => (
            <div key={q.id} className="space-y-1 text-sm">
              <p>
                {q.prompt}
                {!q.required && <span className="text-muted-foreground">（选填）</span>}
              </p>
              {q.kind === "rating" ? (
                <div className="flex gap-1" role="radiogroup" aria-label={q.prompt}>
                  {[1, 2, 3, 4, 5].map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={answers[q.id] === String(v)}
                      className={cn("size-9 rounded-lg border text-sm", answers[q.id] === String(v) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
                      onClick={() => setAnswers({ ...answers, [q.id]: String(v) })}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              ) : (
                <textarea className={inputClass} rows={3} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
              )}
            </div>
          ))}
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
          <div className="flex gap-2">
            <Button disabled={save.isPending} onClick={() => save.mutate({ runId, kind: f.kind, answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })) })}>
              提交
            </Button>
            {f.response && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          <dl className="space-y-2 text-sm">
            {f.response!.answers.map((a) => (
              <div key={a.questionId}>
                <dt className="text-muted-foreground">{a.prompt}</dt>
                <dd className="whitespace-pre-line">{a.answer}</dd>
              </div>
            ))}
          </dl>
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            修改
          </Button>
        </>
      )}
    </section>
  );
}

// --- Roster, applications, seats (those who teach) ------------------------------------------------

const MEMBER_FILTERS = [
  ["applied", "待审核申请"],
  ["enrolled", "已加入"],
  ["waitlisted", "候补名单"],
  ["rejected", "未通过"],
] as const;

function Members({ run: r }: { run: RunDetail }) {
  const [status, setStatus] = useState<(typeof MEMBER_FILTERS)[number][0]>(r.admission === "application" ? "applied" : "enrolled");
  const [seating, setSeating] = useState(false);
  const members = useQuery(orpc.courseRuns.members.queryOptions({ input: { runId: r.id, status } }));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1 text-sm" role="tablist">
          {MEMBER_FILTERS.map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={status === v}
              className={`rounded-md px-2.5 py-1 ${status === v ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted"}`}
              onClick={() => setStatus(v)}
            >
              {label}
            </button>
          ))}
        </div>
        {r.canManage && (
          <Button size="sm" variant="outline" onClick={() => setSeating(true)}>
            <Plus /> 批量开通席位
          </Button>
        )}
      </div>
      {status === "waitlisted" && <p className="text-sm text-muted-foreground">按加入候补的先后排列；有学员退出或增加名额时自动转正。</p>}
      <ul className="space-y-2">
        {members.data?.items.map((m) => (
          <li key={m.actor.id}>
            <MemberRow run={r} member={m} />
          </li>
        ))}
      </ul>
      {members.data?.items.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">这里还没有人。</p>}
      {seating && <SeatsDialog run={r} onOpenChange={setSeating} />}
    </div>
  );
}

function MemberRow({ run: r, member: m }: { run: RunDetail; member: RunMember }) {
  const queryClient = useQueryClient();
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const review = useMutation(orpc.courseRuns.reviewApplication.mutationOptions(opts));
  const remove = useMutation(orpc.courseRuns.removeMember.mutationOptions(opts));
  const [note, setNote] = useState("");
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ActorAvatar actor={m.actor} size={28} />
        <Link to="/members/$actorId" params={{ actorId: m.actor.id }} className="font-medium hover:underline">
          {m.actor.displayName}
        </Link>
        {m.actor.kind === "agent" && <AgentBadge />}
        <span className="text-xs text-muted-foreground">
          {m.role !== "student" ? (m.role === "instructor" ? "讲师" : "助教") : RUN_SOURCE_LABELS[m.source]} · {RUN_STATUS_LABELS[m.status]}
        </span>
        <span className="flex-1" />
        {r.canManage && (m.status === "enrolled" || m.status === "waitlisted") && (
          <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => confirm(`把 ${m.actor.displayName} 移出这一期？活动邀请会一并撤回。`) && remove.mutate({ runId: r.id, actorId: m.actor.id })}>
            移出
          </Button>
        )}
      </div>
      {m.answers.length > 0 && (
        <dl className="space-y-1 rounded-lg bg-muted/50 p-2 text-sm">
          {m.answers.map((a) => (
            <div key={a.questionId}>
              <dt className="text-xs text-muted-foreground">{a.prompt}</dt>
              <dd className="whitespace-pre-line">{a.answer}</dd>
            </div>
          ))}
        </dl>
      )}
      {m.status === "applied" && m.suggestion && (
        <AgentNoteCard by={m.suggestion.by?.displayName ?? "Agent"} label={m.suggestion.verdict === "approve" ? "建议通过" : "建议拒绝"} hint="只是建议，由你决定">
          <p className="text-sm">{m.suggestion.reason}</p>
        </AgentNoteCard>
      )}
      {m.status === "applied" && r.canManage && (
        <div className="flex flex-wrap items-center gap-2">
          <input className={cn(inputClass, "max-w-xs py-1.5")} placeholder="给申请人的备注（选填）" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ runId: r.id, actorId: m.actor.id, decision: "approve", note: note || null })}>
            通过
          </Button>
          <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => review.mutate({ runId: r.id, actorId: m.actor.id, decision: "reject", note: note || null })}>
            拒绝
          </Button>
        </div>
      )}
      {(review.error ?? remove.error) && <p className="text-sm text-destructive">{(review.error ?? remove.error)!.message}</p>}
    </div>
  );
}

/** Bulk seats (company runs): paste emails or upload a CSV; new emails become invited members who get an email. */
function SeatsDialog({ run: r, onOpenChange }: { run: RunDetail; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const seats = useMutation(orpc.courseRuns.addSeats.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const invitees = parseSeats(text);
  const reasons = { invalid: "邮箱格式不对", duplicate: "重复", inactive: "账号不可用", already_enrolled: "已在本期", other_run: "已在其他期" } as const;
  return (
    <Dialog open onOpenChange={onOpenChange} title="批量开通席位" description="每行一位：邮箱，或「姓名,邮箱」。已是成员的直接加入本期；新邮箱会成为受邀成员，收到邮件后用该邮箱登录即可认领席位（只有社区管理员能邀请新成员）。" className="w-[34rem]">
      <textarea className={inputClass} rows={8} placeholder={"zhang@company.com\n李雷,li@company.com"} value={text} onChange={(e) => setText(e.target.value)} />
      <label className="text-sm text-muted-foreground">
        或上传 CSV：
        <input type="file" accept=".csv,text/csv,text/plain" className="ml-2 text-sm" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? text)} />
      </label>
      {seats.data && (
        <div className="space-y-1 rounded-xl bg-muted p-3 text-sm">
          <p>
            已加入 {seats.data.enrolled.length} 位成员，邀请了 {seats.data.invited.length} 个新邮箱。
          </p>
          {seats.data.skipped.map((x) => (
            <p key={x.email} className="text-muted-foreground">
              跳过 {x.email}：{reasons[x.reason]}
            </p>
          ))}
          {seats.data.undelivered.length > 0 && <p className="text-destructive">邮件未能发出：{seats.data.undelivered.join("、")}</p>}
        </div>
      )}
      {seats.error && <p className="text-sm text-destructive">{seats.error.message}</p>}
      <div className="flex items-center justify-end gap-2">
        <span className="flex-1 text-xs text-muted-foreground">{invitees.length} 个邮箱{r.seatsLeft !== null && ` · 剩余名额 ${r.seatsLeft}`}</span>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          完成
        </Button>
        <Button disabled={!invitees.length || seats.isPending} onClick={() => seats.mutate({ runId: r.id, invitees })}>
          开通席位
        </Button>
      </div>
    </Dialog>
  );
}

// --- Reflections and survey results (those who teach) ---------------------------------------------

function Results({ run: r }: { run: RunDetail }) {
  const queryClient = useQueryClient();
  const results = useQuery(orpc.courseRuns.responses.queryOptions({ input: { runId: r.id } }));
  const decide = useMutation(orpc.courseRuns.decideSummary.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  if (!results.data) return null;
  const d = results.data;
  return (
    <div className="space-y-4">
      {d.suggestions.map((s) => (
        <AgentNoteCard
          key={s.id}
          by={s.suggestedBy.displayName}
          label={s.status === "kept" ? "已保留的反思摘要" : "反思摘要"}
          hint="Agent 整理，学员看不到"
          actions={
            s.status === "suggested" && (
              <>
                <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ runId: r.id, suggestionId: s.id, decision: "keep" })}>
                  保留
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ runId: r.id, suggestionId: s.id, decision: "dismiss" })}>
                  忽略
                </Button>
              </>
            )
          }
        >
          <p className="text-sm whitespace-pre-line">{s.body}</p>
        </AgentNoteCard>
      ))}
      {d.forms.map((f) => (
        <section key={f.kind} className="space-y-3 rounded-2xl border p-4">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="font-heading text-h2">{FORM_LABELS[f.kind]}</h2>
            <span className="text-sm text-muted-foreground">
              {f.responses} / {d.students} 位学员已提交
            </span>
          </div>
          {f.questions.map((q) => (
            <div key={q.id} className="space-y-1.5">
              <p className="text-sm font-medium">{q.prompt}</p>
              {q.kind === "rating" ? (
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">平均 {q.average ?? "–"} 分 · {q.answered} 人作答</p>
                  <div className="flex items-end gap-1" aria-label="评分分布">
                    {q.distribution!.map((count, i) => {
                      const max = Math.max(1, ...q.distribution!);
                      return (
                        <div key={i} className="flex w-8 flex-col items-center gap-0.5 text-xs text-muted-foreground">
                          <span>{count}</span>
                          <div className="w-full rounded-sm bg-primary/70" style={{ height: `${4 + (count / max) * 40}px` }} />
                          <span>{i + 1}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : q.answers.length ? (
                <ul className="space-y-1.5">
                  {q.answers.map((a, i) => (
                    <li key={i} className="flex gap-2 text-sm">
                      <ActorAvatar actor={a.actor} size={22} />
                      <span className="min-w-0 flex-1 whitespace-pre-line">
                        <span className="text-muted-foreground">{a.actor.displayName}：</span>
                        {a.answer}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">还没有回答。</p>
              )}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

// --- Settings (instructors and admins) -------------------------------------------------------------

function Settings({ run: r }: { run: RunDetail }) {
  const queryClient = useQueryClient();
  const course = useQuery(orpc.courses.get.queryOptions({ input: { courseId: r.courseId } }));
  const [timezone, setTimezone] = useState(r.timezone);
  const [form, setForm] = useState({
    title: r.title,
    starts: toWallInput(r.startsAt, r.timezone),
    ends: toWallInput(r.endsAt, r.timezone),
    admission: r.admission,
    capacity: r.capacity ? String(r.capacity) : "",
    enrollmentOpen: r.enrollmentOpen,
    refundPolicy: r.refundPolicy ?? "",
    questions: r.applicationQuestions.map((q) => q.prompt).join("\n"),
  });
  const set = (patch: Partial<typeof form>) => setForm({ ...form, ...patch });
  const [weeks, setWeeks] = useState(() => r.weeks.map((w) => ({ number: w.number, title: w.title ?? "", sectionIds: w.sections.map((s) => s.id) })));
  const opts = { onSuccess: () => queryClient.invalidateQueries() };
  const update = useMutation(orpc.courseRuns.update.mutationOptions(opts));
  const saveWeeks = useMutation(orpc.courseRuns.setWeeks.mutationOptions(opts));
  const zones = [...new Set([r.timezone, browserTimeZone(), ...COMMON_TIME_ZONES])];
  const sections = course.data?.sections ?? [];
  const toggleSection = (n: number, id: string) =>
    setWeeks(weeks.map((w) => (w.number === n ? { ...w, sectionIds: w.sectionIds.includes(id) ? w.sectionIds.filter((x) => x !== id) : [...w.sectionIds, id] } : w)));
  const label = "space-y-1 text-sm";
  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-2xl border p-4">
        <h2 className="font-heading text-h2">基本信息</h2>
        <input className={inputClass} value={form.title} onChange={(e) => set({ title: e.target.value })} aria-label="期次名称" />
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>
            <span className="text-muted-foreground">开课</span>
            <input type="datetime-local" className={inputClass} value={form.starts} onChange={(e) => set({ starts: e.target.value })} />
          </label>
          <label className={label}>
            <span className="text-muted-foreground">结课</span>
            <input type="datetime-local" className={inputClass} value={form.ends} onChange={(e) => set({ ends: e.target.value })} />
          </label>
          <label className={label}>
            <span className="text-muted-foreground">时区</span>
            <select className={inputClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            <span className="text-muted-foreground">入学方式</span>
            <select className={inputClass} value={form.admission} onChange={(e) => set({ admission: e.target.value as RunDetail["admission"] })}>
              {Object.entries(ADMISSION_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            <span className="text-muted-foreground">名额（增加名额会让候补自动转正）</span>
            <input type="number" min={1} className={inputClass} placeholder="不限" value={form.capacity} onChange={(e) => set({ capacity: e.target.value })} />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.enrollmentOpen} onChange={(e) => set({ enrollmentOpen: e.target.checked })} /> 开放报名 / 申请
        </label>
        {form.admission === "application" && (
          <label className={cn(label, "block")}>
            <span className="text-muted-foreground">申请问题（每行一个）</span>
            <textarea className={inputClass} rows={3} value={form.questions} onChange={(e) => set({ questions: e.target.value })} />
          </label>
        )}
        <label className={cn(label, "block")}>
          <span className="text-muted-foreground">退款政策（仅展示；付费功能上线前不会自动执行）</span>
          <textarea className={inputClass} rows={2} value={form.refundPolicy} onChange={(e) => set({ refundPolicy: e.target.value })} />
        </label>
        {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
        <Button
          disabled={update.isPending}
          onClick={() =>
            update.mutate({
              runId: r.id,
              title: form.title,
              startsAt: fromWallInput(form.starts, timezone).toISOString(),
              endsAt: fromWallInput(form.ends, timezone).toISOString(),
              timezone,
              admission: form.admission,
              capacity: form.capacity ? Number(form.capacity) : null,
              enrollmentOpen: form.enrollmentOpen,
              refundPolicy: form.refundPolicy.trim() || null,
              applicationQuestions: form.questions
                .split("\n")
                .map((p) => p.trim())
                .filter(Boolean)
                .map((prompt, i) => ({ id: r.applicationQuestions.find((q) => q.prompt === prompt)?.id ?? `q${Date.now()}${i}`, prompt, kind: "text" as const, required: true })),
            })
          }
        >
          {update.isSuccess ? "已保存" : "保存"}
        </Button>
      </section>

      <section className="space-y-3 rounded-2xl border p-4">
        <h2 className="font-heading text-h2">每周安排</h2>
        <p className="text-sm text-muted-foreground">给每周起个主题，勾选这一周要学的章节。课程设置里把滴灌改为"从期次开课日算起"，章节就会按开课日解锁。</p>
        {weeks.map((w) => (
          <div key={w.number} className="space-y-2 rounded-xl border p-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-sm font-medium">第 {w.number} 周</span>
              <input className={cn(inputClass, "py-1.5")} placeholder="本周主题（选填）" value={w.title} onChange={(e) => setWeeks(weeks.map((x) => (x.number === w.number ? { ...x, title: e.target.value } : x)))} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {sections.map((s) => (
                <label key={s.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={w.sectionIds.includes(s.id)} onChange={() => toggleSection(w.number, s.id)} /> {s.title}
                </label>
              ))}
              {sections.length === 0 && <span className="text-sm text-muted-foreground">课程还没有章节。</span>}
            </div>
          </div>
        ))}
        {saveWeeks.error && <p className="text-sm text-destructive">{saveWeeks.error.message}</p>}
        <Button disabled={saveWeeks.isPending} onClick={() => saveWeeks.mutate({ runId: r.id, weeks: weeks.map((w) => ({ number: w.number, title: w.title || null, sectionIds: w.sectionIds })) })}>
          {saveWeeks.isSuccess ? "已保存" : "保存每周安排"}
        </Button>
      </section>
    </div>
  );
}
