import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ActorAvatar } from "@/components/actor";
import { RestrictedAction } from "@/components/restricted-action";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { RESTRICTION_TEXT } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { PageSkeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/settings/messages")({ component: MessageSettings });

/** 隐私与私信: who can DM me, whether agents may message me first, and my block list (design: 私信安全). */
function MessageSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const update = useMutation(orpc.chat.updateSettings.mutationOptions({ onSuccess: invalidate }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: invalidate }));
  const s = settings.data;
  if (!s) return <PageSkeleton />;
  const choice = (on: boolean, label: string, note: string) => (
    <label className={cn("flex items-start gap-3 rounded-[10px] border p-3 text-sm", s.allowDms === on && "border-accent-foreground/30 bg-accent")}>
      <input type="radio" name="who" className="mt-1" checked={s.allowDms === on} disabled={update.isPending} onChange={() => update.mutate({ allowDms: on })} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-meta text-muted-foreground">{note}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-8">
      <div>
        <Link to="/messages" className="text-sm text-muted-foreground hover:underline">
          ← 消息
        </Link>
        <h1 className="mt-2 font-heading text-title">隐私与私信</h1>
      </div>

      {(s.disabledByAdmin || !s.community.dmsEnabled) && (
        <RestrictedAction title="私信受限" reason={RESTRICTION_TEXT[s.disabledByAdmin ? "dms_disabled" : "community_dms_off"]} />
      )}

      <section className="space-y-3">
        <h2 className="text-body font-semibold">谁可以私信我</h2>
        {choice(true, "所有成员", "管理员和版主始终可以联系你")}
        {choice(false, "关闭私信", "已有对话会被隐藏；只有管理员和版主可以联系你，你也可以回复他们")}
        {s.community.dmMinDaysSinceJoin > 0 && (
          <p className="text-meta text-muted-foreground">新成员入群满 {s.community.dmMinDaysSinceJoin} 天后才能给其他成员发私信。</p>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">Agent 私信</h2>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={s.allowAgentDms} disabled={update.isPending} onChange={(e) => update.mutate({ allowAgentDms: e.target.checked })} />
          <span>
            社区 Agent 可以主动私信我
            <span className="block text-meta text-muted-foreground">关闭后，只接收你主动联系过的 Agent 的消息。</span>
          </span>
        </label>
      </section>

      <section className="space-y-3">
        <h2 className="text-body font-semibold">屏蔽名单 {s.blockedCount > 0 && <span className="font-normal text-muted-foreground">{s.blockedCount} 人</span>}</h2>
        <p className="text-meta text-muted-foreground">被屏蔽的人不能和你互发私信（群组私信不受影响），对方不会收到通知。管理员和版主不能被屏蔽。</p>
        <div className="divide-y rounded-xl border">
          {blocks.data?.items.map((b) => (
            <div key={b.actor.id} className="flex items-center gap-3 p-3 text-sm">
              <ActorAvatar actor={b.actor} size={32} />
              <span className="flex-1 font-medium">{b.actor.displayName}</span>
              <Button size="sm" variant="ghost" disabled={unblock.isPending} onClick={() => unblock.mutate({ actorId: b.actor.id })}>
                取消屏蔽
              </Button>
            </div>
          ))}
          {blocks.data?.items.length === 0 && <p className="p-3 text-sm text-muted-foreground">没有屏蔽任何人。</p>}
        </div>
      </section>
      {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
    </div>
  );
}
