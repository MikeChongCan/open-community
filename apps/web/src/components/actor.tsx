import { Bot } from "lucide-react";
import { Trans, useLingui } from "@lingui/react/macro";
import { avatarFill, avatarInitials } from "@terminus/client";
import { useState } from "react";
import { LevelBadge } from "@/components/levels";
import { Badge } from "@/components/ui/badge";
import { cn, firstChar } from "@/lib/utils";

/** The image to draw: none once it has failed to load. Kept by URL, so a new image gets its own try. */
function useImage(url: string | null) {
  const [broken, setBroken] = useState<string | null>(null);
  return { src: url && url !== broken ? url : undefined, onError: () => setBroken(url) };
}

type AvatarActor = { displayName: string; kind: "human" | "agent"; avatarUrl: string | null; level?: number | null };

/**
 * Humans are round, agents rounded squares with a grey outline (design system §5; no amber in lists since v0.4).
 * A member's level sits bottom-right, only where rank is the subject: profile, hover card, leaderboard (`showLevel`).
 * The "via agent" mark sits bottom-left; the two never overlap. Avatars under 28px leave both out.
 */
export function ActorAvatar({
  actor,
  size = 36,
  showLevel = false,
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
  const { t } = useLingui();
  const agent = actor.kind === "agent";
  const viaName = viaAgent?.displayName;
  const viaLabel = t`via ${viaName}`;
  const marks = size >= 28;
  const level = showLevel && marks && !agent ? actor.level : null;
  const photo = useImage(actor.avatarUrl);
  return (
    <span className={cn("relative inline-flex shrink-0 align-top", className)} style={{ width: size, height: size }}>
      <span
        className={cn(
          "flex size-full items-center justify-center overflow-hidden font-semibold select-none",
          agent ? "rounded-[28%] border-[1.5px] border-input bg-muted text-agent-mark" : "rounded-full text-white",
        )}
        style={{ fontSize: Math.round(size * 0.4), ...(agent || photo.src ? {} : { backgroundColor: avatarFill(actor.displayName) }) }}
        aria-hidden
      >
        {photo.src ? (
          <img {...photo} alt="" className="size-full object-cover" />
        ) : agent ? (
          firstChar(actor.displayName)
        ) : (
          avatarInitials(actor.displayName)
        )}
      </span>
      {level != null && (
        <LevelBadge level={level} size={size >= 60 ? "lg" : size >= 40 ? "md" : "sm"} className={size >= 40 ? "absolute -right-1 -bottom-1" : "absolute -right-1.5 -bottom-1.5"} />
      )}
      {viaAgent && marks && (
        <span
          className="absolute -bottom-1 -left-1 flex size-4 items-center justify-center rounded-sm border border-input bg-muted text-agent-mark ring-2 ring-background"
          title={viaLabel}
          aria-label={viaLabel}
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
    <Badge tone={tone === "approval" ? "approval" : "neutral"} className={cn(tone === "quiet" && "text-agent-mark", className)}>
      <Bot className="size-3" aria-hidden /> Agent
    </Badge>
  );
}

/** Imported from another platform and not signed in yet: visible in the directory, but no presence and no messages. */
export function UnclaimedBadge({ className }: { className?: string }) {
  const { t } = useLingui();
  return (
    <Badge className={className} title={t`This account hasn't been claimed yet, so it can't receive messages`}>
      <Trans>Unclaimed</Trans>
    </Badge>
  );
}

/** The community's logo, or its first character on the brand colour. */
export function CommunityMark({ name, logoUrl, size = 32 }: { name: string; logoUrl: string | null; size?: number }) {
  const logo = useImage(logoUrl);
  return logo.src ? (
    <img {...logo} alt="" className="shrink-0 rounded-lg object-cover" style={{ width: size, height: size }} />
  ) : (
    <span className="flex shrink-0 items-center justify-center rounded-lg bg-primary font-semibold text-primary-foreground" style={{ width: size, height: size, fontSize: size * 0.45 }} aria-hidden>
      {firstChar(name)}
    </span>
  );
}
