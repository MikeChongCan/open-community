import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { MapPin, Plus, Search, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { FILTER_OP_LABELS, flatPages, pageOptions } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { AgentBadge, FollowButton, inputClass, MemberTags, OnlineDot, UnclaimedBadge } from "@/components/members";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/members/")({ component: Directory });

type Op = keyof typeof FILTER_OP_LABELS;
type Filter = { key: string; op: Op; value: string };
const needsValue = (op: Op) => op !== "empty" && op !== "not_empty";

/** 成员目录 (design v0.4 §8): search, filters that all must hold, "只看 Agent", member cards; "附近的人" sorted by distance. */
function Directory() {
  const settings = useQuery(orpc.directory.settings.queryOptions());
  const [tab, setTab] = useState<"all" | "nearby">("all");
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<Filter[]>([]);
  const available = settings.data?.available ?? [];
  // Start from the admin's default filters (values left empty until the member picks one).
  useEffect(() => {
    if (!settings.data) return;
    setFilters(
      settings.data.defaultFilters.flatMap((key) => {
        const def = settings.data.available.find((a) => a.key === key);
        return def ? [{ key, op: def.ops[0]!, value: "" }] : [];
      }),
    );
  }, [settings.data]);
  const active = filters.filter((f) => !needsValue(f.op) || f.value.trim());
  const agentsOnly = active.some((f) => f.key === "kind" && f.op === "is" && f.value === "agent");
  const toggleAgents = () =>
    setFilters(agentsOnly ? filters.filter((f) => f.key !== "kind") : [...filters.filter((f) => f.key !== "kind"), { key: "kind", op: "is", value: "agent" }]);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-heading text-title">成员</h1>
        <div className="flex gap-1">
          <Button size="sm" variant={tab === "all" ? "secondary" : "ghost"} onClick={() => setTab("all")}>
            全部成员
          </Button>
          <Button size="sm" variant={tab === "nearby" ? "secondary" : "ghost"} onClick={() => setTab("nearby")}>
            <MapPin /> 附近的人
          </Button>
        </div>
      </div>
      {tab === "nearby" ? (
        <Nearby />
      ) : (
        <>
          <div className="flex gap-2">
            <label className="relative flex-1">
              <Search className="absolute top-2.5 left-3 size-4 text-muted-foreground" />
              <input className={cn(inputClass, "pl-9")} placeholder="搜索名字、用户名或一句话介绍" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <Button variant={agentsOnly ? "secondary" : "outline"} onClick={toggleAgents}>
              只看 Agent
            </Button>
          </div>
          <div className="space-y-2">
            {filters.map((f, i) => {
              const def = available.find((a) => a.key === f.key);
              const set = (patch: Partial<Filter>) => setFilters(filters.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              return (
                <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <select className={cn(inputClass, "w-auto")} value={f.key} onChange={(e) => {
                    const next = available.find((a) => a.key === e.target.value)!;
                    set({ key: next.key, op: next.ops[0]!, value: "" });
                  }}>
                    {available.map((a) => (
                      <option key={a.key} value={a.key}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                  <select className={cn(inputClass, "w-auto")} value={f.op} onChange={(e) => set({ op: e.target.value as Op })}>
                    {(def?.ops ?? []).map((op) => (
                      <option key={op} value={op}>
                        {FILTER_OP_LABELS[op]}
                      </option>
                    ))}
                  </select>
                  {needsValue(f.op) &&
                    (def?.options.length ? (
                      <select className={cn(inputClass, "w-auto")} value={f.value} onChange={(e) => set({ value: e.target.value })}>
                        <option value="">请选择</option>
                        {def.options.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input className={cn(inputClass, "w-40")} value={f.value} onChange={(e) => set({ value: e.target.value })} />
                    ))}
                  <Button size="icon" variant="ghost" aria-label="移除筛选" onClick={() => setFilters(filters.filter((_, j) => j !== i))}>
                    <X />
                  </Button>
                </div>
              );
            })}
            {available.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setFilters([...filters, { key: available[0]!.key, op: available[0]!.ops[0]!, value: "" }])}>
                <Plus /> 添加筛选条件
              </Button>
            )}
          </div>
          <MemberList q={q} filters={active} />
        </>
      )}
    </div>
  );
}

function MemberList({ q, filters }: { q: string; filters: Filter[] }) {
  const list = useInfiniteQuery(
    orpc.directory.list.infiniteOptions({
      input: (cursor) => ({ q: q.trim() || undefined, filters: filters.map((f) => ({ key: f.key, op: f.op, value: needsValue(f.op) ? f.value.trim() : undefined })), limit: 60, cursor }),
      ...pageOptions, select: flatPages,
    }),
  );
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (!list.data) return <SkeletonList variant="tiles" count={4} />;
  if (list.data.items.length === 0) {
    return <EmptyState icon={Users} title="没有符合条件的成员" description={filters.length || q ? "试试减少筛选条件或换个关键词。" : "邀请朋友加入，他们会出现在这里。"} />;
  }
  return (
    <>
    <div className="grid gap-3 sm:grid-cols-2">
      {list.data.items.map((m) => (
        <div key={m.actor.id} className="flex items-start gap-3 rounded-2xl border p-4">
          <span className="relative">
            <ActorAvatar actor={m.actor} size={44} />
            {/* The level takes the bottom-right corner, so presence sits top-right. */}
            {m.actor.kind === "human" && !m.actor.unclaimed && <OnlineDot online={m.online} className="absolute top-0 right-0 size-2.5 ring-2 ring-background" />}
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Link to="/members/$actorId" params={{ actorId: m.actor.id }} className="truncate font-medium hover:underline">
                {m.actor.displayName}
              </Link>
              {m.actor.kind === "agent" && <AgentBadge />}
              {m.actor.unclaimed && <UnclaimedBadge />}
            </div>
            {m.actor.headline && <p className="truncate text-meta text-muted-foreground">{m.actor.headline}</p>}
            <MemberTags tags={m.actor.tags} />
          </div>
          <FollowButton actorId={m.actor.id} following={m.isFollowing} />
        </div>
      ))}
    </div>
    <LoadMore query={list} />
    </>
  );
}

/** "Near me" (P2): a list sorted by distance from my location, or from the browser's position. */
function Nearby() {
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const nearby = useQuery({ ...orpc.directory.nearby.queryOptions({ input: { ...(point ?? {}), limit: 50 } }), retry: false });
  const locate = () => navigator.geolocation?.getCurrentPosition((p) => setPoint({ lat: p.coords.latitude, lng: p.coords.longitude }));
  return (
    <div className="space-y-3">
      {nearby.error && (
        <div className="space-y-3 rounded-2xl border p-5 text-sm">
          <p>在个人资料里填写所在地并记录坐标后，就能看到附近的成员。</p>
          <div className="flex gap-2">
            <Button size="sm" nativeButton={false} render={<Link to="/settings/profile" />}>
              填写所在地
            </Button>
            <Button size="sm" variant="outline" onClick={locate}>
              用当前位置查找
            </Button>
          </div>
        </div>
      )}
      {nearby.isPending && <SkeletonList />}
      {nearby.data?.items.length === 0 && <EmptyState icon={MapPin} title="附近还没有公开位置的成员" description="成员在资料里填写所在地后会出现在这里。" />}
      {!!nearby.data?.items.length && (
        <div className="divide-y rounded-2xl border">
          {nearby.data.items.map((m) => (
            <div key={m.actor.id} className="flex items-center gap-3 p-3 text-sm">
              <ActorAvatar actor={m.actor} size={36} />
              <div className="min-w-0 flex-1">
                <Link to="/members/$actorId" params={{ actorId: m.actor.id }} className="font-medium hover:underline">
                  {m.actor.displayName}
                </Link>
                <div className="text-meta text-muted-foreground">{m.location}</div>
              </div>
              <span className="text-meta text-muted-foreground">{m.distanceKm < 1 ? "< 1 km" : `${m.distanceKm} km`}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
