import { Trans, useLingui } from "@lingui/react/macro";
import type { Topic } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { chipClass } from "@/components/ui/chip";

/** Topic chips: a filter (single, with "All") or a multi-select for a post (at most 5). */
export function TopicChips({
  topics,
  selected,
  onChange,
  multiple = false,
  canUseAdminOnly = false,
  max = 5,
}: {
  topics: Topic[];
  selected: string[];
  onChange: (ids: string[]) => void;
  multiple?: boolean;
  /** Admin-only topics are offered to moderators (and kept when already chosen). */
  canUseAdminOnly?: boolean;
  max?: number;
}) {
  const chip = (on: boolean) => cn(chipClass(on), "h-8 shrink-0 px-3 text-meta font-medium whitespace-nowrap");
  const { t: tr } = useLingui();
  const usable = topics.filter((t) => canUseAdminOnly || !t.adminOnly || selected.includes(t.id));
  if (!multiple) {
    return (
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label={tr`Filter by topic`}>
        <button type="button" className={chip(selected.length === 0)} onClick={() => onChange([])}>
          <Trans context="filter">All</Trans>
        </button>
        {topics.map((t) => (
          <button key={t.id} type="button" className={chip(selected[0] === t.id)} onClick={() => onChange([t.id])}>
            {t.name}
          </button>
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={tr`Topics`}>
      {usable.map((t) => {
        const on = selected.includes(t.id);
        return (
          <button
            key={t.id}
            type="button"
            aria-pressed={on}
            className={chip(on)}
            disabled={!on && selected.length >= max}
            onClick={() => onChange(on ? selected.filter((id) => id !== t.id) : [...selected, t.id])}
          >
            {t.name}
            {t.adminOnly && <span className="ml-1 opacity-70">
                · <Trans>Admins only</Trans>
              </span>}
          </button>
        );
      })}
    </div>
  );
}
