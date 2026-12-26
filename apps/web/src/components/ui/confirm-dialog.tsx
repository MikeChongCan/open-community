import { Trans } from "@lingui/react/macro";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

/**
 * The one question asked before something that cannot be undone. When it can be undone, do it and offer Undo
 * (`undoToast`) instead. Never the browser's `confirm()` or `alert()`: a test rejects them.
 */
export type ConfirmRequest = {
  /** A question: "Delete this comment?" */
  title: string;
  /** What is lost, where the title does not say it. */
  description?: string;
  /** The button, repeating the verb: "Delete comment". */
  action: string;
  /** `default` for a yes that destroys nothing (sending invitations). */
  tone?: "default" | "destructive";
};

export function ConfirmDialog({
  open,
  title,
  description,
  action,
  tone = "destructive",
  pending,
  onConfirm,
  onCancel,
}: ConfirmRequest & { open: boolean; pending?: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()} title={title} description={description} className="w-[26rem]">
      {/* Cancel comes first, so it takes the focus: Enter must not destroy anything. */}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant={tone} pending={pending} onClick={onConfirm}>
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

type Asked = ConfirmRequest & { open: boolean; answer: (yes: boolean) => void };

let asked: Asked | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const show = (next: Asked) => {
  asked = next;
  listeners.forEach((listener) => listener());
};

/** Asks in the shared dialog, and resolves with the answer. A second question answers the first with no. */
export function askToConfirm(request: ConfirmRequest): Promise<boolean> {
  asked?.answer(false);
  return new Promise((resolve) => {
    const entry: Asked = {
      ...request,
      open: true,
      answer: (yes) => {
        if (asked === entry) show({ ...entry, open: false, answer: () => {} });
        resolve(yes);
      },
    };
    show(entry);
  });
}

/** Mounted once, at the root: shows what `askToConfirm` asks. The closed question stays for its exit animation. */
export function ConfirmHost() {
  const current = useSyncExternalStore(subscribe, () => asked);
  if (!current) return null;
  const { answer, ...props } = current;
  return <ConfirmDialog {...props} onConfirm={() => answer(true)} onCancel={() => answer(false)} />;
}
