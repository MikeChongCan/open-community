import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import type { Detail } from "@/components/shell-nav";
import { cn } from "@/lib/utils";

/** Where each kind leads back to while its own place is unknown, and what its page is padded by on a phone. */
const BACK = {
  post: { to: "/", label: msg`Back to feed`, edge: "-mx-4" },
  conversation: { to: "/messages", label: msg`Back to messages`, edge: "" },
  lesson: { to: "/courses", label: msg`Back to courses`, edge: "-mx-4 -mt-4" },
  course: { to: "/courses", label: msg`Back to courses`, edge: "-mx-4 -mt-4" },
  event: { to: "/events", label: msg`Back to events`, edge: "-mx-4 -mt-4" },
} as const satisfies Record<Detail["kind"], object>;

/**
 * A detail page without its content: loading, failed, not found or closed to the viewer. A phone has no header or tabs
 * there and the page draws its own way back only once it has loaded, so until then this bar is the way out.
 */
export function DetailState({ kind, children }: { kind: Detail["kind"]; children: ReactNode }) {
  const { t } = useLingui();
  const back = BACK[kind];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className={cn("sticky top-0 z-30 mb-4 flex h-14 shrink-0 items-center border-b bg-background px-2 shell:hidden", back.edge)}>
        <Link to={back.to} className="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft className="size-4 shrink-0" aria-hidden />
          <span className="truncate">{t(back.label)}</span>
        </Link>
      </div>
      {children}
    </div>
  );
}
