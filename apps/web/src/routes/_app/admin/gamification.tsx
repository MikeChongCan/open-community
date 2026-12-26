import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { LevelBadge, LevelSelect, useGamification } from "@/components/levels";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/admin/gamification")({ component: GamificationAdmin });

type Row = { name: string; minPoints: string };

/**
 * Admin: rename the nine levels and change their thresholds, the level that unlocks DMs, and resetting
 * everyone's points. Space-level gates ("level N unlocks posting") are set in each space's settings.
 */
function GamificationAdmin() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const g = useGamification();
  const dm = useQuery(orpc.chat.settings.queryOptions());
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    if (g.data) setRows(g.data.levels.map((l) => ({ name: l.renamed ? l.name : "", minPoints: String(l.minPoints) })));
  }, [g.data]);
  const invalidate = () => queryClient.invalidateQueries();
  const save = useMutation(orpc.gamification.updateSettings.mutationOptions({ onSuccess: invalidate }));
  const dmLevel = useMutation(orpc.chat.updateCommunitySettings.mutationOptions({ onSuccess: invalidate }));
  const reset = useMutation(orpc.gamification.resetPoints.mutationOptions({ onSuccess: invalidate }));
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const defaults = [0, 5, 20, 65, 155, 515, 2015, 8015, 33015];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Points and levels</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            Members earn 1 point for each like on their posts and comments (likes from themselves or from Agents don't count; Agents don't earn points or appear in rankings). The level shows at the bottom-right of the avatar, and members can see what each level unlocks on the{" "}
            <Link to="/leaderboard" className="underline">
              leaderboard
            </Link>
            .
          </Trans>
        </p>
      </div>

      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-sm font-semibold">
          <Trans>Level names and thresholds</Trans>
        </h2>
        <div className="space-y-2">
          {rows.map((r, i) => {
            const level = i + 1;
            return (
            <div key={i} className="grid grid-cols-[auto_minmax(0,1fr)_minmax(4rem,7rem)_auto] items-center gap-2">
              <LevelBadge level={i + 1} />
              <input className={inputClass} placeholder={t`Level ${level}`} maxLength={40} value={r.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={t`Level ${level} name`} />
              <input
                className={inputClass}
                inputMode="numeric"
                value={r.minPoints}
                disabled={i === 0}
                onChange={(e) => set(i, { minPoints: e.target.value.replace(/\D/g, "") })}
                aria-label={t`Points required for level ${level}`}
              />
              <span className="text-meta text-muted-foreground">
                <Trans comment="Unit after a points threshold field">points</Trans>
              </span>
            </div>
            );
          })}
        </div>
        {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={save.isPending || !rows.length} onClick={() => save.mutate({ levels: rows.map((r) => ({ name: r.name.trim() || null, minPoints: Number(r.minPoints || 0) })) })}>
            <Trans>Save</Trans>
          </Button>
          <Button variant="ghost" onClick={() => setRows(defaults.map((p) => ({ name: "", minPoints: String(p) })))}>
            <Trans>Restore default thresholds</Trans>
          </Button>
          {save.isSuccess && (
            <span className="self-center text-sm text-muted-foreground">
              <Trans>Saved. Member levels were recalculated with the new thresholds.</Trans>
            </span>
          )}
        </div>
      </section>

      <section className="space-y-3 rounded-xl border p-5">
        <h2 className="text-sm font-semibold">
          <Trans>Unlocks by level</Trans>
        </h2>
        <LevelSelect label={<Trans>Send direct messages to other members (prevents spam; conversations with admins and moderators are not restricted)</Trans>} value={dm.data?.community.dmMinLevel ?? 1} disabled={!dm.data || dmLevel.isPending} onChange={(level) => dmLevel.mutate({ dmMinLevel: level })} />
        <p className="text-meta text-muted-foreground">
          <Trans>Level requirements for posting or chatting in a space are set in each space's settings.</Trans>
        </p>
      </section>

      <section className="space-y-3 rounded-xl border border-destructive/30 p-5">
        <h2 className="text-sm font-semibold">
          <Trans>Reset points</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Sets every member's points to zero and their level back to level 1, and the leaderboard starts over from now. The points history is kept. To reset a single member, use their profile page.</Trans>
        </p>
        {reset.error && <p className="text-sm text-destructive">{reset.error.message}</p>}
        {reset.data && (
          <p className="text-sm text-muted-foreground">
            <Plural value={reset.data.members} one="Reset points for # member." other="Reset points for # members." />
          </p>
        )}
        <Button variant="outline" className="text-destructive" disabled={reset.isPending} onClick={async () => (await askToConfirm({ title: t`Reset every member's points to zero?`, description: t`This can't be undone.`, action: t`Reset all points` })) && reset.mutate({})}>
          <Trans>Reset all</Trans>
        </Button>
      </section>
    </div>
  );
}
