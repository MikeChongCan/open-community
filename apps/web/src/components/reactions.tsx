import { Popover } from "@base-ui/react/popover";
import { useQuery } from "@tanstack/react-query";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { SmilePlus, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { selectedClass } from "@/components/ui/selected";
import { useReact } from "@/lib/toggles";

type Summary = { emoji: string; count: number; reactedByMe: boolean };

/** The community's reaction set (like, celebrate, support, love, insightful, funny) and which are on. */
export function useReactionSet() {
  return useQuery({ ...orpc.reactions.settings.queryOptions(), staleTime: 5 * 60_000 });
}

/** The like button's icon grows once when this click turns a like on; never on load, never when taking it back. */
export function useLikePop(on: boolean) {
  const [clicked, setClicked] = useState(false);
  return { className: cn(clicked && on && "animate-like"), arm: () => setClicked(!on), done: () => setClicked(false) };
}

/**
 * Reactions on a post or comment (design v0.4): the ones given so far as chips (tap to add or take back yours),
 * a picker with the reactions the community has on, and the breakdown (who reacted is for admins and moderators).
 * `showCounts` false: the post hides its like count from members.
 */
export function ReactionBar({
  subjectType,
  subjectId,
  reactions,
  showCounts = true,
  compact = false,
}: {
  subjectType: "post" | "comment";
  subjectId: string;
  reactions: Summary[];
  showCounts?: boolean;
  compact?: boolean;
}) {
  const { t } = useLingui();
  const set = useReactionSet();
  const [open, setOpen] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const send = useReact(subjectType, subjectId);
  const labels = new Map(set.data?.reactions.map((r) => [r.emoji, r.label]));
  const react = (emoji: string) => void send(emoji, !reactions.find((r) => r.emoji === emoji)?.reactedByMe);
  const total = reactions.reduce((n, r) => n + r.count, 0);
  // Comments get a one-tap like (the community's first enabled reaction, 👍 by default) with its own count;
  // the other reactions given show as chips next to it.
  const enabled = set.data?.reactions.filter((r) => r.enabled);
  const primary = compact ? (enabled?.find((r) => r.key === "like") ?? enabled?.[0] ?? (set.data ? undefined : { emoji: "👍", label: t({ message: "Like", context: "reaction" }) })) : undefined;
  const label = primary?.label ?? "";
  const mine = primary ? reactions.find((r) => r.emoji === primary.emoji) : undefined;
  const chips = primary ? reactions.filter((r) => r.emoji !== primary.emoji) : reactions;
  const pop = useLikePop(!!mine?.reactedByMe);

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {primary && (
        <button
          type="button"
          aria-pressed={!!mine?.reactedByMe}
          title={label}
          onClick={() => {
            pop.arm();
            react(primary.emoji);
          }}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-meta transition-colors hover:bg-muted",
            mine?.reactedByMe ? "font-semibold text-primary" : "text-muted-foreground",
          )}
        >
          <ThumbsUp className={cn("size-4", mine?.reactedByMe && "fill-current", pop.className)} onAnimationEnd={pop.done} />
          <span className="sr-only">{label}</span>
          {showCounts && !!mine?.count && <span className="tabular-nums">{mine.count}</span>}
        </button>
      )}
      {chips.map((r) => (
        <button
          key={r.emoji}
          type="button"
          title={labels.get(r.emoji) ?? r.emoji}
          aria-pressed={r.reactedByMe}
          onClick={() => react(r.emoji)}
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-full border px-2 text-meta transition-colors",
            r.reactedByMe ? "border-primary/40 bg-accent text-accent-foreground" : "border-border hover:bg-muted",
          )}
        >
          <span>{r.emoji}</span>
          {showCounts && <span className="tabular-nums">{r.count}</span>}
        </button>
      ))}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={t`Add a reaction`}
          className={cn("inline-flex h-7 items-center gap-1 rounded-full px-2 text-meta text-muted-foreground hover:bg-muted", compact && "px-1.5")}
        >
          <SmilePlus className="size-4" />
          {!compact && reactions.length === 0 && (
            <span>
              <Trans context="verb">React</Trans>
            </span>
          )}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="start" className="z-50">
            <Popover.Popup className="flex gap-1 rounded-full border bg-popover p-1 shadow-float">
              {set.data?.reactions
                .filter((r) => r.enabled)
                .map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    title={r.label}
                    aria-label={r.label}
                    onClick={() => {
                      react(r.emoji);
                      setOpen(false);
                    }}
                    className="flex size-9 items-center justify-center rounded-full text-lg transition-transform hover:scale-110 hover:bg-muted"
                  >
                    {r.emoji}
                  </button>
                ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {showCounts && total > 0 && (
        <button type="button" className="text-meta text-muted-foreground hover:underline" onClick={() => setBreakdown(true)}>
          <Trans>See reactions</Trans>
        </button>
      )}
      {breakdown && <ReactionBreakdownDialog subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </div>
  );
}

/** Counts per reaction; admins and moderators also see who reacted with what. */
function ReactionBreakdownDialog({ subjectType, subjectId, onClose }: { subjectType: "post" | "comment"; subjectId: string; onClose: () => void }) {
  const { t } = useLingui();
  const data = useQuery(orpc.reactions.breakdown.queryOptions({ input: { subjectType, subjectId } }));
  // Null while a post's likes are hidden.
  const total = data.data?.total ?? null;
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((i) => i.emoji === tab) ?? items[0];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t`Reactions`} description={total !== null ? plural(total, { one: "# person reacted", other: "# people reacted" }) : undefined}>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {items.map((i) => (
          <button
            key={i.emoji}
            type="button"
            role="tab"
            aria-selected={current?.emoji === i.emoji}
            onClick={() => setTab(i.emoji)}
            className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm", current?.emoji === i.emoji ? selectedClass : "hover:bg-muted")}
          >
            {i.emoji} <span className={cn(current?.emoji !== i.emoji && "text-muted-foreground")}>{i.label}</span> <span className="tabular-nums">{i.count}</span>
          </button>
        ))}
      </div>
      {current?.people ? (
        <ul className="space-y-2">
          {current.people.map((a) => (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <ActorAvatar actor={a} size={28} /> {a.displayName}
            </li>
          ))}
        </ul>
      ) : (
        data.data && <p className="text-meta text-muted-foreground">
            <Trans>Admins and moderators can see who reacted.</Trans>
          </p>
      )}
    </Dialog>
  );
}
