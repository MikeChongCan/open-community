import { Plural, Trans } from "@lingui/react/macro";
import { ProgressBar } from "@/components/ui/progress";
import { courseStage, type CourseCard } from "@/lib/courses";
import { cn } from "@/lib/utils";

/** "4 of 8 lessons", the one wording for how far someone is. */
export function LessonsDone({ progress: { completed, total } }: { progress: CourseCard["progress"] }) {
  return (
    <Trans>
      {completed} of <Plural value={total} one="# lesson" other="# lessons" />
    </Trans>
  );
}

/** Said in place of a bar: an empty track says nothing. */
export function NotStarted({ className }: { className?: string }) {
  return (
    <p className={cn("text-meta text-muted-foreground", className)}>
      <Trans>Not started</Trans>
    </p>
  );
}

/** The bar with "4 of 8 lessons" under it: the course page, the lesson outline and the card to continue. */
export function CourseProgress({ progress, className }: { progress: CourseCard["progress"]; className?: string }) {
  if (courseStage(progress) === "not_started") return <NotStarted className={className} />;
  return (
    <div className={cn("space-y-1.5", className)}>
      <ProgressBar percent={progress.percent} />
      <p className="text-meta text-muted-foreground">
        <LessonsDone progress={progress} />
      </p>
    </div>
  );
}
