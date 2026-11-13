import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { ErrorState } from "@/components/ui/states";

/** `?actorId=` lets admins look at another member's access. */
export const Route = createFileRoute("/_app/access")({
  validateSearch: (search: Record<string, unknown>) => ({ actorId: typeof search.actorId === "string" ? search.actorId : undefined }),
  component: Access,
});

const SOURCE: Record<string, string> = { manual: "手动加入", access_group: "访问组", import: "迁移导入" };
const GRANT: Record<string, string> = { manual: "管理员添加", default: "默认访问", invite: "邀请链接", import: "迁移导入", paywall: "付费" };

function historyLabel(action: string, group: string | undefined) {
  switch (action) {
    case "accessGroups.addMember":
      return `加入访问组「${group}」`;
    case "accessGroups.removeMember":
      return `移出访问组「${group}」`;
    case "accessGroups.setSpaces":
      return `访问组「${group}」的空间有调整`;
    case "accessGroups.delete":
      return `访问组「${group}」已删除`;
    case "spaces.join":
      return "自行加入空间";
    case "spaces.leave":
      return "退出空间";
    case "join.approve":
      return "入群申请通过";
    default:
      return action;
  }
}

const date = (d: Date) => d.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });

function Access() {
  const { actorId } = Route.useSearch();
  const queryClient = useQueryClient();
  const mine = useQuery({ ...orpc.access.mine.queryOptions(), enabled: !actorId });
  const other = useQuery({ ...orpc.access.member.queryOptions({ input: { actorId: actorId! } }), enabled: !!actorId });
  const access = actorId ? other : mine;
  const leave = useMutation(orpc.spaces.leave.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const data = access.data;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">{actorId ? `${data?.actor.displayName ?? ""} 的访问权限` : "我的访问权限"}</h1>
        <p className="mt-1 text-sm text-muted-foreground">每个空间的访问来源。通过访问组获得的空间不能自行退出，由管理员调整访问组。</p>
      </div>
      {access.error && <ErrorState error={access.error} onRetry={() => access.refetch()} />}

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">空间</h2>
        {data?.spaces.length === 0 && <p className="text-sm text-muted-foreground">还没有加入任何空间。</p>}
        {data?.spaces.map((row) => (
          <div key={row.space.id} className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
            <div className="min-w-0">
              <Link to="/spaces/$spaceId" params={{ spaceId: row.space.id }} className="font-medium hover:underline">
                {row.space.emoji ?? "#"} {row.space.name}
              </Link>
              <div className="text-muted-foreground">
                {row.accessGroups.length
                  ? `通过访问组：${row.accessGroups.map((g) => g.name).join("、")}`
                  : SOURCE[row.source]}
                {row.source === "manual" && row.accessGroups.length > 0 && "（也手动加入过）"} · {date(row.joinedAt)}
              </div>
            </div>
            {!actorId &&
              (row.canLeave ? (
                <Button size="sm" variant="outline" disabled={leave.isPending} onClick={() => leave.mutate({ spaceId: row.space.id })}>
                  退出
                </Button>
              ) : (
                <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Lock className="size-3" /> 由访问组授予
                </span>
              ))}
          </div>
        ))}
        {leave.error && <p className="text-sm text-destructive">{leave.error.message}</p>}
      </section>

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">访问组</h2>
        {data?.accessGroups.length === 0 && <p className="text-sm text-muted-foreground">不在任何访问组中。</p>}
        {data?.accessGroups.map((g) => (
          <div key={g.id} className="rounded-lg border p-3 text-sm">
            <span className="font-medium">{g.name}</span>
            <span className="text-muted-foreground">
              {" "}
              · {GRANT[g.source]} · {date(g.addedAt)}
            </span>
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="text-h2 font-semibold">变更记录</h2>
        {data?.history.length === 0 && <p className="text-sm text-muted-foreground">暂无记录。</p>}
        {data?.history.map((h) => (
          <div key={h.id} className="rounded-lg border p-3 text-sm">
            <div className="flex justify-between gap-2">
              <span className="font-medium">{historyLabel(h.action, h.accessGroup?.name)}</span>
              <span className="shrink-0 text-muted-foreground">{date(h.at)}</span>
            </div>
            {h.gained.length > 0 && <div className="text-muted-foreground">获得：{h.gained.map((x) => x.name).join("、")}</div>}
            {h.lost.length > 0 && <div className="text-muted-foreground">失去：{h.lost.map((x) => x.name).join("、")}</div>}
            {h.by && (
              <div className="text-xs text-muted-foreground">
                操作人：{h.by.displayName}
                {h.by.kind === "agent" && "（Agent）"}
                {h.viaAgent && ` · 经由 ${h.viaAgent.displayName} 代办`}
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
