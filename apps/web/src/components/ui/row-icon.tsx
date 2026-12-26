import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The leading mark of a row that names a place (§4): a community's emoji or the app's line icon, in one 20px box at one
 * optical size, so every label starts in one column. An emoji fills more of its font size than a line icon fills of its
 * box, hence 13px beside 18px.
 */
export function RowIcon({ icon: Icon, emoji, className }: { icon?: LucideIcon; emoji?: string; className?: string }) {
  return (
    <span className={cn("flex size-5 shrink-0 items-center justify-center text-meta", className)} aria-hidden>
      {Icon ? <Icon className="size-[18px]" strokeWidth={1.75} /> : emoji}
    </span>
  );
}
