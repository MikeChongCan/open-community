import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A fact about the thing beside it (design system §6): a status, a role, a mark. Square corners and no border; a pill
 * shape means "you can press this". `approval` is amber and only for what waits on a person's decision about an agent.
 */
export type BadgeTone = "neutral" | "success" | "warning" | "danger" | "approval";

const tones: Record<BadgeTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success-surface text-success",
  warning: "bg-warning-surface text-warning",
  danger: "bg-destructive-surface text-destructive",
  approval: "bg-agent-surface text-agent",
};

export function Badge({ tone = "neutral", className, ...props }: ComponentProps<"span"> & { tone?: BadgeTone }) {
  return <span className={cn("inline-flex min-h-5 max-w-full shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs leading-[18px] font-medium whitespace-nowrap", tones[tone], className)} {...props} />;
}
