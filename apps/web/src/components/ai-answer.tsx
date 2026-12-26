import { Trans } from "@lingui/react/macro";
import { ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";

/*
 * AI answers (design v0.4 §5 rule 8): every answer block ends with the same fixed line, saying the answer is based
 * only on content the person who asked can see. Render an answer inside `AiAnswer`, never with a line of its own.
 */

/** The fixed words. `asker` names the member when someone else reads their answer (the AI inbox). */
export function OnlyVisible({ asker }: { asker?: string }) {
  return asker ? <Trans>Based only on content {asker} can see</Trans> : <Trans>Based only on content you can see</Trans>;
}

/** The fixed words as a line of their own. */
export function OnlyVisibleLine({ asker }: { asker?: string }) {
  return (
    <p className="flex items-center gap-1.5 text-meta text-muted-foreground">
      <ShieldCheck className="size-3.5 shrink-0" />
      <span className="min-w-0">
        <OnlyVisible asker={asker} />
      </span>
    </p>
  );
}

/** The one frame of an AI answer: whatever it holds, the fixed line closes it. */
export function AiAnswer({ asker, className, children }: { asker?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className}>
      {children}
      <OnlyVisibleLine asker={asker} />
    </div>
  );
}
