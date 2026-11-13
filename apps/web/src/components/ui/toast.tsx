import { Check, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";

/**
 * Toasts (design system §6: Sonner) and the "代做 → 撤销" pattern (§5 rule 6): after an action that can be taken
 * back, one line says what happened, with 撤销. When an agent did it for the member, the line names the agent:
 * "知了已代你报名 · 撤销".
 */
type Toast = {
  id: number;
  message: string;
  /** The agent that acted for the member, shown as "X 已代你…". */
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

/** "已收藏 · 撤销", or with an agent "知了已代你报名 · 撤销". */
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
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(72px+env(safe-area-inset-bottom))] z-50 flex flex-col items-center gap-2 px-4 md:right-auto md:bottom-6 md:left-6 md:items-start md:px-0" aria-live="polite">
      {items.map((t) => (
        <ToastItem key={t.id} toast={t} />
      ))}
    </div>
  );
}

function ToastItem({ toast: t }: { toast: Toast }) {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(t.id), t.duration);
    return () => clearTimeout(timer);
  }, [t.id, t.duration]);
  return (
    <div
      role="status"
      className={cn(
        "pointer-events-auto flex max-w-[calc(100vw-2rem)] min-w-64 items-center gap-3 rounded-xl bg-foreground py-2.5 pr-2 pl-3.5 text-sm text-background shadow-lg animate-in fade-in slide-in-from-bottom-2",
        t.tone === "error" && "bg-destructive text-destructive-foreground",
      )}
    >
      {t.agent ? (
        <span className="flex size-6 shrink-0 items-center justify-center rounded-[7px] border border-background/30 text-xs font-semibold">{t.agent.displayName.slice(0, 1)}</span>
      ) : (
        <Check className="size-4 shrink-0 opacity-80" aria-hidden />
      )}
      <span className="min-w-0 flex-1">{t.agent ? `${t.agent.displayName}已代你${t.message}` : t.message}</span>
      {t.undo && (
        <button
          type="button"
          disabled={busy}
          className="shrink-0 rounded-md px-2 py-1 font-semibold underline-offset-2 hover:underline disabled:opacity-60"
          onClick={async () => {
            setBusy(true);
            try {
              await t.undo!();
            } finally {
              dismiss(t.id);
            }
          }}
        >
          {t.undoLabel ?? "撤销"}
        </button>
      )}
      <button type="button" aria-label="关闭" className="shrink-0 rounded-md p-1 opacity-70 hover:opacity-100" onClick={() => dismiss(t.id)}>
        <X className="size-4" />
      </button>
    </div>
  );
}
