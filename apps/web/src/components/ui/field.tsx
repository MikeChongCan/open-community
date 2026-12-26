import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A form control under its visible label (and an optional hint): one click target, and the control's accessible name. */
export function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <label className={cn("block space-y-1 text-sm", className)}>
      <span className="text-muted-foreground">{label}</span>
      {children}
      {hint && <span className="block text-meta text-muted-foreground">{hint}</span>}
    </label>
  );
}
