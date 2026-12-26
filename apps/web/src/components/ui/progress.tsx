import { useLingui } from "@lingui/react/macro";
import { cn } from "@/lib/utils";

/** How far the viewer is, in a course or to the next level. In the primary colour: it is theirs (design §1). */
export function ProgressBar({ percent, className }: { percent: number; className?: string }) {
  const { t } = useLingui();
  return (
    <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={t`Progress ${percent}%`} className={cn("h-1.5 overflow-hidden rounded-full bg-foreground/15", className)}>
      <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </div>
  );
}
