import { selectedClass } from "@/components/ui/selected";
import { cn } from "@/lib/utils";

/** A chip that toggles (design system §4). Selected is filled; the border turns transparent, not away, so heights never shift. */
export const chipClass = (on: boolean) =>
  cn(
    "rounded-full border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50",
    on ? cn("border-transparent", selectedClass) : "border-input hover:bg-muted",
  );
