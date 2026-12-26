import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { CSSProperties, ReactNode } from "react";
import { useVisibleViewport } from "@/lib/viewport";
import { cn } from "@/lib/utils";

/** Modal dialog (design system §6: Dialog), controlled by its parent. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  className,
  initialFocus,
  sheet,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Where the keyboard starts, when not at the first control. */
  initialFocus?: () => HTMLElement | null;
  /**
   * Below the `shell` width: a full-height sheet over what the member can actually see (the on-screen keyboard
   * included), laid out by its content, which then holds its own bar, title and way out.
   */
  sheet?: boolean;
}) {
  const visible = useVisibleViewport();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-overlay transition-opacity duration-(--motion-base) data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <DialogPrimitive.Popup
          initialFocus={initialFocus && (() => initialFocus() ?? true)}
          style={sheet && visible ? ({ "--visible-top": `${visible.top}px`, "--visible-height": `${visible.height}px` } as CSSProperties) : undefined}
          className={cn(
            "fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[30rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto *:shrink-0 rounded-xl border bg-popover p-6 text-foreground shadow-modal transition-[scale,opacity] duration-(--motion-base) data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0",
            className,
            sheet && "max-shell:top-(--visible-top,0px) max-shell:left-0 max-shell:h-(--visible-height,100dvh) max-shell:max-h-none max-shell:w-full max-shell:max-w-none max-shell:translate-none max-shell:gap-0 max-shell:overflow-hidden max-shell:rounded-none max-shell:border-0 max-shell:p-0",
          )}
        >
          <div className={cn("space-y-1 wrap-anywhere", sheet && "max-shell:sr-only")}>
            <DialogPrimitive.Title className="font-sans font-semibold text-h2">{title}</DialogPrimitive.Title>
            {description && <DialogPrimitive.Description className="text-sm text-muted-foreground">{description}</DialogPrimitive.Description>}
          </div>
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
