import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft, ClipboardList } from "lucide-react";
import { SubmissionCard } from "@/components/course-activities";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Skeleton, QueryState, EmptyState } from "@/components/ui/states";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";

type Filter = "submitted" | "drafts" | "reviewed" | "all";
const FILTERS: Record<Filter, MessageDescriptor> = {
  submitted: msg`To review`,
  drafts: msg`Agent drafts`,
  reviewed: msg({ message: "Reviewed", context: "submission filter" }),
  all: msg({ message: "All", context: "submission filter" }),
};

export const Route = createFileRoute("/_app/courses/$courseId_/submissions")({
  validateSearch: (search: Record<string, unknown>): { status?: Filter } => ({ status: typeof search.status === "string" && search.status in FILTERS ? (search.status as Filter) : undefined }),
  component: SubmissionsPage,
});

/**
 * Reviewing assignments: submissions to look at, with feedback threads. An agent TA's feedback drafts show as
 * approval cards on each submission; the instructor edits, sends or discards them (no grades, as in Maven).
 */
function SubmissionsPage() {
  const { t } = useLingui();
  const { courseId } = Route.useParams();
  const { status = "submitted" } = Route.useSearch();
  const course = useQuery(orpc.courses.get.queryOptions({ input: { courseId } }));
  const list = useQuery({ ...orpc.courseOps.submissions.queryOptions({ input: { courseId, status } }), retry: false });
  return (
    <div className="mx-auto max-w-[680px] space-y-6">
      <Link to="/courses/$courseId" params={{ courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {course.data?.name ?? t`Course`}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-sans font-semibold text-title">
          <Trans>Review assignments</Trans>
        </h1>
        <Link to="/courses/$courseId/progress" params={{ courseId }} className="text-sm text-accent-foreground hover:underline">
          <Trans>Student progress</Trans>
        </Link>
      </header>
      <nav className="flex gap-1 overflow-x-auto border-b" aria-label={t`Filter`}>
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <Link
            key={f}
            to="."
            search={{ status: f === "submitted" ? undefined : f }}
            className={cn("-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm", f === status ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {t(FILTERS[f])}
          </Link>
        ))}
      </nav>
      {!list.data && <QueryState query={list} skeleton={<Skeleton className="h-40 rounded-xl" />} />}
      {list.isSuccess && list.data.items.length === 0 && (
        <EmptyState
          icon={ClipboardList}
          title={status === "drafts" ? t`No Agent feedback drafts waiting for approval` : status === "submitted" ? t`All submissions have been reviewed` : t`No students have submitted assignments yet`}
          action={
            <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/courses/$courseId" params={{ courseId }} />}>
              <Trans>Back to the course</Trans>
            </Button>
          }
        />
      )}
      <div className="space-y-4">
        {list.data?.items.map((sub) => (
          <div key={sub.id} className="space-y-1">
            <p className="text-meta text-muted-foreground">
              <Link to="/lessons/$lessonId" params={{ lessonId: sub.lessonId }} className="hover:underline">
                {sub.lessonTitle}
              </Link>{" "}
              · {sub.assignmentTitle}
            </p>
            <SubmissionCard submission={sub} teaches />
          </div>
        ))}
      </div>
    </div>
  );
}
