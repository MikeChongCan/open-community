import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { Client } from "@terminus/client";
import { orpc } from "@/lib/api";
import { inputClass } from "@/components/ui/input";
import { ProgressBar } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

export type Gamification = Awaited<ReturnType<Client["gamification"]["get"]>>;
export type Level = Gamification["levels"][number];

export { levelTitle, levelUnlockText } from "@terminus/client";
import { levelTitle } from "@terminus/client";

/** The level number in a small dark disc, shown at the bottom-right of a member's avatar. */
export function LevelBadge({ level, size = "md", className }: { level: number; size?: "sm" | "md" | "lg"; className?: string }) {
  const { t } = useLingui();
  const label = t`Level ${level}`;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-foreground font-medium text-background tabular-nums ring-2 ring-background",
        "leading-none",
        // The disc grows only as far as large text needs, so it does not cover the avatar it sits on.
        size === "lg" ? "h-[max(24px,1.15em)] min-w-[max(24px,1.15em)] text-meta" : size === "md" ? "h-[max(18px,1.15em)] min-w-[max(18px,1.15em)] text-xs" : "h-[max(16px,1.15em)] min-w-[max(16px,1.15em)] text-xs",
        className,
      )}
      title={label}
      aria-label={label}
    >
      {level}
    </span>
  );
}

/** Levels, what they unlock and the viewer's points (cached; shared by the leaderboard, hover cards and gates). */
export function useGamification() {
  return useQuery({ ...orpc.gamification.get.queryOptions(), staleTime: 60_000 });
}

/** A level picker for gates (1 means everyone). */
export function LevelSelect({ label, value, onChange, disabled }: { label: ReactNode; value: number; onChange: (level: number) => void; disabled?: boolean }) {
  const { t } = useLingui();
  const g = useGamification();
  const levels = g.data?.levels ?? Array.from({ length: 9 }, (_, i) => ({ level: i + 1, name: t`Level ${i + 1}`, renamed: false, minPoints: 0 }));
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select className={inputClass} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
        {levels.map((l) => (
          <option key={l.level} value={l.level}>
            {l.level === 1 ? t`All members (any level)` : t`${levelTitle(l)} and above`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Level, points and the way to the next level (profile, leaderboard). */
export function LevelProgress({ level, points, className }: { level: number; points: number; className?: string }) {
  const { t } = useLingui();
  const g = useGamification();
  const levels = g.data?.levels;
  const current = levels?.[level - 1];
  const next = levels?.[level];
  const needed = next ? Math.max(0, next.minPoints - points) : 0;
  const nextLevel = next?.level;
  const percent = current && next ? Math.min(100, Math.round(((points - current.minPoints) / (next.minPoints - current.minPoints)) * 100)) : 100;
  return (
    <div className={cn("space-y-1.5", className)}>
      <p className="text-sm font-medium">{current ? levelTitle(current) : t`Level ${level}`}</p>
      <ProgressBar percent={percent} />
      <p className="text-meta text-muted-foreground">
        {next ? (
          <Trans>
            <Plural value={points} one="# point" other="# points" /> · {needed} more to reach level {nextLevel}
          </Trans>
        ) : (
          <Trans>
            <Plural value={points} one="# point" other="# points" /> · Top level reached
          </Trans>
        )}
      </p>
    </div>
  );
}
