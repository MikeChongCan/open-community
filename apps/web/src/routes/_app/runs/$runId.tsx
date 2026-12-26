import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, BookOpen, CalendarPlus, MessagesSquare, Plus, Rss } from "lucide-react";
import { useState } from "react";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate, viewerTimeZone } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { AgentNoteCard, PhaseBadge, RunEventCard } from "@/components/course-runs";
import { EventFormDialog } from "@/components/events";
import { AgentBadge } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { RestrictedAction } from "@/components/restricted-action";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc, isMissing } from "@/lib/api";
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
import { COMMON_TIME_ZONES, fromWallInput, toWallInput } from "@/lib/events";
import { cn } from "@/lib/utils";
import { PageSkeleton, QueryState, EmptyState } from "@/components/ui/states";
import { selectedClass } from "@/components/ui/selected";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/runs/$runId")({ component: RunPage });

type Tab = "timeline" | "reflections" | "members" | "results" | "settings";

/**
 * A run (cohort) page, design v0.4 "week -> module" timeline: each week's modules and events ("Join" before, "Watch replay" after),
 * enroll / apply / waitlist, the calendar subscription and the discussion space. Those who teach also manage the
 * roster (applications, waitlist, bulk seats), read reflections and survey results, and edit the run.
 */
function RunPage() {
  const { t } = useLingui();
  const { runId } = Route.useParams();
  const run = useQuery({ ...orpc.courseRuns.get.queryOptions({ input: { runId } }), retry: false });
  const [tab, setTab] = useState<Tab>("timeline");

  if (isMissing(run.error)) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">
          <Trans>Cohort not found</Trans>
        </h1>
        <p className="text-sm text-muted-foreground">
          <Trans>The link may have expired, or you don't have access.</Trans>
        </p>
        <Link to="/courses" className="text-sm text-accent-foreground hover:underline">
          <Trans>Back to the course catalog</Trans>
        </Link>
      </div>
    );
  }
  if (!run.data) return <QueryState query={run} skeleton={<PageSkeleton />} />;
  const r = run.data;
  const student = r.viewer.status === "enrolled" && r.viewer.role === "student";
  const tabs: [Tab, string][] = [
    ["timeline", t`Weekly schedule`],
    ...(student ? ([["reflections", t`My reflections`]] as [Tab, string][]) : []),
    ...(r.teaches
      ? ([
          ["members", t`Students and applications`],
          ["results", t`Reflections and surveys`],
        ] as [Tab, string][])
      : []),
    ...(r.canManage ? ([["settings", t`Cohort settings`]] as [Tab, string][]) : []),
  ];

  return (
    <div className="space-y-6">
      <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {r.courseEmoji} {r.courseName}
      </Link>
      <header className="space-y-2">
        <h1 className="flex flex-wrap items-center gap-2 font-sans font-semibold text-title">
          {r.title} <PhaseBadge phase={r.phase} />
        </h1>
        <p className="text-sm text-muted-foreground">
          {runDates(r)} ({r.timezone}) · <Plural value={r.weekCount} one="# week" other="# weeks" /> · {ADMISSION_LABELS[r.admission]} · {seatsText(r)}
        </p>
        <RunActions run={r} />
        {r.refundPolicy && (
          <p className="rounded-xl bg-muted px-4 py-2 text-sm whitespace-pre-line text-muted-foreground">
            <span className="font-medium text-foreground">
              <Trans>Refund policy:</Trans>{" "}
            </span>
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
              className={`rounded-md px-2.5 py-1 ${tab === v ? selectedClass : "text-muted-foreground hover:bg-muted"}`}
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
  const { t } = useLingui();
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
          <Link to="/spaces/$spaceId" params={{ spaceId: r.spaceId }} className={buttonVariants()}>
            <MessagesSquare className="size-4 shrink-0" /> <Trans>Cohort discussion</Trans>
          </Link>
        )}
        <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className={buttonVariants({ variant: "outline" })}>
          <BookOpen className="size-4 shrink-0" /> <Trans>Course content</Trans>
        </Link>
        {r.calendarFeedPath && (
          <Button variant="outline" onClick={() => setFeedOpen(true)}>
            <Rss /> <Trans>Subscribe to cohort calendar</Trans>
          </Button>
        )}
        {r.viewer.status === "enrolled" && r.viewer.role === "student" && (
          <Button variant="ghost" disabled={leave.isPending} onClick={async () => (await askToConfirm({ title: t`Leave this cohort?`, description: t`You'll leave the discussion and your event invitations will be withdrawn.`, action: t`Leave cohort` })) && leave.mutate({ runId: r.id })}>
            <Trans>Leave this cohort</Trans>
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
        title={gate.code === "applied" ? t`Application submitted` : t`You're on the waitlist`}
        reason={gate.reason}
        blocked={t`Join this cohort`}
        action={{ label: gate.code === "applied" ? t`Withdraw application` : t`Leave waitlist`, onClick: () => leave.mutate({ runId: r.id }), disabled: leave.isPending }}
      />
    );
  }
  if (gate) {
    return (
      <RestrictedAction title={gate.code === "ended" ? t`This cohort has ended` : gate.code === "invite_only" ? t`This cohort is invite-only` : t`Enrollment isn't available right now`} reason={gate.reason} blocked={t`Enroll`}>
        {r.application?.status === "rejected" && (
          <p className="text-sm text-muted-foreground">{r.application.reviewNote ? t`Your application was not approved: ${r.application.reviewNote}` : t`Your application was not approved.`}</p>
        )}
      </RestrictedAction>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {r.admission === "application" ? (
          <Button onClick={() => setApplying(true)}>
            <Trans>Apply to join this cohort</Trans>
          </Button>
        ) : (
          <Button disabled={enroll.isPending} onClick={() => enroll.mutate({ runId: r.id })}>
            {r.full ? t`Join the waitlist` : t`Enroll in this cohort`}
          </Button>
        )}
        <span className="min-w-0 text-sm text-muted-foreground">
          {r.full ? t`The cohort is full. When someone leaves, people on the waitlist are enrolled in order.` : t`Once you join, you'll be invited to every event in this cohort and added to its discussion.`}
        </span>
      </div>
      {r.application?.status === "rejected" && (
        <p className="text-sm text-muted-foreground">
          {r.application.reviewNote ? t`Your last application was not approved: ${r.application.reviewNote}. You can apply again.` : t`Your last application was not approved. You can apply again.`}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      {applying && <ApplyDialog run={r} onOpenChange={setApplying} />}
    </div>
  );
}

function FeedDialog({ path, onOpenChange }: { path: string; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const url = `${window.location.origin}${path}`;
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Subscribe to cohort calendar`} description={t`Add this link to Google Calendar, Apple Calendar or Outlook, and changes to this cohort's events sync automatically. The link is yours alone, so please don't share it.`}>
      <input aria-label={t`Calendar link`} readOnly className={inputClass} value={url} onFocus={(e) => e.target.select()} />
      <div className="flex flex-wrap justify-end gap-2">
        <a className="inline-flex h-9 items-center rounded-md px-3 text-sm text-accent-foreground hover:bg-muted" href={url.replace(/^https?:/, "webcal:")}>
          <Trans>Open in calendar app</Trans>
        </a>
        <Button
          onClick={() => {
            navigator.clipboard?.writeText(url);
            setCopied(true);
          }}
        >
          {copied ? t`Copied` : t`Copy link`}
        </Button>
      </div>
    </Dialog>
  );
}

function ApplyDialog({ run: r, onOpenChange }: { run: RunDetail; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const apply = useMutation(orpc.courseRuns.apply.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), onOpenChange(false)) }));
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Apply to join this cohort`} description={t`Once an instructor approves you, you'll get a notification and be added to the discussion and all events automatically.`}>
      {r.applicationQuestions.map((q) => (
        <label key={q.id} className="block space-y-1 text-sm">
          <span>
            {q.prompt}
            {!q.required && (
                  <span className="text-muted-foreground">
                    {" "}
                    <Trans>(optional)</Trans>
                  </span>
                )}
          </span>
          <textarea className={inputClass} rows={2} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
        </label>
      ))}
      {r.applicationQuestions.length === 0 && <p className="text-sm text-muted-foreground">
          <Trans>This cohort has no questions. Just submit.</Trans>
        </p>}
      {apply.error && <p className="text-sm text-destructive">{apply.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button disabled={apply.isPending} onClick={() => apply.mutate({ runId: r.id, answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })) })}>
          <Trans>Submit application</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

// --- Timeline ------------------------------------------------------------------------------------

/** Week by week: the modules (course sections) to study and the events, live or as replays. */
function Timeline({ run: r }: { run: RunDetail }) {
  const { t } = useLingui();
  const [adding, setAdding] = useState(false);
  const now = Date.now();
  return (
    <div className="space-y-4">
      {r.teaches && r.eventSpaceId && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
          <span className="min-w-0 flex-1 text-muted-foreground">
            <Trans>Once an event is published, every student in this cohort (including those who join later) is invited. After the event, add the replay link on the event page and "Watch replay" shows up here.</Trans>
          </span>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <CalendarPlus /> <Trans>Add event</Trans>
          </Button>
        </div>
      )}
      {r.outside.filter((e) => e.weekNumber === 0).length > 0 && <WeekBlock title={t`Before the cohort starts`} events={r.outside.filter((e) => e.weekNumber === 0)} run={r} />}
      {r.weeks.map((w) => {
        const current = now >= w.startsAt.getTime() && now < w.endsAt.getTime();
        return (
          <section key={w.number} className={cn("space-y-3 rounded-xl border p-4", current && "border-primary/40")} aria-label={t`Week ${w.number}`}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-sans font-semibold text-h2">
                <Trans>Week {w.number}</Trans>
                {w.title && ` · ${w.title}`}
              </h2>
              <span className="text-meta text-muted-foreground">
                {weekDates(w)}
                {current && ` · ${t`This week`}`}
              </span>
            </div>
            {w.description && <p className="text-sm whitespace-pre-line text-muted-foreground">{w.description}</p>}
            {w.sections.length > 0 && (
              <ul className="space-y-1">
                {w.sections.map((s) => (
                  <li key={s.id}>
                    <Link to="/courses/$courseId" params={{ courseId: r.courseId }} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted">
                      <BookOpen className="size-4 shrink-0 text-muted-foreground" /> {s.title}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {w.events.map((e) => (
              <RunEventCard key={e.id} event={e} run={r} />
            ))}
            {w.sections.length === 0 && w.events.length === 0 && <p className="text-sm text-muted-foreground">
                <Trans>Nothing scheduled for this week yet.</Trans>
              </p>}
          </section>
        );
      })}
      {r.outside.filter((e) => e.weekNumber > 0).length > 0 && <WeekBlock title={t`After the cohort ends`} events={r.outside.filter((e) => e.weekNumber > 0)} run={r} />}
      {adding && r.eventSpaceId && <EventFormDialog open onOpenChange={setAdding} spaceId={r.eventSpaceId} />}
    </div>
  );
}

function WeekBlock({ title, events, run }: { title: string; events: RunDetail["outside"]; run: RunDetail }) {
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <h2 className="font-sans font-semibold text-h2">{title}</h2>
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
      <p className="text-sm text-muted-foreground">
        <Trans>Only you and this cohort's instructors and TAs can see your reflections. You can write your goals anytime; the midpoint reflection opens halfway through, and the final summary and survey open in the last week.</Trans>
      </p>
      {r.forms.map((f) => (
        <FormCard key={f.kind} runId={r.id} form={f} />
      ))}
    </div>
  );
}

function FormCard({ runId, form: f }: { runId: string; form: RunForm }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const initial = Object.fromEntries((f.response?.answers ?? []).map((a) => [a.questionId, a.answer]));
  const [answers, setAnswers] = useState<Record<string, string>>(initial);
  const [editing, setEditing] = useState(!f.response);
  const save = useMutation(orpc.courseRuns.respond.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), setEditing(false)) }));
  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-sans font-semibold text-h2">{FORM_LABELS[f.kind]}</h2>
        {f.response && (
          <span className="shrink-0 text-meta text-success">
            <Trans>Submitted</Trans>
          </span>
        )}
      </div>
      {!f.open ? (
        <p className="text-sm text-muted-foreground">{f.opensAt ? t`Opens ${formatDate(f.opensAt, { month: "long", day: "numeric" })}` : t`Not open yet`}</p>
      ) : editing ? (
        <>
          {f.questions.map((q) => (
            <div key={q.id} className="space-y-1 text-sm">
              <p id={`survey-${q.id}`}>
                {q.prompt}
                {!q.required && (
                  <span className="text-muted-foreground">
                    {" "}
                    <Trans>(optional)</Trans>
                  </span>
                )}
              </p>
              {q.kind === "rating" ? (
                <div className="flex gap-1" role="radiogroup" aria-label={q.prompt}>
                  {[1, 2, 3, 4, 5].map((v) => (
                    <button
                      key={v}
                      type="button"
                      role="radio"
                      aria-checked={answers[q.id] === String(v)}
                      className={cn("size-9 rounded-md border text-sm", answers[q.id] === String(v) ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
                      onClick={() => setAnswers({ ...answers, [q.id]: String(v) })}
                    >
                      {v}
                    </button>
                  ))}
                </div>
              ) : (
                <textarea aria-labelledby={`survey-${q.id}`} className={inputClass} rows={3} value={answers[q.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
              )}
            </div>
          ))}
          {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
          <div className="flex gap-2">
            <Button disabled={save.isPending} onClick={() => save.mutate({ runId, kind: f.kind, answers: Object.entries(answers).map(([questionId, answer]) => ({ questionId, answer })) })}>
              <Trans>Submit</Trans>
            </Button>
            {f.response && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                <Trans>Cancel</Trans>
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
            <Trans>Edit</Trans>
          </Button>
        </>
      )}
    </section>
  );
}

// --- Roster, applications, seats (those who teach) ------------------------------------------------

const MEMBER_FILTERS = [
  ["applied", msg`Pending applications`],
  ["enrolled", msg`Enrolled`],
  ["waitlisted", msg`Waitlist`],
  ["rejected", msg`Not approved`],
] as const;

function Members({ run: r }: { run: RunDetail }) {
  const { t } = useLingui();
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
              className={`rounded-md px-2.5 py-1 ${status === v ? selectedClass : "text-muted-foreground hover:bg-muted"}`}
              onClick={() => setStatus(v)}
            >
              {t(label)}
            </button>
          ))}
        </div>
        {r.canManage && (
          <Button size="sm" variant="outline" onClick={() => setSeating(true)}>
            <Plus /> <Trans>Add seats in bulk</Trans>
          </Button>
        )}
      </div>
      {status === "waitlisted" && (
        <p className="text-sm text-muted-foreground">
          <Trans>Listed in the order people joined the waitlist. They're enrolled automatically when a student leaves or seats are added.</Trans>
        </p>
      )}
      <ul className="space-y-2">
        {members.data?.items.map((m) => (
          <li key={m.actor.id}>
            <MemberRow run={r} member={m} />
          </li>
        ))}
      </ul>
      {!members.data && <QueryState compact query={members} />}
      {members.data?.items.length === 0 && <EmptyState compact title={t`No one here yet`} noAction="Seats are added with the button above" />}
      {seating && <SeatsDialog run={r} onOpenChange={setSeating} />}
    </div>
  );
}

function MemberRow({ run: r, member: m }: { run: RunDetail; member: RunMember }) {
  const { t } = useLingui();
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
        <span className="text-meta text-muted-foreground">
          {m.role !== "student" ? (m.role === "instructor" ? t`Instructor` : t`TA`) : RUN_SOURCE_LABELS[m.source]} · {RUN_STATUS_LABELS[m.status]}
        </span>
        <span className="flex-1" />
        {r.canManage && (m.status === "enrolled" || m.status === "waitlisted") && (
          <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={async () => (await askToConfirm({ title: t`Remove ${m.actor.displayName} from this cohort?`, description: t`Their event invitations will be withdrawn too.`, action: t`Remove from cohort` })) && remove.mutate({ runId: r.id, actorId: m.actor.id })}>
            <Trans>Remove</Trans>
          </Button>
        )}
      </div>
      {m.answers.length > 0 && (
        <dl className="space-y-1 rounded-lg bg-muted/50 p-2 text-sm">
          {m.answers.map((a) => (
            <div key={a.questionId}>
              <dt className="text-meta text-muted-foreground">{a.prompt}</dt>
              <dd className="whitespace-pre-line">{a.answer}</dd>
            </div>
          ))}
        </dl>
      )}
      {m.status === "applied" && m.suggestion && (
        <AgentNoteCard by={m.suggestion.by?.displayName ?? "Agent"} label={m.suggestion.verdict === "approve" ? t`Suggests approving` : t`Suggests rejecting`} hint={t`Just a suggestion, it's your call`}>
          <p className="text-sm">{m.suggestion.reason}</p>
        </AgentNoteCard>
      )}
      {m.status === "applied" && r.canManage && (
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label={t`Note to the applicant`} className={cn(inputClass, "max-w-xs py-1.5")} placeholder={t`Note to the applicant (optional)`} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ runId: r.id, actorId: m.actor.id, decision: "approve", note: note || null })}>
            <Trans>Approve</Trans>
          </Button>
          <Button size="sm" variant="outline" disabled={review.isPending} onClick={() => review.mutate({ runId: r.id, actorId: m.actor.id, decision: "reject", note: note || null })}>
            <Trans>Reject</Trans>
          </Button>
        </div>
      )}
      {(review.error ?? remove.error) && <p className="text-sm text-destructive">{(review.error ?? remove.error)!.message}</p>}
    </div>
  );
}

/** Bulk seats (company runs): paste emails or upload a CSV; new emails become invited members who get an email. */
function SeatsDialog({ run: r, onOpenChange }: { run: RunDetail; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [text, setText] = useState("");
  const seats = useMutation(orpc.courseRuns.addSeats.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const invitees = parseSeats(text);
  const reasons = {
    invalid: t`Invalid email`,
    duplicate: t`Duplicate`,
    inactive: t`Account unavailable`,
    already_enrolled: t`Already in this cohort`,
    other_run: t`Already in another cohort`,
  };
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Add seats in bulk`}
      description={t`One per line: an email, or "name,email". Existing members join this cohort right away; new emails become invited members who claim their seat by signing in with that email (only community admins can invite new members).`}
      className="w-[34rem] max-w-full">
      <textarea aria-label={t`Email addresses and names`} className={inputClass} rows={8} placeholder={"zhang@company.com\nLi Lei,li@company.com"} value={text} onChange={(e) => setText(e.target.value)} />
      <label className="text-sm text-muted-foreground">
        <Trans>Or upload a CSV:</Trans>
        <input type="file" accept=".csv,text/csv,text/plain" className="ml-2 text-sm" onChange={async (e) => setText((await e.target.files?.[0]?.text()) ?? text)} />
      </label>
      {seats.data && (
        <div className="space-y-1 rounded-xl bg-muted p-3 text-sm">
          <p>
            <Trans>
              Enrolled <Plural value={seats.data.enrolled.length} one="# member" other="# members" />, invited{" "}
              <Plural value={seats.data.invited.length} one="# new email" other="# new emails" />.
            </Trans>
          </p>
          {seats.data.skipped.map((x) => (
            <p key={x.email} className="text-muted-foreground">
              {t`Skipped ${x.email}: ${reasons[x.reason]}`}
            </p>
          ))}
          {seats.data.undelivered.length > 0 && <p className="text-destructive">{t`Emails couldn't be sent to: ${seats.data.undelivered.join(", ")}`}</p>}
        </div>
      )}
      {seats.error && <p className="text-sm text-destructive">{seats.error.message}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="min-w-0 flex-1 text-meta text-muted-foreground">
          <Plural value={invitees.length} one="# email" other="# emails" />
          {r.seatsLeft !== null && ` · ${t`${r.seatsLeft} seats left`}`}
        </span>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Done</Trans>
        </Button>
        <Button disabled={!invitees.length || seats.isPending} onClick={() => seats.mutate({ runId: r.id, invitees })}>
          <Trans>Add seats</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

// --- Reflections and survey results (those who teach) ---------------------------------------------

function Results({ run: r }: { run: RunDetail }) {
  const { t } = useLingui();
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
          label={s.status === "kept" ? t`Saved reflection summary` : t`Reflection summary`}
          hint={t`Compiled by the Agent, hidden from students`}
          actions={
            s.status === "suggested" && (
              <>
                <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ runId: r.id, suggestionId: s.id, decision: "keep" })}>
                  <Trans>Keep</Trans>
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => decide.mutate({ runId: r.id, suggestionId: s.id, decision: "dismiss" })}>
                  <Trans>Dismiss</Trans>
                </Button>
              </>
            )
          }
        >
          <p className="text-sm whitespace-pre-line">{s.body}</p>
        </AgentNoteCard>
      ))}
      {d.forms.map((f) => (
        <section key={f.kind} className="space-y-3 rounded-xl border p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-sans font-semibold text-h2">{FORM_LABELS[f.kind]}</h2>
            <span className="text-sm text-muted-foreground">
              {t`${f.responses} / ${d.students} students submitted`}
            </span>
          </div>
          {f.questions.map((q) => (
            <div key={q.id} className="space-y-1.5">
              <p className="text-sm font-medium">{q.prompt}</p>
              {q.kind === "rating" ? (
                <div className="space-y-1">
                  <p className="text-sm text-muted-foreground">
                    {t`Average ${q.average ?? "–"}`} · <Plural value={q.answered} one="# response" other="# responses" />
                  </p>
                  <div className="flex items-end gap-1" role="group" aria-label={t`Rating distribution`}>
                    {q.distribution!.map((count, i) => {
                      const max = Math.max(1, ...q.distribution!);
                      return (
                        <div key={i} className="flex w-8 flex-col items-center gap-0.5 text-meta text-muted-foreground">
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
                        <span className="text-muted-foreground">{t`${a.actor.displayName}:`} </span>
                        {a.answer}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <Trans>No answers yet.</Trans>
                </p>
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
  const { t } = useLingui();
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
  const zones = [...new Set([r.timezone, viewerTimeZone(), ...COMMON_TIME_ZONES])];
  const sections = course.data?.sections ?? [];
  const toggleSection = (n: number, id: string) =>
    setWeeks(weeks.map((w) => (w.number === n ? { ...w, sectionIds: w.sectionIds.includes(id) ? w.sectionIds.filter((x) => x !== id) : [...w.sectionIds, id] } : w)));
  const label = "space-y-1 text-sm";
  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-sans font-semibold text-h2">
          <Trans>Basic info</Trans>
        </h2>
        <input className={inputClass} value={form.title} onChange={(e) => set({ title: e.target.value })} aria-label={t`Cohort name`} />
        <div className="grid gap-3 sm:grid-cols-3">
          <label className={label}>
            <span className="text-muted-foreground">
              <Trans>Starts</Trans>
            </span>
            <input type="datetime-local" className={inputClass} value={form.starts} onChange={(e) => set({ starts: e.target.value })} />
          </label>
          <label className={label}>
            <span className="text-muted-foreground">
              <Trans>Ends</Trans>
            </span>
            <input type="datetime-local" className={inputClass} value={form.ends} onChange={(e) => set({ ends: e.target.value })} />
          </label>
          <label className={label}>
            <span className="text-muted-foreground">
              <Trans>Time zone</Trans>
            </span>
            <select className={inputClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className={label}>
            <span className="text-muted-foreground">
              <Trans>Admission</Trans>
            </span>
            <select className={inputClass} value={form.admission} onChange={(e) => set({ admission: e.target.value as RunDetail["admission"] })}>
              {Object.entries(ADMISSION_LABELS).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            <span className="text-muted-foreground">
              <Trans>Seats (adding seats enrolls people from the waitlist automatically)</Trans>
            </span>
            <input type="number" min={1} className={inputClass} placeholder={t`Unlimited`} value={form.capacity} onChange={(e) => set({ capacity: e.target.value })} />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.enrollmentOpen} onChange={(e) => set({ enrollmentOpen: e.target.checked })} /> <Trans>Open for enrollment / applications</Trans>
        </label>
        {form.admission === "application" && (
          <label className={cn(label, "block")}>
            <span className="text-muted-foreground">
              <Trans>Application questions (one per line)</Trans>
            </span>
            <textarea className={inputClass} rows={3} value={form.questions} onChange={(e) => set({ questions: e.target.value })} />
          </label>
        )}
        <label className={cn(label, "block")}>
          <span className="text-muted-foreground">
            <Trans>Refund policy (display only; not enforced automatically until paid features launch)</Trans>
          </span>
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
          {update.isSuccess ? t`Saved` : t`Save`}
        </Button>
      </section>

      <section className="space-y-3 rounded-xl border p-4">
        <h2 className="font-sans font-semibold text-h2">
          <Trans>Weekly schedule</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Give each week a theme and check the sections to study that week. Set drip to "From the cohort start date" in the course settings and sections unlock based on the start date.</Trans>
        </p>
        {weeks.map((w) => (
          <div key={w.number} className="space-y-2 rounded-xl border p-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-sm font-medium">
                <Trans>Week {w.number}</Trans>
              </span>
              <input aria-label={t`Week theme`} className={cn(inputClass, "py-1.5")} placeholder={t`Week theme (optional)`} value={w.title} onChange={(e) => setWeeks(weeks.map((x) => (x.number === w.number ? { ...x, title: e.target.value } : x)))} />
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {sections.map((s) => (
                <label key={s.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={w.sectionIds.includes(s.id)} onChange={() => toggleSection(w.number, s.id)} /> {s.title}
                </label>
              ))}
              {sections.length === 0 && <span className="text-sm text-muted-foreground">
                  <Trans>The course has no sections yet.</Trans>
                </span>}
            </div>
          </div>
        ))}
        {saveWeeks.error && <p className="text-sm text-destructive">{saveWeeks.error.message}</p>}
        <Button disabled={saveWeeks.isPending} onClick={() => saveWeeks.mutate({ runId: r.id, weeks: weeks.map((w) => ({ number: w.number, title: w.title || null, sectionIds: w.sectionIds })) })}>
          {saveWeeks.isSuccess ? t`Saved` : t`Save weekly schedule`}
        </Button>
      </section>
    </div>
  );
}
