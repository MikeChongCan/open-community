import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The head of a section page (§4): the title at the column's left edge, its tabs right after it, its actions at the far
 * right. On a phone the tabs take a row of their own. A page embedded in another passes no title.
 */
export function PageHead({ title, tabs, actions, actionsClassName }: { title?: ReactNode; tabs?: ReactNode; actions?: ReactNode; actionsClassName?: string }) {
  return (
    <header className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-2">
      {title && <h1 className="min-w-0 font-sans text-title font-semibold wrap-anywhere">{title}</h1>}
      {tabs && (
        <div className="order-last flex w-full min-w-0 flex-wrap gap-1 sm:order-none sm:w-auto" role="tablist">
          {tabs}
        </div>
      )}
      {actions && <div className={cn("ml-auto flex shrink-0 items-center gap-1", actionsClassName)}>{actions}</div>}
    </header>
  );
}
