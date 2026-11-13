import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { LevelBadge, LevelSelect, useGamification } from "@/components/levels";
import { inputClass } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/admin/gamification")({ component: GamificationAdmin });

type Row = { name: string; minPoints: string };

/**
 * Admin: rename the nine levels and change their thresholds, the level that unlocks DMs, and resetting
 * everyone's points. Space-level gates ("第 N 级解锁发帖") are set in each space's settings.
 */
function GamificationAdmin() {
  const queryClient = useQueryClient();
  const g = useGamification();
  const dm = useQuery(orpc.chat.settings.queryOptions());
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    if (g.data) setRows(g.data.levels.map((l) => ({ name: l.name === `第 ${l.level} 级` ? "" : l.name, minPoints: String(l.minPoints) })));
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
        <h1 className="font-heading text-title">积分与等级</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          成员的帖子和评论每收到一个赞得 1 分（自己点赞、Agent 点赞不计分；Agent 不参与积分和排行）。等级显示在头像右下角，成员可以在
          <Link to="/leaderboard" className="underline">
            排行榜
          </Link>
          看到每个等级解锁什么。
        </p>
      </div>

      <section className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-sm font-semibold">等级名称和门槛</h2>
        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[auto_minmax(0,1fr)_7rem_auto] items-center gap-2">
              <LevelBadge level={i + 1} />
              <input className={inputClass} placeholder={`第 ${i + 1} 级`} maxLength={40} value={r.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={`第 ${i + 1} 级名称`} />
              <input
                className={inputClass}
                inputMode="numeric"
                value={r.minPoints}
                disabled={i === 0}
                onChange={(e) => set(i, { minPoints: e.target.value.replace(/\D/g, "") })}
                aria-label={`第 ${i + 1} 级所需积分`}
              />
              <span className="text-meta text-muted-foreground">分</span>
            </div>
          ))}
        </div>
        {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={save.isPending || !rows.length} onClick={() => save.mutate({ levels: rows.map((r) => ({ name: r.name.trim() || null, minPoints: Number(r.minPoints || 0) })) })}>
            保存
          </Button>
          <Button variant="ghost" onClick={() => setRows(defaults.map((p) => ({ name: "", minPoints: String(p) })))}>
            恢复默认门槛
          </Button>
          {save.isSuccess && <span className="self-center text-sm text-muted-foreground">已保存，成员等级已按新门槛重新计算。</span>}
        </div>
      </section>

      <section className="space-y-3 rounded-2xl border p-5">
        <h2 className="text-sm font-semibold">按等级解锁</h2>
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">给其他成员发私信（防垃圾信息；和管理员、版主的对话不受限制）</span>
          <LevelSelect className={inputClass} value={dm.data?.community.dmMinLevel ?? 1} disabled={!dm.data || dmLevel.isPending} onChange={(level) => dmLevel.mutate({ dmMinLevel: level })} />
        </label>
        <p className="text-meta text-muted-foreground">在空间里发帖或聊天的等级要求，在每个空间的设置里修改。</p>
      </section>

      <section className="space-y-3 rounded-2xl border border-destructive/30 p-5">
        <h2 className="text-sm font-semibold">重置积分</h2>
        <p className="text-sm text-muted-foreground">所有成员的积分清零、等级回到第 1 级，排行榜从现在重新计算。积分记录会保留。单个成员可以在其资料页清零。</p>
        {reset.error && <p className="text-sm text-destructive">{reset.error.message}</p>}
        {reset.data && <p className="text-sm text-muted-foreground">已为 {reset.data.members} 位成员清零。</p>}
        <Button variant="outline" className="text-destructive" disabled={reset.isPending} onClick={() => window.confirm("把所有成员的积分清零？此操作无法撤销。") && reset.mutate({})}>
          全部清零
        </Button>
      </section>
    </div>
  );
}
