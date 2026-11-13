import { Popover } from "@base-ui/react/popover";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SmilePlus, ThumbsUp } from "lucide-react";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

type Summary = { emoji: string; count: number; reactedByMe: boolean };

/** The community's reaction set (like, celebrate, support, love, insightful, funny) and which are on. */
export function useReactionSet() {
  return useQuery({ ...orpc.reactions.settings.queryOptions(), staleTime: 5 * 60_000 });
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
  const queryClient = useQueryClient();
  const set = useReactionSet();
  const [open, setOpen] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const toggle = useMutation(
    orpc.reactions.toggle.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => alert(e.message) }),
  );
  const labels = new Map(set.data?.reactions.map((r) => [r.emoji, r.label]));
  const react = (emoji: string) => toggle.mutate({ subjectType, subjectId, emoji });
  const total = reactions.reduce((n, r) => n + r.count, 0);
  // Comments get a one-tap like (the community's first enabled reaction, 👍 by default) with its own count;
  // the other reactions given show as chips next to it.
  const enabled = set.data?.reactions.filter((r) => r.enabled);
  const primary = compact ? (enabled?.find((r) => r.key === "like") ?? enabled?.[0] ?? (set.data ? undefined : { emoji: "👍", label: "赞" })) : undefined;
  const mine = primary ? reactions.find((r) => r.emoji === primary.emoji) : undefined;
  const chips = primary ? reactions.filter((r) => r.emoji !== primary.emoji) : reactions;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {primary && (
        <button
          type="button"
          aria-pressed={!!mine?.reactedByMe}
          aria-label={mine?.reactedByMe ? `取消${primary.label}` : primary.label}
          onClick={() => react(primary.emoji)}
          className={cn(
            "inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-meta transition-colors hover:bg-muted",
            mine?.reactedByMe ? "font-semibold text-primary" : "text-muted-foreground",
          )}
        >
          <ThumbsUp className={cn("size-4", mine?.reactedByMe && "fill-current")} />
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
          aria-label="添加回应"
          className={cn("inline-flex h-7 items-center gap-1 rounded-full px-2 text-meta text-muted-foreground hover:bg-muted", compact && "px-1.5")}
        >
          <SmilePlus className="size-4" />
          {!compact && reactions.length === 0 && <span>回应</span>}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner sideOffset={6} align="start" className="z-50">
            <Popover.Popup className="flex gap-1 rounded-full border bg-background p-1 shadow-lg">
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
          查看回应
        </button>
      )}
      {breakdown && <ReactionBreakdownDialog subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </div>
  );
}

/** Counts per reaction; admins and moderators also see who reacted with what. */
function ReactionBreakdownDialog({ subjectType, subjectId, onClose }: { subjectType: "post" | "comment"; subjectId: string; onClose: () => void }) {
  const data = useQuery(orpc.reactions.breakdown.queryOptions({ input: { subjectType, subjectId } }));
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((i) => i.emoji === tab) ?? items[0];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="回应" description={data.data ? `${data.data.total} 人回应` : undefined}>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {items.map((i) => (
          <button
            key={i.emoji}
            type="button"
            role="tab"
            aria-selected={current?.emoji === i.emoji}
            onClick={() => setTab(i.emoji)}
            className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm", current?.emoji === i.emoji ? "bg-accent text-accent-foreground" : "hover:bg-muted")}
          >
            {i.emoji} <span className="text-muted-foreground">{i.label}</span> <span className="tabular-nums">{i.count}</span>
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
        data.data && <p className="text-meta text-muted-foreground">管理员和版主可以看到谁做了回应。</p>
      )}
    </Dialog>
  );
}
