import { useQuery } from "@tanstack/react-query";
import type { Client } from "@terminus/client";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

export type Gamification = Awaited<ReturnType<Client["gamification"]["get"]>>;
export type Level = Gamification["levels"][number];

export { levelTitle, levelUnlockText } from "@terminus/client";
import { levelTitle } from "@terminus/client";

/** The level number in a small dark disc, shown at the bottom-right of a member's avatar. */
export function LevelBadge({ level, size = "md", className }: { level: number; size?: "sm" | "md" | "lg"; className?: string }) {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full bg-foreground font-medium text-background tabular-nums ring-2 ring-background",
        size === "lg" ? "size-6 text-meta" : size === "md" ? "size-[18px] text-xs leading-none" : "size-4 text-xs leading-none",
        className,
      )}
      title={`第 ${level} 级`}
      aria-label={`第 ${level} 级`}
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
export function LevelSelect({ value, onChange, disabled, className }: { value: number; onChange: (level: number) => void; disabled?: boolean; className?: string }) {
  const g = useGamification();
  const levels = g.data?.levels ?? Array.from({ length: 9 }, (_, i) => ({ level: i + 1, name: `第 ${i + 1} 级`, minPoints: 0 }));
  return (
    <select className={className} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
      {levels.map((l) => (
        <option key={l.level} value={l.level}>
          {l.level === 1 ? "所有成员（不限等级）" : `${levelTitle(l)}及以上`}
        </option>
      ))}
    </select>
  );
}

/** Level, points and the way to the next level (profile, leaderboard). */
export function LevelProgress({ level, points, className }: { level: number; points: number; className?: string }) {
  const g = useGamification();
  const levels = g.data?.levels;
  const current = levels?.[level - 1];
  const next = levels?.[level];
  const pct = current && next ? Math.min(100, Math.round(((points - current.minPoints) / (next.minPoints - current.minPoints)) * 100)) : 100;
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-medium">{current ? levelTitle(current) : `第 ${level} 级`}</span>
        <span className="text-meta text-muted-foreground">
          {points} 积分{next ? ` · 再得 ${Math.max(0, next.minPoints - points)} 分升到第 ${next.level} 级` : " · 已是最高级"}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full rounded-full bg-foreground" style={{ width: `${Math.max(pct, 2)}%` }} />
      </div>
    </div>
  );
}
