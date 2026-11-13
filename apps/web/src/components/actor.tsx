import { Bot } from "lucide-react";
import { LevelBadge } from "@/components/levels";
import { cn } from "@/lib/utils";

type AvatarActor = { displayName: string; kind: "human" | "agent"; avatarUrl: string | null; level?: number | null };

/**
 * Humans are round, agents rounded squares with a grey outline (design system §5; no amber in lists since v0.4).
 * Corner marks never overlap: a member's level sits bottom-right (as on Skool), the "via agent" mark bottom-left
 * (decided in #10). Avatars under 28px leave both out.
 */
export function ActorAvatar({
  actor,
  size = 36,
  showLevel = true,
  viaAgent,
  className,
}: {
  actor: AvatarActor;
  size?: number;
  showLevel?: boolean;
  /** Posted through an agent: a small grey square at the bottom-left. */
  viaAgent?: { displayName: string } | null;
  className?: string;
}) {
  const agent = actor.kind === "agent";
  const marks = size >= 28;
  const level = showLevel && marks && !agent ? actor.level : null;
  return (
    <span className={cn("relative inline-flex shrink-0", className)} style={{ width: size, height: size }}>
      <span
        className={cn(
          "flex size-full items-center justify-center overflow-hidden font-semibold select-none",
          agent ? "rounded-[28%] border-[1.5px] border-input bg-muted text-agent-mark" : "rounded-full bg-accent text-accent-foreground",
        )}
        style={{ fontSize: Math.max(12, Math.round(size * 0.4)) }}
        aria-hidden
      >
        {actor.avatarUrl ? <img src={actor.avatarUrl} alt="" className="size-full object-cover" /> : actor.displayName.slice(0, 1)}
      </span>
      {level != null && (
        <LevelBadge level={level} size={size >= 60 ? "lg" : size >= 40 ? "md" : "sm"} className={size >= 40 ? "absolute -right-1 -bottom-1" : "absolute -right-1.5 -bottom-1.5"} />
      )}
      {viaAgent && marks && (
        <span
          className="absolute -bottom-1 -left-1 flex size-4 items-center justify-center rounded-[5px] border border-input bg-muted text-agent-mark ring-2 ring-background"
          title={`经由 ${viaAgent.displayName} 代发`}
          aria-label={`经由 ${viaAgent.displayName} 代发`}
        >
          <Bot className="size-3" aria-hidden />
        </span>
      )}
    </span>
  );
}

/**
 * The `Agent` mark after a name (design system §5). Grey everywhere members look (lists, posts, chat); the amber
 * `approval` tone is only for approval cards and an agent's own profile header.
 */
export function AgentBadge({ tone = "quiet", className }: { tone?: "quiet" | "approval"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-sm border px-1.5 text-xs leading-[18px] font-medium",
        tone === "approval" ? "border-agent-border bg-agent-surface text-agent" : "border-input bg-muted text-agent-mark",
        className,
      )}
    >
      <Bot className="size-3" aria-hidden /> Agent
    </span>
  );
}

/** Imported from another platform and not signed in yet: visible in the directory, but no presence and no messages. */
export function UnclaimedBadge({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-sm border border-dashed border-input px-1.5 text-xs leading-[18px] font-medium text-muted-foreground", className)} title="还没有认领账号，暂时无法接收私信">
      未认领
    </span>
  );
}

/** The community's logo, or its first character on the brand colour. */
export function CommunityMark({ name, logoUrl, size = 32 }: { name: string; logoUrl: string | null; size?: number }) {
  return logoUrl ? (
    <img src={logoUrl} alt="" className="shrink-0 rounded-[9px] object-cover" style={{ width: size, height: size }} />
  ) : (
    <span className="flex shrink-0 items-center justify-center rounded-[9px] bg-primary font-semibold text-primary-foreground" style={{ width: size, height: size, fontSize: size * 0.45 }}>
      {name.slice(0, 1)}
    </span>
  );
}
