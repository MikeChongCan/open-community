import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { SubmissionCard } from "@/components/course-activities";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ErrorState, Skeleton } from "@/components/ui/states";

type Filter = "submitted" | "drafts" | "reviewed" | "all";
const FILTERS: Record<Filter, string> = { submitted: "待批阅", drafts: "Agent 草稿", reviewed: "已批阅", all: "全部" };

export const Route = createFileRoute("/_app/courses/$courseId_/submissions")({
  validateSearch: (search: Record<string, unknown>): { status?: Filter } => ({ status: typeof search.status === "string" && search.status in FILTERS ? (search.status as Filter) : undefined }),
  component: SubmissionsPage,
});

/**
 * Reviewing assignments: submissions to look at, with feedback threads. An agent TA's feedback drafts show as
 * approval cards on each submission; the instructor edits, sends or discards them (no grades, as in Maven).
 */
function SubmissionsPage() {
  const { courseId } = Route.useParams();
  const { status = "submitted" } = Route.useSearch();
  const course = useQuery(orpc.courses.get.queryOptions({ input: { courseId } }));
  const list = useQuery({ ...orpc.courseOps.submissions.queryOptions({ input: { courseId, status } }), retry: false });
  return (
    <div className="mx-auto max-w-[680px] space-y-6">
      <Link to="/courses/$courseId" params={{ courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> {course.data?.name ?? "课程"}
      </Link>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-heading text-title">作业批阅</h1>
        <Link to="/courses/$courseId/progress" params={{ courseId }} className="text-sm text-accent-foreground hover:underline">
          学员进度
        </Link>
      </header>
      <nav className="flex gap-1 border-b" aria-label="筛选">
        {(Object.keys(FILTERS) as Filter[]).map((f) => (
          <Link
            key={f}
            to="."
            search={{ status: f === "submitted" ? undefined : f }}
            className={cn("-mb-px border-b-2 px-3 py-2 text-sm", f === status ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {FILTERS[f]}
          </Link>
        ))}
      </nav>
      {list.isError && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isPending && <Skeleton className="h-40 rounded-2xl" />}
      {list.isSuccess && list.data.items.length === 0 && (
        <div className="rounded-2xl border p-8 text-center text-sm text-muted-foreground">
          {status === "drafts" ? "没有等待确认的 Agent 反馈草稿。" : status === "submitted" ? "所有提交都批阅完了。" : "还没有学员提交作业。"}
        </div>
      )}
      <div className="space-y-4">
        {list.data?.items.map((sub) => (
          <div key={sub.id} className="space-y-1">
            <p className="text-xs text-muted-foreground">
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
