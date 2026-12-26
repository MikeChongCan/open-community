import { NOTIFICATION_CHANNEL_LABELS } from "@terminus/client";
import { useLingui } from "@lingui/react/macro";
import { Lock } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type Channel = keyof typeof NOTIFICATION_CHANNEL_LABELS;
export type Channels = Record<Channel, boolean>;
export const CHANNELS = Object.keys(NOTIFICATION_CHANNEL_LABELS) as Channel[];

export type MatrixRow = {
  key: string;
  label: ReactNode;
  description?: ReactNode;
  value: Channels;
  /** Channels that cannot be turned off (system notifications: in-app and email). */
  locked?: Channel[];
  /** "Mixed" state for a row that sets several others (all spaces, a space group). */
  mixed?: Channel[];
  /** Shown after the label, e.g. "Default" when the row is inherited. */
  note?: ReactNode;
  emphasis?: boolean;
};

/** The preference matrix: rows × in-app / email / push, used by members and by admins for defaults. */
export function NotificationMatrix({
  rows,
  disabled,
  onChange,
}: {
  rows: MatrixRow[];
  disabled?: boolean;
  onChange: (row: MatrixRow, channel: Channel, value: boolean) => void;
}) {
  const { t } = useLingui();
  return (
    <div className="overflow-hidden rounded-xl border" role="table">
      <div role="row" className="grid grid-cols-[minmax(0,1fr)_repeat(3,4rem)] items-center gap-2 border-b bg-sidebar px-4 py-2 text-meta text-muted-foreground">
        <span role="columnheader" />
        {CHANNELS.map((c) => (
          <span key={c} role="columnheader" className="text-center leading-tight break-words">
            {NOTIFICATION_CHANNEL_LABELS[c]}
          </span>
        ))}
      </div>
      {rows.map((row) => (
        <div key={row.key} role="row" className={cn("grid grid-cols-[minmax(0,1fr)_repeat(3,4rem)] items-center gap-2 border-b px-4 py-3 last:border-b-0", row.emphasis && "bg-muted/50")}>
          <div role="cell" className="min-w-0 text-sm">
            <span className={cn(row.emphasis ? "font-semibold" : "font-medium")}>{row.label}</span>
            {row.note && <span className="ml-2 text-meta text-muted-foreground">{row.note}</span>}
            {row.description && <span className="block text-meta text-muted-foreground">{row.description}</span>}
          </div>
          {CHANNELS.map((c) => {
            const locked = row.locked?.includes(c);
            const channel = NOTIFICATION_CHANNEL_LABELS[c];
            return (
              <label key={c} role="cell" className="flex h-11 items-center justify-center" title={locked ? t`System notifications can't be turned off` : undefined}>
                {locked ? (
                  <Lock className="size-4 text-muted-foreground" aria-label={t`${channel}: can't be turned off`} />
                ) : (
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label={`${typeof row.label === "string" ? row.label : ""} ${NOTIFICATION_CHANNEL_LABELS[c]}`}
                    checked={row.value[c]}
                    ref={(el) => {
                      if (el) el.indeterminate = !!row.mixed?.includes(c);
                    }}
                    disabled={disabled}
                    onChange={(e) => onChange(row, c, e.target.checked)}
                  />
                )}
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** A row that stands for several spaces: on when all are on, mixed when some are. */
export function aggregate(values: Channels[]): { value: Channels; mixed: Channel[] } {
  const value = {} as Channels;
  const mixed: Channel[] = [];
  for (const c of CHANNELS) {
    const on = values.filter((v) => v[c]).length;
    value[c] = values.length > 0 && on === values.length;
    if (on > 0 && on < values.length) mixed.push(c);
  }
  return { value, mixed };
}
