import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Award, ArrowDown, ArrowLeft, ArrowUp, ChevronDown, Clock, Loader2, PlayCircle, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { plural, t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { COURSE_ACCESS_LABELS, COURSE_ROLE_LABELS, courseLockText, formatDate } from "@terminus/client";
import { LevelSelect } from "@/components/levels";
import { LessonStateIcon } from "@/components/course-blocks";
import { CreateRunDialog, CourseRuns } from "@/components/course-runs";
import { CourseProgress } from "@/components/course-progress";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu";
import { AgentBadge } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { ImageUploadField } from "@/components/uploads";
import { inlineLink } from "@/components/public-shell";
import { RestrictedAction } from "@/components/restricted-action";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc, isMissing } from "@/lib/api";
import { planPrice, useBuyCourse, useCommerceEnabled } from "@/lib/commerce";
import { buyLabel, courseOptions, OptionNote, pickOption, PlanOptionPicker } from "@/components/plan-options";
import { formatDuration, SECTION_DRIP_LABELS, type CourseDetail, type LessonSummary } from "@/lib/courses";
import { fromLocalInput, toLocalInput } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { PageSkeleton, QueryState } from "@/components/ui/states";
import { DetailState } from "@/components/detail-state";
import { CoursePriceSection, CourseSalesPageSection } from "@/components/course-sales";
import { Badge } from "@/components/ui/badge";

export const Route = createFileRoute("/_app/courses/$courseId")({ component: CoursePage });

const day = (d: Date) => formatDate(d, { month: "long", day: "numeric" });

/**
 * A course's page, the student's next step first: cover, name, what it is, how far they are, and one button that names the
 * next lesson. What staff do with a course is behind "Manage".
 */
function CoursePage() {
  const { t, i18n } = useLingui();
  const { courseId } = Route.useParams();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId } }), retry: false });
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<CourseDialog>(null);
  const enroll = useMutation(orpc.courses.enroll.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  if (isMissing(course.error)) {
    return (
      <DetailState kind="course">
        <div className="space-y-2 py-16 text-center">
          <h1 className="text-title">
            <Trans>Course not found</Trans>
          </h1>
          <p className="text-sm text-muted-foreground">
            <Trans>The link may have expired, or you don't have access.</Trans>
          </p>
          <Link to="/courses" className="text-sm text-accent-foreground hover:underline max-shell:hidden">
            <Trans>Back to courses</Trans>
          </Link>
        </div>
      </DetailState>
    );
  }
  if (!course.data) return <DetailState kind="course"><QueryState query={course} skeleton={<PageSkeleton />} /></DetailState>;
  const c = course.data;
  const go = (lessonId: string) => navigate({ to: "/lessons/$lessonId", params: { lessonId } });
  const lessons = c.sections.flatMap((s) => s.lessons);
  const firstLesson = lessons.find((l) => !l.lock && l.status === "published");
  const open = c.canView && c.granted;
  // The lesson the button goes to; the outline below marks it.
  const upNext = lessons.find((l) => l.id === c.nextLessonId) ?? (c.enrollment ? undefined : firstLesson);
  const canStart = !c.enrollment && !c.teaches;
  const marked = open && !editing && (c.enrollment || canStart) ? upNext?.id : undefined;
  const title = upNext?.title;
  const nextLabel = c.progress.completed > 0 ? (title ? t`Continue: ${title}` : t`Continue learning`) : title ? t`Start: ${title}` : t`Start learning`;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex min-h-9 items-center gap-2">
        <Link to="/courses" className="mr-auto inline-flex min-h-11 shell:min-h-9 items-center gap-1.5 text-sm text-muted-foreground hover:underline">
          <ArrowLeft className="size-4 shrink-0" /> <Trans>Courses</Trans>
        </Link>
        {editing && (
          <Button size="sm" onClick={() => setEditing(false)}>
            <Trans>Done editing</Trans>
          </Button>
        )}
        <ManageCourse course={c} editing={editing} onEdit={() => setEditing((v) => !v)} onOpen={setDialog} />
      </div>
      <header className="flex flex-col gap-4 md:flex-row md:items-start md:gap-6">
        {c.coverUrl && <img src={c.coverUrl} alt="" className="aspect-video w-full shrink-0 rounded-xl border bg-muted object-contain md:w-80" />}
        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1.5">
            <h1 className="font-sans text-title font-semibold text-balance wrap-anywhere">
              {c.emoji} {c.name}
              {c.purchase?.owned && !c.teaches && <Badge tone="success" className="ml-2 align-middle">{t`Purchased`}</Badge>}
            </h1>
            {c.description && <p className="text-sm whitespace-pre-line text-muted-foreground wrap-anywhere">{c.description}</p>}
            <p className="text-meta text-muted-foreground">
              {[
                // Without the outline there is no count to give.
                c.canView && plural(c.progress.total, { one: "# lesson", other: "# lessons" }),
                c.studentCount > 0 && plural(c.studentCount, { one: "# student", other: "# students" }),
                c.visibility !== "open" && t`Private course`,
                c.settings.sequential && t`Lessons in order`,
                c.role && c.role !== "student" && yourRole(i18n._(COURSE_ROLE_LABELS[c.role])),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          {open && c.enrollment?.role === "student" && <CourseProgress progress={c.progress} />}
          {open && !editing && (
            <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:flex-wrap sm:items-center md:flex-col md:items-start">
              {c.enrollment && c.nextLessonId ? (
                <Button size="lg" className="max-w-full min-w-0 shrink" onClick={() => go(c.nextLessonId!)}>
                  <span className="truncate">{nextLabel}</span>
                </Button>
              ) : canStart ? (
                <Button
                  size="lg"
                  className="max-w-full min-w-0 shrink"
                  disabled={enroll.isPending}
                  onClick={() => enroll.mutate({ courseId }, { onSuccess: (r) => (r.nextLessonId ?? firstLesson?.id) && go((r.nextLessonId ?? firstLesson?.id)!) })}
                >
                  <span className="truncate">{nextLabel}</span>
                </Button>
              ) : c.enrollment?.completedAt ? (
                <p className="text-sm font-medium text-success">
                  <Trans>You've finished this course 🎉</Trans>
                </p>
              ) : null}
              {c.certificate && (
                <Link to="/certificates/$code" params={{ code: c.certificate.code }} className={buttonVariants({ variant: "outline", size: "lg" })}>
                  <Award className="size-4 shrink-0" /> <Trans>View certificate</Trans>
                </Link>
              )}
            </div>
          )}
        </div>
      </header>

      <CourseLockCard course={c} />

      {!editing && <CourseRuns courseId={courseId} />}

      {editing ? (
        <CourseEditor course={c} />
      ) : (
        <div className="space-y-5">
          {c.sections.map((s) => (
            <section key={s.id} className="space-y-1.5">
              <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
                <span className="min-w-0 break-words">{s.title}</span>
                {s.locked && (
                  <span className="inline-flex items-center gap-1 text-meta font-normal text-muted-foreground">
                    <Clock className="size-3.5 shrink-0" /> <UnlockText at={s.unlockAt ? day(s.unlockAt) : null} days={s.dripDays ?? 0} />
                  </span>
                )}
              </h2>
              <ul className="divide-y overflow-hidden rounded-xl border bg-card">
                {s.lessons.map((l) => (
                  <li key={l.id}>
                    <LessonRow lesson={l} locked={!!c.lock} next={l.id === marked} />
                  </li>
                ))}
                {s.lessons.length === 0 && <li className="p-3 text-sm text-muted-foreground"><Trans>No lessons in this section yet.</Trans></li>}
              </ul>
            </section>
          ))}
          {c.canView && c.sections.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground"><Trans>The course content is still being prepared.</Trans></p>}
        </div>
      )}
      {dialog === "sales" && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)} title={t`Sales page`} className="w-[36rem]">
          <CourseSalesPageSection course={c} onDone={() => setDialog(null)} />
        </Dialog>
      )}
      {dialog === "price" && (
        <Dialog open onOpenChange={(o) => !o && setDialog(null)} title={t`Price`} className="w-[32rem]">
          <CoursePriceSection course={c} />
        </Dialog>
      )}
      {dialog === "settings" && <CourseSettingsDialog course={c} onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "members" && <CourseMembersDialog course={c} onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "cohort" && <CreateRunDialog courseId={courseId} onOpenChange={(o) => !o && setDialog(null)} />}
    </div>
  );
}

type CourseDialog = "settings" | "members" | "sales" | "price" | "cohort" | null;

/** Everything staff do with a course, in one menu; students never see it. */
function ManageCourse({ course: c, editing, onEdit, onOpen }: { course: CourseDetail; editing: boolean; onEdit: () => void; onOpen: (dialog: CourseDialog) => void }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const commerceEnabled = useCommerceEnabled();
  const canSell = useQuery(orpc.me.get.queryOptions()).data?.role === "admin" && commerceEnabled === true;
  const runs = useQuery({ ...orpc.courseRuns.list.queryOptions({ input: { courseId: c.id } }), retry: false });
  const newCohort = !!runs.data?.canManage;
  const publicPage = (c.canEdit || c.teaches) && c.slug && c.salesPage.publicSalesPage && c.visibility !== "secret";
  if (!c.canEdit && !c.teaches && !newCohort) return null;
  const params = { courseId: c.id };
  return (
    <Menu
      label={t`Manage course`}
      triggerClassName={buttonVariants({ variant: "outline", size: "sm" })}
      trigger={
        <>
          <Trans>Manage</Trans> <ChevronDown />
        </>
      }
    >
      {c.canEdit && <MenuItem onClick={onEdit}>{editing ? t`Done editing` : t`Edit course`}</MenuItem>}
      {(c.canEdit || c.teaches) && <MenuItem onClick={() => onOpen("members")}>{t`Course members`}</MenuItem>}
      {c.canEdit && (
        <>
          <MenuItem onClick={() => onOpen("settings")}>{t`Course settings`}</MenuItem>
          <MenuItem onClick={() => onOpen("sales")}>{t`Sales page`}</MenuItem>
          {canSell && <MenuItem onClick={() => onOpen("price")}>{t`Price`}</MenuItem>}
        </>
      )}
      {newCohort && <MenuItem onClick={() => onOpen("cohort")}>{t`New cohort`}</MenuItem>}
      {(c.teaches || publicPage) && <MenuSeparator />}
      {c.teaches && (
        <>
          <MenuItem onClick={() => navigate({ to: "/courses/$courseId/progress", params })}>{t`Student progress`}</MenuItem>
          <MenuItem onClick={() => navigate({ to: "/courses/$courseId/submissions", params })}>{t`Grade assignments`}</MenuItem>
        </>
      )}
      {publicPage && <MenuItem onClick={() => window.location.assign(`/learn/${c.slug}`)}>{t`Public sales page`}</MenuItem>}
    </Menu>
  );
}

/** A lesson row; the whole row is the link. In a course the viewer cannot take yet, free previews get the play icon and badge. */
function LessonRow({ lesson: l, locked = false, next = false }: { lesson: LessonSummary; locked?: boolean; next?: boolean }) {
  const { t } = useLingui();
  const duration = formatDuration(l.durationSeconds);
  return (
    <Link
      to="/lessons/$lessonId"
      params={{ lessonId: l.id }}
      aria-current={next ? "step" : undefined}
      className={cn(
        "flex min-h-12 items-center gap-3 px-3 py-2 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
        next ? "bg-control-selected font-medium text-control-selected-foreground" : "hover:bg-muted focus-visible:bg-muted",
      )}
    >
      {l.isPreview && !l.lock && locked && !l.completed ? <PlayCircle className="size-4 shrink-0 text-accent-foreground" aria-label={t`Free preview`} /> : <LessonStateIcon lesson={l} />}
      {l.thumbnailUrl && <img src={l.thumbnailUrl} alt="" loading="lazy" className="aspect-video w-16 shrink-0 rounded-md border object-cover sm:w-20" />}
      <span className={`min-w-0 flex-1 break-words ${l.lock ? "text-muted-foreground" : ""}`}>{l.title}</span>
      {l.status === "draft" && <Badge>{t`Draft`}</Badge>}
      {l.isPreview && <Badge>{t`Free preview`}</Badge>}
      {duration && <span className={cn("shrink-0 text-meta tabular-nums", !next && "text-muted-foreground")}>{duration}</span>}
    </Link>
  );
}

/** Why the viewer cannot take the course yet, and the one way forward. */
function CourseLockCard({ course: c }: { course: CourseDetail }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const ask = useMutation(orpc.spaces.requestJoin.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  if (!c.lock) return null;
  // A private course space: only the card.
  if (!c.canView) {
    return (
      <RestrictedAction
        title={t`This is a private course`}
        reason={
          c.acceptsJoinRequests
            ? ask.isSuccess
              ? t`Request sent. You'll be notified once an instructor or admin handles it.`
              : t`Request access and an instructor or admin will open it for you.`
            : t`Ask an instructor or admin to give you access.`
        }
        blocked={t`View course content`}
        action={c.acceptsJoinRequests && !ask.isSuccess ? { label: t`Request access`, onClick: () => ask.mutate({ spaceId: c.id }), disabled: ask.isPending } : undefined}
      >
        {ask.error && <p className="text-sm text-destructive">{ask.error.message}</p>}
      </RestrictedAction>
    );
  }
  const hasPreview = c.sections.some((s) => s.lessons.some((l) => l.isPreview));
  if (c.purchase && !c.purchase.owned) return <CourseBuyCard courseId={c.id} purchase={c.purchase} hasPreview={hasPreview} />;
  const text = courseLockText(c.lock);
  return (
    <RestrictedAction
      title={text.title}
      reason={text.reason}
      blocked={t`Start learning`}
      action={c.lock.kind === "level" ? { label: t`See how to level up`, onClick: () => navigate({ to: "/leaderboard" }) } : undefined}
    >
      {hasPreview && (
        <p className="text-sm text-muted-foreground">
          <Trans>Lessons marked "Free preview" can be watched now.</Trans>
        </p>
      )}
    </RestrictedAction>
  );
}

/**
 * A paid course the member does not own: the price and one "Buy now" button on one row to Stripe Checkout, and the refund
 * note. With several ways to pay (one-time, monthly, yearly) the member picks one first.
 */
function CourseBuyCard({ courseId, purchase, hasPreview = true }: { courseId: string; purchase: NonNullable<CourseDetail["purchase"]>; hasPreview?: boolean }) {
  const { t } = useLingui();
  const buy = useBuyCourse();
  const options = courseOptions(purchase.options ?? []);
  const [optionKey, setOptionKey] = useState<string | null>(null);
  const option = pickOption(options, optionKey);
  const redirecting = buy.isSuccess && !!buy.data.url;
  const busy = buy.isPending || redirecting;
  return (
    <RestrictedAction title={t`Paid course`} reason={purchase.purchasable ? undefined : t`Not available for purchase yet`}>
      {purchase.purchasable && options.length > 1 && <PlanOptionPicker options={options} value={option?.key ?? null} onChange={setOptionKey} />}
      {purchase.purchasable && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="min-w-0">
            <p className="font-sans text-title-sm font-semibold">{option ? planPrice(option.priceDisplay, option.interval) : purchase.priceDisplay}</p>
            {option && option.interval !== "one_time" && <OptionNote interval={option.interval} className="text-meta" />}
          </div>
          <Button size="lg" className="flex-1 sm:min-w-40 sm:flex-none" pending={busy} onClick={() => buy.mutate({ courseId, planId: option?.planId ?? null })}>
            {buyLabel(option?.interval)}
          </Button>
        </div>
      )}

      {buy.error && <p className="text-sm text-destructive">{buy.error.message}</p>}
      {purchase.purchasable && (
        <div className="space-y-1">
          <p className="text-meta text-muted-foreground">
            <Trans>Payments are processed securely by Stripe</Trans>
          </p>
          <a href="/refund" className={cn("inline-flex min-h-6 items-center gap-1.5 text-meta", inlineLink)}>
            <ShieldCheck className="size-3.5 shrink-0" aria-hidden /> <Trans>View refund policy</Trans>
          </a>
        </div>
      )}
      {hasPreview && (
        <p className="text-sm text-muted-foreground">
          <Trans>Lessons marked "Free preview" can be watched now.</Trans>
        </p>
      )}
    </RestrictedAction>
  );
}

// --- Editing ------------------------------------------------------------------------------------

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries();
}

/** Sections (title, drip, order) and lessons (order, section, publish in bulk), all in place. */
function CourseEditor({ course: c }: { course: CourseDetail }) {
  const { t } = useLingui();
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: invalidate, onError: (e: Error) => setError(e.message) };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [newSection, setNewSection] = useState("");
  const createSection = useMutation(orpc.courses.createSection.mutationOptions(opts));
  const reorderSections = useMutation(orpc.courses.reorderSections.mutationOptions(opts));
  const reorderLessons = useMutation(orpc.courses.reorderLessons.mutationOptions(opts));
  const publish = useMutation(orpc.courses.publish.mutationOptions({ ...opts, onSuccess: () => (setSelected(new Set()), invalidate()) }));
  const createLesson = useMutation(
    orpc.courses.createLesson.mutationOptions({
      onSuccess: (l) => navigate({ to: "/lessons/$lessonId", params: { lessonId: l.id }, search: { edit: true } }),
      onError: (e) => setError(e.message),
    }),
  );
  const toggle = (id: string) => setSelected((prev) => (prev.has(id) ? new Set([...prev].filter((x) => x !== id)) : new Set([...prev, id])));
  const moveSection = (i: number, d: -1 | 1) => {
    const ids = c.sections.map((s) => s.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    reorderSections.mutate({ courseId: c.id, sectionIds: ids });
  };
  const moveLesson = (sectionIndex: number, i: number, d: -1 | 1) => {
    const ids = c.sections[sectionIndex]!.lessons.map((l) => l.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    reorderLessons.mutate({ sectionId: c.sections[sectionIndex]!.id, lessonIds: ids });
  };
  const moveToSection = (lessonId: string, sectionId: string) => {
    const target = c.sections.find((s) => s.id === sectionId)!;
    reorderLessons.mutate({ sectionId, lessonIds: [...target.lessons.map((l) => l.id), lessonId] });
  };
  const drafts = c.sections.flatMap((s) => s.lessons).filter((l) => l.status === "draft").map((l) => l.id);
  const draftCount = drafts.length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
        <span className="min-w-0 flex-1 basis-56 text-muted-foreground">
          {selected.size ? (
            <Plural value={selected.size} one="# lesson selected" other="# lessons selected" />
          ) : (
            t`Select lessons to publish them together. Drafts are only visible to instructors, TAs and admins.`
          )}
        </span>
        <Button size="sm" disabled={!selected.size || publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: [...selected], publish: true })}>
          <Trans context="verb">Publish</Trans>
        </Button>
        <Button size="sm" variant="outline" disabled={!selected.size || publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: [...selected], publish: false })}>
          <Trans>Move to drafts</Trans>
        </Button>
        {drafts.length > 0 && (
          <Button size="sm" variant="ghost" disabled={publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: drafts, publish: true })}>
            <Trans>Publish all drafts ({draftCount})</Trans>
          </Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {c.sections.map((s, si) => (
        <section key={s.id} className="space-y-2 rounded-xl border p-3">
          <SectionHeader course={c} section={s} index={si} onMove={moveSection} onError={setError} />
          <ul className="divide-y rounded-xl border">
            {s.lessons.map((l, li) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm">
                <input type="checkbox" aria-label={selectLabel(l.title)} checked={selected.has(l.id)} onChange={() => toggle(l.id)} />
                <Link to="/lessons/$lessonId" params={{ lessonId: l.id }} search={{ edit: true }} className="min-w-0 flex-1 basis-32 truncate hover:underline">
                  {l.title}
                </Link>
                <Badge tone={l.status === "draft" ? "neutral" : "success"}>
                  {l.status === "draft" ? t`Draft` : t`Published`}
                </Badge>
                {l.isPreview && <span className="text-meta text-muted-foreground">{t({ message: "Preview", context: "free preview lesson" })}</span>}
                <select className="max-w-40 min-w-0 rounded-lg border border-input bg-transparent px-1 py-0.5 text-meta" aria-label={t`Move to section`} value={s.id} onChange={(e) => moveToSection(l.id, e.target.value)}>
                  {c.sections.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.title}
                    </option>
                  ))}
                </select>
                <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={li === 0} onClick={() => moveLesson(si, li, -1)}>
                  <ArrowUp />
                </Button>
                <Button variant="ghost" size="icon" aria-label={t`Move down`} disabled={li === s.lessons.length - 1} onClick={() => moveLesson(si, li, 1)}>
                  <ArrowDown />
                </Button>
              </li>
            ))}
          </ul>
          <NewLesson onCreate={(title) => createLesson.mutate({ sectionId: s.id, title })} disabled={createLesson.isPending} />
        </section>
      ))}
      <div className="flex flex-wrap gap-2">
        <input aria-label={t`New section name`} className={`${inputClass} min-w-0 flex-1 basis-48`} placeholder={t`New section name`} value={newSection} onChange={(e) => setNewSection(e.target.value)} />
        <Button
          variant="outline"
          disabled={!newSection.trim() || createSection.isPending}
          onClick={() => createSection.mutate({ courseId: c.id, title: newSection }, { onSuccess: () => setNewSection("") })}
        >
          <Plus /> <Trans>Add section</Trans>
        </Button>
      </div>
    </div>
  );
}

function NewLesson({ onCreate, disabled }: { onCreate: (title: string) => void; disabled: boolean }) {
  const { t } = useLingui();
  const [title, setTitle] = useState("");
  return (
    <div className="flex flex-wrap gap-2">
      <input aria-label={t`New lesson title`} className={`${inputClass} min-w-0 flex-1 basis-48`} placeholder={t`New lesson title`} value={title} onChange={(e) => setTitle(e.target.value)} />
      <Button variant="outline" size="sm" className="h-auto" disabled={!title.trim() || disabled} onClick={() => onCreate(title)}>
        <Plus /> <Trans>Add lesson</Trans>
      </Button>
    </div>
  );
}

/** A section's title, drip (N days after the start, ≤ 999, or a fixed date), order and delete. */
function SectionHeader({
  course,
  section: s,
  index,
  onMove,
  onError,
}: {
  course: CourseDetail;
  section: CourseDetail["sections"][number];
  index: number;
  onMove: (i: number, d: -1 | 1) => void;
  onError: (e: string) => void;
}) {
  const { t, i18n } = useLingui();
  const invalidate = useInvalidate();
  const opts = { onSuccess: invalidate, onError: (e: Error) => onError(e.message) };
  const update = useMutation(orpc.courses.updateSection.mutationOptions(opts));
  const remove = useMutation(orpc.courses.deleteSection.mutationOptions(opts));
  const [title, setTitle] = useState(s.title);
  const [days, setDays] = useState(String(s.dripDays ?? 7));
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <input
          className={`${inputClass} font-semibold`}
          aria-label={t`Section name`}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== s.title && update.mutate({ sectionId: s.id, title })}
        />
        <Button variant="ghost" size="icon" aria-label={t`Move section up`} disabled={index === 0} onClick={() => onMove(index, -1)}>
          <ArrowUp />
        </Button>
        <Button variant="ghost" size="icon" aria-label={t`Move section down`} disabled={index === course.sections.length - 1} onClick={() => onMove(index, 1)}>
          <ArrowDown />
        </Button>
        <Button variant="ghost" size="icon" aria-label={t`Delete section`} disabled={s.lessons.length > 0} onClick={() => remove.mutate({ sectionId: s.id })}>
          <Trash2 />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">
          <Trans>Drip</Trans>
        </span>
        <select aria-label={t`Drip`}
          className="rounded-lg border border-input bg-transparent px-2 py-1 text-sm"
          value={s.drip}
          onChange={(e) => {
            const drip = e.target.value as typeof s.drip;
            update.mutate({ sectionId: s.id, drip, dripDays: drip === "days" ? Number(days) || 0 : undefined, dripAt: drip === "date" ? (s.dripAt ?? new Date(Date.now() + 7 * 86_400_000)).toISOString() : undefined });
          }}
        >
          {Object.entries(SECTION_DRIP_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              {i18n._(label)}
            </option>
          ))}
        </select>
        {s.drip === "days" && (
          <label className="flex flex-wrap items-center gap-1">
            <DripDays
              from={course.settings.dripFrom}
              input={
                <input aria-label={t`Day`}
                  className="w-20 rounded-lg border border-input bg-transparent px-2 py-1"
                  type="number"
                  min={0}
                  max={999}
                  value={days}
                  onChange={(e) => setDays(e.target.value)}
                  onBlur={() => update.mutate({ sectionId: s.id, drip: "days", dripDays: Math.min(999, Math.max(0, Number(days) || 0)) })}
                />
              }
            />
          </label>
        )}
        {s.drip === "date" && (
          <input aria-label={t`Unlock date`}
            type="datetime-local"
            className="rounded-lg border border-input bg-transparent px-2 py-1"
            defaultValue={s.dripAt ? toLocalInput(s.dripAt) : ""}
            onBlur={(e) => e.target.value && update.mutate({ sectionId: s.id, drip: "date", dripAt: fromLocalInput(e.target.value) })}
          />
        )}
      </div>
    </div>
  );
}

/** Course card and rules: access, sequence, the 90% watch rule, drip and unlock notifications. */
function CourseSettingsDialog({ course: c, onOpenChange }: { course: CourseDetail; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useLingui();
  const invalidate = useInvalidate();
  const [form, setForm] = useState({ ...c.settings, name: c.name, description: c.description ?? "", coverUrl: c.coverUrl ?? "" });
  const save = useMutation(orpc.courses.update.mutationOptions({ onSuccess: () => (invalidate(), onOpenChange(false)) }));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Course settings`} className="w-[36rem]">
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Name</Trans>
        </span>
        <input className={inputClass} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Description</Trans>
        </span>
        <textarea className={inputClass} rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Cover</Trans>
        </span>
        <ImageUploadField value={form.coverUrl} onChange={(coverUrl) => set({ coverUrl })} target={{ purpose: "cover", spaceId: c.id }} shape="wide" hint={t`2:1 recommended, up to 10 MB`} />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Who can take it</Trans>
        </span>
        <select className={inputClass} value={form.access} onChange={(e) => set({ access: e.target.value as typeof form.access })}>
          {Object.entries(COURSE_ACCESS_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              {i18n._(label)}
            </option>
          ))}
        </select>
      </label>
      {form.access === "level" && <LevelSelect label={<Trans>Minimum level</Trans>} value={form.minLevel} onChange={(minLevel) => set({ minLevel })} />}
      {form.access === "time" && (
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <Trans>
            Member for at least{" "}
            <input type="number" min={0} max={999} className="w-24 rounded-lg border border-input bg-transparent px-2 py-1" value={form.minDaysSinceJoin} onChange={(e) => set({ minDaysSinceJoin: Number(e.target.value) })} />{" "}
            days
          </Trans>
        </label>
      )}
      {form.access === "private" && <p className="text-meta text-muted-foreground">
          <Trans>Give members access under "Course members", or add the course space to an access group. Free preview lessons are visible to every member who can see the course.</Trans>
        </p>}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.sequential} onChange={(e) => set({ sequential: e.target.checked })} />
        <span>
          <Trans>Lessons in order</Trans>
          <span className="block text-meta text-muted-foreground">
            <Trans>The next lesson opens only after the previous one is complete.</Trans>
          </span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1 shrink-0" checked={form.requireWatch} onChange={(e) => set({ requireWatch: e.target.checked })} />
        <span>
          <WatchRule threshold={form.watchThreshold} />
          <span className="block text-meta text-muted-foreground">
            <Trans>Only applies to video files that report progress; linked videos such as YouTube are completed manually.</Trans>
          </span>
        </span>
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Count "day N" drip from</Trans>
        </span>
        <select className={inputClass} value={form.dripFrom} onChange={(e) => set({ dripFrom: e.target.value as typeof form.dripFrom })}>
          <option value="enrollment">{t`The day the member started this course`}</option>
          <option value="community_join">{t`The day the member joined the community`}</option>
          <option value="run_start">{t`The start date of the student's cohort (students not in a cohort count from when they started)`}</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="shrink-0" checked={form.notifyOnUnlock} onChange={(e) => set({ notifyOnUnlock: e.target.checked })} />
        <Trans>Notify students when a section unlocks</Trans>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="shrink-0" checked={form.issueCertificates} onChange={(e) => set({ issueCertificates: e.target.checked })} />
        <Trans>Issue a certificate after all lessons are complete and all quizzes are passed</Trans>
      </label>
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          disabled={save.isPending || !form.name.trim()}
          onClick={() => {
            const { name, description, coverUrl, ...settings } = form;
            save.mutate({ courseId: c.id, name, description: description || null, coverUrl: coverUrl || null, ...settings });
          }}
        >
          <Trans>Save</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

/** The roster: roles (an agent can be the TA), releasing everything for one member, granting and removing. */
function CourseMembersDialog({ course: c, onOpenChange }: { course: CourseDetail; onOpenChange: (open: boolean) => void }) {
  const { t, i18n } = useLingui();
  const invalidate = useInvalidate();
  const [q, setQ] = useState("");
  const [role, setRole] = useState<"student" | "ta" | "instructor">("student");
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: invalidate, onError: (e: Error) => setError(e.message) };
  const members = useQuery(orpc.courses.members.queryOptions({ input: { courseId: c.id } }));
  const found = useQuery({ ...orpc.directory.list.queryOptions({ input: { q, limit: 8 } }), enabled: c.canEdit && q.trim().length > 0 });
  const add = useMutation(orpc.courses.addMembers.mutationOptions(opts));
  const update = useMutation(orpc.courses.updateMember.mutationOptions(opts));
  const remove = useMutation(orpc.courses.removeMember.mutationOptions(opts));
  return (
    <Dialog open onOpenChange={onOpenChange} title={t`Course members`}
      description={t`Course roles are separate from community roles: instructors edit the course; TAs see all content and help students (an Agent can be a TA).`}
      className="w-[40rem]">
      {c.canEdit && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input aria-label={t`Search members or Agents`} className={`${inputClass} min-w-0 flex-1 basis-48`} placeholder={t`Search members or Agents to give them course access`} value={q} onChange={(e) => setQ(e.target.value)} />
            <select aria-label={t`Course role`} className="rounded-lg border border-input bg-transparent px-2 text-sm" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              {Object.entries(COURSE_ROLE_LABELS).map(([v, label]) => (
                <option key={v} value={v}>
                  {i18n._(label)}
                </option>
              ))}
            </select>
          </div>
          {found.data?.items.map((m) => (
            <div key={m.actor.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1">
                {m.actor.displayName} {m.actor.kind === "agent" && <AgentBadge />}
              </span>
              <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => add.mutate({ courseId: c.id, actorIds: [m.actor.id], role }, { onSuccess: () => setQ("") })}>
                {addAs(i18n._(COURSE_ROLE_LABELS[role]))}
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <ul className="divide-y rounded-xl border">
        {members.data?.items.map((m) => (
          <li key={m.actor.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{m.actor.displayName}</span> {m.actor.kind === "agent" && <AgentBadge />}
              <span className="block text-meta text-muted-foreground">
                {m.role === "student" ? progressLabel(m.progress.percent) : i18n._(COURSE_ROLE_LABELS[m.role])}
                {m.source === "access_group" && ` · ${t`From an access group`}`}
                {m.unlockAll && ` · ${t`All content unlocked`}`}
              </span>
            </span>
            {c.canEdit && (
              <>
                <select
                  className="rounded-lg border border-input bg-transparent px-1 py-0.5 text-meta"
                  aria-label={t`Course role`}
                  value={m.role}
                  onChange={(e) => update.mutate({ courseId: c.id, actorId: m.actor.id, role: e.target.value as typeof m.role })}
                >
                  {Object.entries(COURSE_ROLE_LABELS).map(([v, label]) => (
                    <option key={v} value={v} disabled={m.actor.kind === "agent" && v === "instructor"}>
                      {i18n._(label)}
                    </option>
                  ))}
                </select>
                {m.role === "student" && !m.unlockAll && (
                  <Button size="sm" variant="ghost" onClick={() => update.mutate({ courseId: c.id, actorId: m.actor.id, unlockAll: true })}>
                    <Trans>Unlock all content</Trans>
                  </Button>
                )}
                <Button variant="ghost" size="icon" aria-label={t`Remove from course`} onClick={() => remove.mutate({ courseId: c.id, actorId: m.actor.id })}>
                  <Trash2 />
                </Button>
              </>
            )}
          </li>
        ))}
        {members.data?.items.length === 0 && <li className="p-3 text-sm text-muted-foreground"><Trans>No students yet.</Trans></li>}
      </ul>
    </Dialog>
  );
}

function yourRole(role: string) {
  return t`Your role: ${role}`;
}

function addAs(role: string) {
  return t`Add as ${role}`;
}

function progressLabel(percent: number) {
  return t`Progress ${percent}%`;
}

function selectLabel(title: string) {
  return t`Select ${title}`;
}

function UnlockText({ at, days }: { at: string | null; days: number }) {
  if (at) return <Trans>Unlocks {at}</Trans>;
  return <Plural value={days} one="Unlocks # day after starting" other="Unlocks # days after starting" />;
}

/** "Day [N] (counted from …)": the drip-days input inside one sentence per starting point. */
function DripDays({ from, input }: { from: string; input: ReactNode }) {
  if (from === "community_join") return <Trans>Day {input} (counted from joining the community)</Trans>;
  if (from === "run_start") return <Trans>Day {input} (counted from the cohort start)</Trans>;
  return <Trans>Day {input} (counted from starting the course)</Trans>;
}

function WatchRule({ threshold }: { threshold: number }) {
  return <Trans>Complete only after watching {threshold}% of the video</Trans>;
}
