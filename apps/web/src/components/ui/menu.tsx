import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ReactNode } from "react";
import { currentClass } from "@/components/ui/selected";
import { cn } from "@/lib/utils";

const iconTrigger =
  "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-popup-open:bg-muted";

/** Dropdown of actions (design system §6: DropdownMenu), e.g. a post's "More" menu. */
export function Menu({
  trigger,
  label,
  children,
  triggerClassName = iconTrigger,
  align = "end",
  className,
}: {
  trigger: ReactNode;
  label: string;
  children: ReactNode;
  /** For a trigger that is not the small icon button: its whole look. */
  triggerClassName?: string;
  align?: "start" | "end";
  /** The popup's width. */
  className?: string;
}) {
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger aria-label={label} className={triggerClassName}>
        {trigger}
      </MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner className="z-50 outline-none" sideOffset={4} align={align}>
          <MenuPrimitive.Popup className={cn("max-h-[var(--available-height)] max-w-[min(20rem,var(--available-width))] min-w-56 origin-[var(--transform-origin)] overflow-y-auto rounded-xl border bg-popover p-1 shadow-float outline-none transition-[scale,opacity] duration-(--motion-base) data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0", className)}>
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}

/** A row with an icon or a trailing mark passes `menuRow`; plain rows stack their hint under the label. */
export const menuRow = "flex-row items-center justify-start gap-2.5";

export function MenuItem({
  onClick,
  hint,
  danger,
  current,
  className,
  children,
}: {
  onClick: () => void;
  hint?: string;
  danger?: boolean;
  /** A destination, and the one the member is on. */
  current?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <MenuPrimitive.Item
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex min-h-9 cursor-default flex-col justify-center rounded-lg px-2.5 py-1.5 text-sm font-medium outline-none select-none data-highlighted:bg-foreground/8",
        danger && "text-destructive",
        current && cn(currentClass, "data-highlighted:bg-here"),
        className,
      )}
    >
      {children}
      {hint && <span className="text-meta font-normal text-muted-foreground">{hint}</span>}
    </MenuPrimitive.Item>
  );
}

export const MenuSeparator = () => <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />;
