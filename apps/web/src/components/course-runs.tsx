import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, CalendarDays, FileText, PlayCircle, Plus, Users, Video } from "lucide-react";
import { useState } from "react";
import { EventDateBlock } from "@/components/events";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { ADMISSION_LABELS, PHASE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, type RunDetail, type RunEvent, type RunSummary } from "@/lib/course-runs";
import { browserTimeZone, COMMON_TIME_ZONES, eventWhen, fromWallInput, toWallInput } from "@/lib/events";
import { cn } from "@/lib/utils";

const phaseClass = { upcoming: "bg-accent text-accent-foreground", active: "bg-success/10 text-success", ended: "bg-muted text-muted-foreground" } as const;

export function PhaseBadge({ phase }: { phase: RunSummary["phase"] }) {
  return <span className={cn("rounded-md px-2 py-0.5 text-xs font-medium", phaseClass[phase])}>{PHASE_LABELS[phase]}</span>;
}

/**
 * The runs (cohorts) on a course page (Maven): dates, admission, seats left and the viewer's place; instructors and
 * admins create new ones here.
 */
export function CourseRuns({ courseId }: { courseId: string }) {
  const runs = useQuery({ ...orpc.courseRuns.list.queryOptions({ input: { courseId } }), retry: false });
  const [creating, setCreating] = useState(false);
  if (!runs.data || (runs.data.items.length === 0 && !runs.data.canManage)) return null;
  return (
    <section className="space-y-2" aria-label="期次">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-h2">期次</h2>
        {runs.data.canManage && (
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <Plus /> 新建期次
          </Button>
        )}
      </div>
      {runs.data.items.length === 0 && <p className="text-sm text-muted-foreground">还没有期次。新建一期，设定开课和结课日期，系统会按周排好章节，并为这一期建好讨论区和活动空间。</p>}
      <ul className="space-y-2">
        {runs.data.items.map((r) => (
          <li key={r.id}>
            <Link to="/runs/$runId" params={{ runId: r.id }} className="flex items-center gap-3 rounded-2xl border p-4 hover:bg-muted">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                <Users className="size-5" />
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {r.title} <PhaseBadge phase={r.phase} />
                </p>
                <p className="text-meta text-muted-foreground">
                  {runDates(r)} · {r.weekCount} 周 · {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
                </p>
              </div>
              {r.viewer.status && <span className={cn("shrink-0 rounded-md px-2 py-1 text-xs font-medium", r.viewer.status === "enrolled" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>{RUN_STATUS_LABELS[r.viewer.status]}</span>}
            </Link>
          </li>
        ))}
      </ul>
      {creating && <CreateRunDialog courseId={courseId} onOpenChange={setCreating} />}
    </section>
  );
}

/** A new run: title, dates in a time zone, admission, capacity, refund policy text. */
function CreateRunDialog({ courseId, onOpenChange }: { courseId: string; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [timezone, setTimezone] = useState(browserTimeZone());
  const start = new Date();
  start.setDate(start.getDate() + 7);
  start.setHours(9, 0, 0, 0);
  const [title, setTitle] = useState("");
  const [starts, setStarts] = useState(toWallInput(start, timezone));
  const [ends, setEnds] = useState(toWallInput(new Date(start.getTime() + 28 * 86_400_000), timezone));
  const [admission, setAdmission] = useState<RunSummary["admission"]>("open");
  const [capacity, setCapacity] = useState("");
  const [refund, setRefund] = useState("");
  const create = useMutation(
    orpc.courseRuns.create.mutationOptions({
      onSuccess: (r) => {
        queryClient.invalidateQueries();
        navigate({ to: "/runs/$runId", params: { runId: r.id } });
      },
    }),
  );
  const zones = [...new Set([browserTimeZone(), ...COMMON_TIME_ZONES])];
  return (
    <Dialog open onOpenChange={onOpenChange} title="新建期次" description="按开课和结课日期自动排好周次（每周一个章节），并建好这一期专属的讨论区和活动空间。" className="w-[34rem]">
      <input className={inputClass} placeholder="期次名称，例如：2026 秋季班" value={title} onChange={(e) => setTitle(e.target.value)} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">开课</span>
          <input type="datetime-local" className={inputClass} value={starts} onChange={(e) => setStarts(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">结课</span>
          <input type="datetime-local" className={inputClass} value={ends} onChange={(e) => setEnds(e.target.value)} />
        </label>
      </div>
      <label className="space-y-1 text-sm">
        <span className="text-muted-foreground">时区</span>
        <select className={inputClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {zones.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">入学方式</span>
          <select className={inputClass} value={admission} onChange={(e) => setAdmission(e.target.value as RunSummary["admission"])}>
            {Object.entries(ADMISSION_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">名额（满员后进入候补）</span>
          <input type="number" min={1} className={inputClass} placeholder="不限" value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>
      <label className="space-y-1 text-sm">
        <span className="text-muted-foreground">退款政策（仅展示；付费功能上线前不会自动执行）</span>
        <textarea className={inputClass} rows={2} placeholder="例如：开课后两周内可全额退款" value={refund} onChange={(e) => setRefund(e.target.value)} />
      </label>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button
          disabled={!title.trim() || create.isPending}
          onClick={() =>
            create.mutate({
              courseId,
              title,
              startsAt: fromWallInput(starts, timezone).toISOString(),
              endsAt: fromWallInput(ends, timezone).toISOString(),
              timezone,
              admission,
              capacity: capacity ? Number(capacity) : null,
              refundPolicy: refund.trim() || null,
            })
          }
        >
          创建
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * An event in a run's timeline: before it ends, "加入" opens the meeting link (for people going; others RSVP on the
 * event page); after it ends, "看回放" opens the recording. The recap an agent posted links to the discussion.
 */
export function RunEventCard({ event: e, run }: { event: RunEvent; run: RunDetail }) {
  const queryClient = useQueryClient();
  const attach = useMutation(orpc.courseRuns.attachEvent.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  return (
    <div className={cn("flex flex-wrap items-center gap-3 rounded-xl border p-3", e.ended && "bg-muted/40")}>
      <EventDateBlock event={e} className="w-12" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <Link to="/events/$eventId" params={{ eventId: e.id }} className="block truncate font-medium hover:underline">
          {e.title}
        </Link>
        <p className="text-meta text-muted-foreground">
          {eventWhen(e)}
          {e.status !== "published" && " · 草稿"}
          {e.viewer.rsvp === "going" && " · 已报名"}
        </p>
        {e.recap && (
          <Link to="/spaces/$spaceId" params={{ spaceId: e.recap.spaceId }} className="inline-flex items-center gap-1 text-meta text-accent-foreground hover:underline">
            <FileText className="size-3.5" /> 活动纪要
          </Link>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {run.teaches && (
          <select
            aria-label="挂到周"
            className="rounded-md border border-input bg-transparent px-1.5 py-1 text-xs"
            value={e.weekAttached ? (run.weeks.find((w) => w.number === e.weekNumber)?.id ?? "") : ""}
            onChange={(ev) => attach.mutate({ runId: run.id, eventId: e.id, weekId: ev.target.value || null })}
          >
            <option value="">按日期</option>
            {run.weeks
              .filter((w) => w.id)
              .map((w) => (
                <option key={w.id} value={w.id!}>
                  第 {w.number} 周
                </option>
              ))}
          </select>
        )}
        {e.ended ? (
          e.recordingUrl ? (
            <a href={e.recordingUrl} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
              <PlayCircle className="size-4" /> 看回放
            </a>
          ) : (
            <span className="text-xs text-muted-foreground">回放整理中</span>
          )
        ) : e.location.url ? (
          <a href={e.location.url} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
            <Video className="size-4" /> 加入
          </a>
        ) : (
          <Link to="/events/$eventId" params={{ eventId: e.id }} className="inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm font-medium hover:bg-muted">
            <CalendarDays className="size-4" /> {e.viewer.invited && !e.viewer.rsvp ? "回复邀请" : "查看"}
          </Link>
        )}
      </div>
    </div>
  );
}

/** An agent's note for those who teach (amber: a suggestion a person keeps or dismisses). */
export function AgentNoteCard({ by, label, hint, children, actions }: { by: string; label: string; hint: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-xl border border-agent-border bg-agent-surface p-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <Bot className="size-4 text-agent" />
        <span className="font-medium text-agent">{by}</span>
        <span className="rounded-sm border border-agent-border px-1 text-xs font-medium text-agent">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </p>
      {children}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
