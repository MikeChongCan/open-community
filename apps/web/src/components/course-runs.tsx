import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Bot, CalendarDays, FileText, PlayCircle, Users, Video } from "lucide-react";
import { useState } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { addDays, deviceTimeZone, today, viewerTimeZone, zonedInstant } from "@terminus/client";
import { Field } from "@/components/ui/field";
import { EventDateBlock } from "@/components/events";
import { inputClass } from "@/components/post-dialogs";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { ADMISSION_LABELS, PHASE_LABELS, RUN_STATUS_LABELS, runDates, seatsText, type RunDetail, type RunEvent, type RunSummary } from "@/lib/course-runs";
import { COMMON_TIME_ZONES, eventWhen, fromWallInput, toWallInput } from "@/lib/events";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const phaseTone = { upcoming: "neutral", active: "success", ended: "neutral" } as const;

export function PhaseBadge({ phase }: { phase: RunSummary["phase"] }) {
  return <Badge tone={phaseTone[phase]}>{PHASE_LABELS[phase]}</Badge>;
}

/**
 * The runs (cohorts) on a course page (Maven): dates, admission, seats left and the viewer's place. A course without any
 * shows nothing; those who manage runs start one from the page's Manage menu (`CreateRunDialog`).
 */
export function CourseRuns({ courseId }: { courseId: string }) {
  const { t } = useLingui();
  const runs = useQuery({ ...orpc.courseRuns.list.queryOptions({ input: { courseId } }), retry: false });
  if (!runs.data?.items.length) return null;
  return (
    <section className="space-y-2" aria-label={t`Cohorts`}>
      <h2 className="font-sans font-semibold text-h2">
        <Trans>Cohorts</Trans>
      </h2>
      <ul className="space-y-2">
        {runs.data.items.map((r) => (
          <li key={r.id}>
            <Link to="/runs/$runId" params={{ runId: r.id }} className="flex items-center gap-3 rounded-xl border bg-card p-4 hover:bg-muted">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Users className="size-5" />
              </span>
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  {r.title} <PhaseBadge phase={r.phase} />
                </p>
                <p className="text-meta text-muted-foreground">
                  {runDates(r)} · <Plural value={r.weekCount} one="# week" other="# weeks" /> · {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
                </p>
              </div>
              {r.viewer.status && <Badge tone={r.viewer.status === "enrolled" ? "success" : "neutral"}>{RUN_STATUS_LABELS[r.viewer.status]}</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A new run: title, dates in a time zone, admission, capacity, refund policy text. */
export function CreateRunDialog({ courseId, onOpenChange }: { courseId: string; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [timezone, setTimezone] = useState(() => viewerTimeZone());
  // A week from today at 09:00.
  const start = zonedInstant(addDays(today(timezone), 7), 9, 0, timezone);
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
  const zones = [...new Set([viewerTimeZone(), deviceTimeZone() ?? "UTC", ...COMMON_TIME_ZONES])];
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`New cohort`}
      description={t`Weeks are laid out from the start and end dates (one section per week), and the cohort gets its own discussion and events spaces.`} className="w-[34rem]">
      <Field label={t`Cohort name`}>
        <input className={inputClass} placeholder={t`Cohort name, e.g. Fall 2026`} value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Starts</Trans>
          </span>
          <input type="datetime-local" className={inputClass} value={starts} onChange={(e) => setStarts(e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Ends</Trans>
          </span>
          <input type="datetime-local" className={inputClass} value={ends} onChange={(e) => setEnds(e.target.value)} />
        </label>
      </div>
      <label className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Time zone</Trans>
        </span>
        <select className={inputClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {zones.map((z) => (
            <option key={z}>{z}</option>
          ))}
        </select>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Admission</Trans>
          </span>
          <select className={inputClass} value={admission} onChange={(e) => setAdmission(e.target.value as RunSummary["admission"])}>
            {Object.entries(ADMISSION_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Seats (waitlist opens when full)</Trans>
          </span>
          <input type="number" min={1} className={inputClass} placeholder={t`No limit`} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        </label>
      </div>
      <label className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Refund policy (display only; not enforced automatically until payments launch)</Trans>
        </span>
        <textarea className={inputClass} rows={2} placeholder={t`e.g. Full refund within two weeks of the start`} value={refund} onChange={(e) => setRefund(e.target.value)} />
      </label>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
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
          <Trans>Create</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * An event in a run's timeline: before it ends, "Join" opens the meeting link (for people going; others RSVP on the
 * event page); after it ends, "Watch replay" opens the recording. The recap an agent posted links to the discussion.
 */
export function RunEventCard({ event: e, run }: { event: RunEvent; run: RunDetail }) {
  const { t } = useLingui();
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
          {e.status !== "published" && <> · {t`Draft`}</>}
          {e.viewer.rsvp === "going" && <> · {t`Registered`}</>}
        </p>
        {e.recap && (
          <Link to="/spaces/$spaceId" params={{ spaceId: e.recap.spaceId }} className="inline-flex items-center gap-1 text-meta text-accent-foreground hover:underline">
            <FileText className="size-3.5 shrink-0" /> <Trans>Event recap</Trans>
          </Link>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {run.teaches && (
          <select
            aria-label={t`Attach to week`}
            className="rounded-lg border border-input bg-transparent px-1.5 py-1 text-meta"
            value={e.weekAttached ? (run.weeks.find((w) => w.number === e.weekNumber)?.id ?? "") : ""}
            onChange={(ev) => attach.mutate({ runId: run.id, eventId: e.id, weekId: ev.target.value || null })}
          >
            <option value="">{t`By date`}</option>
            {run.weeks
              .filter((w) => w.id)
              .map((w) => (
                <option key={w.id} value={w.id!}>
                  {t`Week ${w.number}`}
                </option>
              ))}
          </select>
        )}
        {e.ended ? (
          e.recordingUrl ? (
            <a href={e.recordingUrl} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm" })}>
              <PlayCircle className="size-4" /> <Trans>Watch replay</Trans>
            </a>
          ) : (
            <span className="text-meta text-muted-foreground">
              <Trans>Replay being processed</Trans>
            </span>
          )
        ) : e.location.url ? (
          <a href={e.location.url} target="_blank" rel="noreferrer" className={buttonVariants({ size: "sm" })}>
            <Video className="size-4" /> <Trans>Join</Trans>
          </a>
        ) : (
          <Link to="/events/$eventId" params={{ eventId: e.id }} className={buttonVariants({ variant: "outline", size: "sm" })}>
            <CalendarDays className="size-4" /> {e.viewer.invited && !e.viewer.rsvp ? t`Respond to invite` : t`View`}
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
        <span className="text-meta text-muted-foreground">{hint}</span>
      </p>
      {children}
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}
