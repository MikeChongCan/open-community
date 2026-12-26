import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

type Action = { label: string; onClick?: () => void; disabled?: boolean };

/**
 * Something the viewer can see but not use yet (design system §5.1): a lock, one line saying why, the
 * blocked action as a disabled button with the reason written next to it (no hover tooltips), and one
 * primary action that moves them forward (ask to join, join the waitlist, …). Never used for secret
 * spaces, which non-members get as a plain 404.
 */
export function RestrictedAction({
  title,
  reason,
  blocked,
  action,
  children,
  className,
}: {
  /** What is restricted, e.g. "This is a private space". */
  title: string;
  /** One line on why, or what happens next. */
  reason?: ReactNode;
  /** The action the viewer cannot take, shown disabled. */
  blocked?: string;
  /** The one thing they can do. */
  action?: Action;
  /** Extra input for the action (e.g. a message to the admins). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("space-y-3.5 rounded-xl border p-5", className)} role="group" aria-label={title}>
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Lock className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 space-y-1 wrap-anywhere">
          <p className="text-body font-semibold">{title}</p>
          {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
        </div>
      </div>
      {children}
      {(blocked || action) && (
        <div className="flex flex-wrap gap-2">
          {blocked && (
            <Button variant="outline" disabled className="bg-muted max-shell:h-11">
              {blocked}
            </Button>
          )}
          {action && (
            <Button className="max-shell:h-11" onClick={action.onClick} disabled={action.disabled}>
              {action.label}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
