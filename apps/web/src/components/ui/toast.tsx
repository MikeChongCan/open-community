import { Trans, useLingui } from "@lingui/react/macro";
import { AlertCircle, Check, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { cn, firstChar } from "@/lib/utils";

/**
 * Toasts (design system §6: Sonner) and the "done for you → Undo" pattern (§5 rule 6): after an action that can be taken
 * back, one line says what happened, with Undo. When an agent did it for the member, the line names the agent:
 * "Assistant did this for you: registered · Undo".
 */
type Toast = {
  id: number;
  message: string;
  /** The agent that acted for the member, shown as "X did this for you: …". */
  agent?: { displayName: string } | null;
  undo?: () => unknown;
  undoLabel?: string;
  tone?: "default" | "error";
  duration: number;
};

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function toast(input: Omit<Toast, "id" | "duration"> & { duration?: number }) {
  const t: Toast = { duration: input.undo ? 8000 : 4000, ...input, id: nextId++ };
  toasts = [...toasts.slice(-2), t];
  emit();
  return t.id;
}

/** "Saved · Undo", or with an agent "Assistant did this for you: registered · Undo". */
export const undoToast = (message: string, undo: () => unknown, agent?: { displayName: string } | null) => toast({ message, undo, agent });

const dismiss = (id: number) => {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Mounted once in the app shell; bottom-centre on phones (above the tab bar), bottom-left on desktop. */
export function Toaster() {
  const items = useSyncExternalStore(subscribe, () => toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-4 shell:right-auto shell:bottom-6 shell:left-6 shell:items-start shell:px-0" aria-live="polite">
      {items.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}

function ToastItem({ toast }: { toast: Toast }) {
  const { t } = useLingui();
  const item = toast;
  const Icon = item.tone === "error" ? AlertCircle : Check;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(item.id), item.duration);
    return () => clearTimeout(timer);
  }, [item.id, item.duration]);
  return (
    <div
      role="status"
      className={cn(
        "pointer-events-auto flex max-w-[calc(100vw-2rem)] min-w-64 items-center gap-3 rounded-xl bg-foreground py-2.5 pr-2 pl-3.5 text-sm text-background shadow-float animate-in fade-in slide-in-from-bottom-2 duration-(--motion-base)",
        item.tone === "error" && "bg-destructive text-destructive-foreground",
      )}
    >
      {item.agent ? (
        <span className="flex min-h-6 min-w-6 shrink-0 items-center justify-center rounded-sm border border-background/30 text-xs font-semibold">{firstChar(item.agent.displayName)}</span>
      ) : (
        <Icon className="size-4 shrink-0 opacity-80" aria-hidden />
      )}
      <span className="min-w-0 flex-1 wrap-anywhere">{item.agent ? <AgentDid name={item.agent.displayName} message={item.message} /> : item.message}</span>
      {item.undo && (
        <button
          type="button"
          disabled={busy}
          className="-my-2 min-h-11 min-w-11 shrink-0 rounded-md px-2 font-semibold underline-offset-2 hover:underline disabled:opacity-60"
          onClick={async () => {
            setBusy(true);
            try {
              await item.undo!();
            } finally {
              dismiss(item.id);
            }
          }}
        >
          {item.undoLabel ?? t`Undo`}
        </button>
      )}
      <button type="button" aria-label={t`Close`} className="-my-2 -mr-1.5 inline-flex size-11 shrink-0 items-center justify-center rounded-md opacity-70 hover:opacity-100" onClick={() => dismiss(item.id)}>
        <X className="size-4" />
      </button>
    </div>
  );
}

const AgentDid = ({ name, message }: { name: string; message: string }) => <Trans>{name} did this for you: {message}</Trans>;
