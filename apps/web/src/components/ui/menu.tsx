import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Dropdown of actions (design system §6: DropdownMenu), e.g. a post's "更多" menu. */
export function Menu({ trigger, label, children }: { trigger: ReactNode; label: string; children: ReactNode }) {
  return (
    <MenuPrimitive.Root>
      <MenuPrimitive.Trigger
        aria-label={label}
        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 data-popup-open:bg-accent"
      >
        {trigger}
      </MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner className="z-50 outline-none" sideOffset={4} align="end">
          <MenuPrimitive.Popup className="max-h-[var(--available-height)] min-w-56 origin-[var(--transform-origin)] overflow-y-auto rounded-xl border bg-background p-1 shadow-lg outline-none transition-[scale,opacity] duration-100 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0">
            {children}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}

export function MenuItem({ onClick, hint, danger, children }: { onClick: () => void; hint?: string; danger?: boolean; children: ReactNode }) {
  return (
    <MenuPrimitive.Item
      onClick={onClick}
      className={cn(
        "flex min-h-9 cursor-default flex-col justify-center rounded-lg px-2.5 py-1.5 text-sm font-medium outline-none select-none data-highlighted:bg-accent",
        danger && "text-destructive",
      )}
    >
      {children}
      {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
    </MenuPrimitive.Item>
  );
}

export const MenuSeparator = () => <MenuPrimitive.Separator className="mx-1 my-1 h-px bg-border" />;
