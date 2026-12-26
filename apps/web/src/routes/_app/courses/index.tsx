import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, CheckCircle2, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { COURSE_ROLE_LABELS } from "@terminus/client";
import { inputClass } from "@/components/post-dialogs";
import { Button, buttonVariants } from "@/components/ui/button";
import { CourseProgress, LessonsDone, NotStarted } from "@/components/course-progress";
import { ProgressBar } from "@/components/ui/progress";
import { Dialog } from "@/components/ui/dialog";
import { PageHead } from "@/components/ui/page-head";
import { orpc } from "@/lib/api";
import { coursePrice } from "@/lib/commerce";
import { courseStage, courseToResume, orderCourses, type CourseCard } from "@/lib/courses";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";
import { Plural, Trans, useLingui } from "@lingui/react/macro";

export const Route = createFileRoute("/_app/courses/")({ component: Courses });

/**
 * The course catalog. It opens on the course the member is in the middle of, one tap from the next lesson; the rest follow
 * as cards, new ones before finished ones. "My courses" is offered when it would show something different.
 */
function Courses() {
  const { t } = useLingui();
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const [creating, setCreating] = useState(false);
  const me = useQuery(orpc.me.get.queryOptions());
  const all = useQuery(orpc.courses.list.queryOptions({ input: { filter: "all" } }));
  const mine = useQuery(orpc.courses.list.queryOptions({ input: { filter: "mine" } }));
  const list = filter === "all" ? all : mine;
  const differ = !!all.data && !!mine.data && all.data.items.length !== mine.data.items.length;
  const resume = list.data && courseToResume(list.data.items);
  return (
    <div className="space-y-5">
      <PageHead
        title={<Trans>Courses</Trans>}
        tabs={
          (differ || filter === "mine") &&
          (["all", "mine"] as const).map((v) => (
            <Button key={v} size="sm" role="tab" aria-selected={filter === v} variant={filter === v ? "selected" : "ghost"} onClick={() => setFilter(v)}>
              {v === "all" ? t`All courses` : t`My courses`}
            </Button>
          ))
        }
        actions={
          /* Outline: the next step here is "Continue". An empty list offers it itself. */
          me.data?.role === "admin" &&
          !!list.data &&
          (filter === "mine" || list.data.items.length > 0) && (
            <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
              <Plus />
              <span className="sm:hidden">
                <Trans>Create</Trans>
              </span>
              <span className="max-sm:hidden">
                <Trans>Create course</Trans>
              </span>
            </Button>
          )
        }
      />
      <QueryState
        query={list}
        skeleton={<SkeletonList variant="tiles" count={2} />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          <EmptyState
            icon={BookOpen}
            title={filter === "mine" ? t`You haven't started any courses yet` : t`No courses yet`}
            description={filter === "mine" ? t`Pick one from all courses to start learning.` : t`Courses show up here once an admin creates them.`}
            {...(filter === "mine"
              ? {
                  action: (
                    <Button size="sm" variant="outline" onClick={() => setFilter("all")}>
                      <Trans>Browse all courses</Trans>
                    </Button>
                  ),
                }
              : me.data?.role === "admin"
                ? {
                    action: (
                      <Button size="sm" onClick={() => setCreating(true)}>
                        <Plus /> <Trans>Create course</Trans>
                      </Button>
                    ),
                  }
                : { noAction: "Only admins create courses" })}
          />
        }
      >
        {(d) => {
          const rest = orderCourses(d.items).filter((c) => c.id !== resume?.id);
          return (
            <div className="space-y-8">
              {resume && <ResumeCard course={resume} />}
              {rest.length > 0 && (
                // Every card takes the same five rows of the grid, so titles, facts and progress line up across a row.
                // The space between rows of cards is each card's own margin: a grid gap would open up inside them too.
                <div className="-mb-8 grid grid-cols-1 gap-x-4 min-[600px]:grid-cols-2 md:gap-x-6 lg:grid-cols-3">
                  {rest.map((c) => (
                    <CourseCardView key={c.id} course={c} />
                  ))}
                </div>
              )}
            </div>
          );
        }}
      </QueryState>
      {creating && <CreateCourseDialog open onOpenChange={setCreating} />}
    </div>
  );
}

/** A course's cover, or its emoji on the community colour. */
function Cover({ course: c, className }: { course: CourseCard; className?: string }) {
  return (
    <div className={cn("relative aspect-video shrink-0 overflow-hidden", !c.coverUrl && "flex items-center justify-center bg-accent text-4xl", className)}>
      {c.coverUrl ? <img src={c.coverUrl} alt="" className="absolute inset-0 size-full object-cover" /> : <span aria-hidden>{c.emoji ?? "📘"}</span>}
    </div>
  );
}

/** The course under way: what comes next, how far along, and the page's one primary button. */
function ResumeCard({ course: c }: { course: CourseCard }) {
  const { t } = useLingui();
  // The list only carries the next lesson's id; its name comes with the course (which the next page needs anyway).
  const detail = useQuery(orpc.courses.get.queryOptions({ input: { courseId: c.id } }));
  const lesson = detail.data?.sections.flatMap((s) => s.lessons).find((l) => l.id === c.nextLessonId)?.title;
  return (
    <section aria-label={t`Continue learning`} className="flex flex-col overflow-hidden rounded-xl border bg-card sm:flex-row sm:items-center">
      <Link to="/courses/$courseId" params={{ courseId: c.id }} tabIndex={-1} aria-hidden className="shrink-0 sm:w-72 sm:self-stretch md:w-80">
        <Cover course={c} className="sm:aspect-auto sm:h-full sm:min-h-44" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-3 p-4 sm:p-6">
        <div className="min-w-0 space-y-1">
          <h2 className="text-title-sm font-semibold wrap-anywhere">
            <Link to="/courses/$courseId" params={{ courseId: c.id }} className="line-clamp-2 hover:underline">
              {c.name}
            </Link>
          </h2>
          {/* Holds its line while the name loads, so the button does not move. */}
          <p className="min-h-5 truncate text-sm text-muted-foreground">{lesson}</p>
        </div>
        <CourseProgress progress={c.progress} />
        <Link to="/lessons/$lessonId" params={{ lessonId: c.nextLessonId! }} className={buttonVariants({ size: "lg", className: "sm:min-w-40 sm:self-start" })}>
          <Trans>Continue</Trans>
        </Link>
      </div>
    </section>
  );
}

function CourseCardView({ course: c }: { course: CourseCard }) {
  const { t } = useLingui();
  const role = c.role && c.role !== "student" ? COURSE_ROLE_LABELS[c.role] : null;
  const lessons = c.lessonCount;
  const students = c.studentCount;
  const closed = c.visibility === "private" || c.visibility === "secret";
  return (
    <Link
      to="/courses/$courseId"
      params={{ courseId: c.id }}
      className="group row-span-5 mb-8 grid min-w-0 grid-rows-subgrid gap-y-1 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <Cover course={c} className="mb-2 rounded-xl" />
      <h2 className="line-clamp-2 min-w-0 font-sans text-body font-semibold break-words group-hover:underline">{c.name}</h2>
      <p className="line-clamp-2 text-meta text-muted-foreground wrap-anywhere">{c.description}</p>
      <p className="text-meta text-muted-foreground">
          {closed && (
            <>
              <Lock className="mr-1 inline size-3.5 align-text-bottom" aria-hidden />
              {c.visibility === "secret" ? t`Secret space` : t`Private space`}
              <span aria-hidden> · </span>
            </>
          )}
          <Plural value={lessons} one="# lesson" other="# lessons" />
          <span aria-hidden> · </span>
          <Plural value={students} one="# student" other="# students" />
          {role && <span> · {t`You are ${role}`}</span>}
          {c.purchase?.owned && (!c.role || c.role === "student") && (
            <span>
              {" "}
              ·{" "}
              <span className="font-medium text-success">
                <Trans>Purchased</Trans>
              </span>
            </span>
          )}
          {c.purchase && !c.purchase.owned && (
            <span>
              {" "}
              · {c.purchase.purchasable ? coursePrice(c.purchase) : t`Not for sale yet`} · <Trans>Paid course</Trans>
            </span>
          )}
      </p>
      <CourseStatus progress={c.progress} />
    </Link>
  );
}

/** The last slot of a course card: the bar and, under it, how far the member is. Before they start the bar's room stays
 *  empty, so the words of a row of cards stand on one line. */
function CourseStatus({ progress }: { progress: CourseCard["progress"] }) {
  const stage = courseStage(progress);
  return (
    <div className="space-y-1.5 pt-2">
      {stage === "not_started" ? <div className="h-1.5" /> : <ProgressBar percent={progress.percent} />}
      {stage === "finished" ? (
        <p className="flex items-center gap-1.5 text-meta font-medium text-success">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden /> <Trans>Finished</Trans>
        </p>
      ) : stage === "not_started" ? (
        <NotStarted />
      ) : (
        <p className="text-meta text-muted-foreground">
          <LessonsDone progress={progress} />
        </p>
      )}
    </div>
  );
}

function CreateCourseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"open" | "private" | "secret">("open");
  const create = useMutation(
    orpc.courses.create.mutationOptions({
      onSuccess: (c) => {
        queryClient.invalidateQueries();
        navigate({ to: "/courses/$courseId", params: { courseId: c.id } });
      },
    }),
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Create course`} description={t`A course is also a space. You'll be its instructor.`}>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Name</Trans>
        </span>
        <input className={inputClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Description</Trans>
        </span>
        <textarea className={inputClass} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Visibility</Trans>
        </span>
        <select className={inputClass} value={visibility} onChange={(e) => setVisibility(e.target.value as typeof visibility)}>
          <option value="open">{t`Public: all members can see it`}</option>
          <option value="private">{t`Private: non-members only see the course card`}</option>
          <option value="secret">{t`Secret: only members know it exists`}</option>
        </select>
      </label>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate({ name, description: description || null, visibility })}>
          <Trans>Create</Trans>
        </Button>
      </div>
    </Dialog>
  );
}
