import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock, MessageSquare, Unlock } from "lucide-react";
import { useState } from "react";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { LevelBadge, LevelProgress, levelTitle, useGamification, type Level } from "@/components/levels";
import { MemberHoverCard, MemberTags } from "@/components/members";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { ErrorState, Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/leaderboard")({ component: Leaderboard });

const WINDOWS = { "7d": "7 天", "30d": "30 天", all: "全部" } as const;
type Window = keyof typeof WINDOWS;

/**
 * 排行榜 (#10, after Skool): my level and the way to the next one, the nine levels with what each unlocks,
 * and the ranking for 7 days, 30 days or all time. Points come only from likes received; admins, agents
 * and members hidden from the directory are not ranked.
 */
function Leaderboard() {
  const g = useGamification();
  const [window, setWindow] = useState<Window>("30d");
  const board = useQuery(orpc.gamification.leaderboard.queryOptions({ input: { window, limit: 20 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <div className="space-y-5">
      <div className="space-y-0.5">
        <h1 className="font-heading text-title">排行榜</h1>
        <p className="text-sm text-muted-foreground">帖子和评论每收到一个赞得 1 分。升级会解锁更多空间和功能。</p>
      </div>

      {g.data?.me && me.data && (
        <section className="flex items-center gap-3 rounded-2xl border p-3">
          <ActorAvatar actor={{ ...me.data, level: g.data.me.level }} size={44} />
          <LevelProgress level={g.data.me.level} points={g.data.me.points} className="flex-1" />
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-h2 font-semibold">排名</h2>
          <div className="flex gap-1" role="tablist">
            {(Object.keys(WINDOWS) as Window[]).map((w) => (
              <Button key={w} size="sm" role="tab" aria-selected={w === window} variant={w === window ? "secondary" : "ghost"} onClick={() => setWindow(w)}>
                {WINDOWS[w]}
              </Button>
            ))}
          </div>
        </div>
        {board.error && <ErrorState error={board.error} onRetry={() => board.refetch()} />}
        {!board.data && !board.error && <Skeleton className="h-48 rounded-2xl" />}
        {board.data?.items.length === 0 && (
          <div className="rounded-2xl border p-8 text-center text-sm text-muted-foreground">
            {window === "all" ? "还没有人得分。给喜欢的帖子和评论点个赞吧。" : `最近 ${WINDOWS[window]}还没有人得分。`}
          </div>
        )}
        {!!board.data?.items.length && (
          <ol className="divide-y rounded-2xl border">
            {board.data.items.map((e) => (
              <Row key={e.actor.id} entry={e} highlight={e.actor.id === me.data?.id} />
            ))}
            {board.data.me && !board.data.items.some((e) => e.actor.id === board.data.me!.actor.id) && <Row entry={board.data.me} highlight />}
          </ol>
        )}
        <p className="text-xs text-muted-foreground">管理员、Agent 和选择不在成员目录中显示的成员不参与排名。</p>
      </section>
      <section className="space-y-3">
        <h2 className="text-h2 font-semibold">等级</h2>
        {!g.data ? (
          <Skeleton className="h-40 rounded-2xl" />
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {g.data.levels.map((l) => (
              <LevelCard key={l.level} level={l} reached={(g.data.me?.level ?? 0) >= l.level} total={g.data.levels.reduce((n, x) => n + x.memberCount, 0)} />
            ))}
          </div>
        )}
      </section>

    </div>
  );
}

type Entry = Awaited<ReturnType<Client["gamification"]["leaderboard"]>>["items"][number];

const MEDALS = ["🥇", "🥈", "🥉"] as const;

function Row({ entry, highlight }: { entry: Entry; highlight?: boolean }) {
  const medal = MEDALS[entry.rank - 1];
  return (
    <li className={cn("flex items-center gap-3 px-4 text-sm", medal ? "py-4" : "py-3", highlight && "bg-accent/60")}>
      {medal ? (
        <span className="w-7 text-center text-2xl leading-none" role="img" aria-label={`第 ${entry.rank} 名`}>
          {medal}
        </span>
      ) : (
        <span className="w-7 text-center font-heading text-body text-muted-foreground tabular-nums">{entry.rank}</span>
      )}
      <ActorAvatar actor={entry.actor} size={medal ? 44 : 36} />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <MemberHoverCard actorId={entry.actor.id} className={cn("truncate font-medium", medal && "text-base font-semibold")}>
          {entry.actor.displayName}
        </MemberHoverCard>
        <MemberTags tags={entry.actor.tags} />
      </div>
      <span className="font-medium tabular-nums">+{entry.points}</span>
    </li>
  );
}

/** One level: name, points needed, share of members, and what it unlocks (spaces to post in, DMs). */
function LevelCard({ level: l, reached, total }: { level: Level; reached: boolean; total: number }) {
  const share = total ? Math.round((l.memberCount / total) * 100) : 0;
  return (
    <div className={cn("space-y-2 rounded-2xl border p-4 text-sm", !reached && "bg-muted/40")}>
      <div className="flex items-center gap-2">
        <LevelBadge level={l.level} />
        <span className="min-w-0 flex-1 truncate font-medium">{levelTitle(l)}</span>
        {reached ? <Unlock className="size-3.5 text-muted-foreground" aria-label="已解锁" /> : <Lock className="size-3.5 text-muted-foreground" aria-label="未解锁" />}
      </div>
      <p className="text-meta text-muted-foreground">
        {l.minPoints} 分 · {share}% 的成员
      </p>
      {l.unlocks.length > 0 && (
        <ul className="space-y-1 text-meta">
          {l.unlocks.map((u) =>
            u.kind === "dms" ? (
              <li key="dms" className="flex items-center gap-1.5">
                <MessageSquare className="size-3.5 text-muted-foreground" /> 给其他成员发私信
              </li>
            ) : u.kind === "course" ? (
              <li key={u.course.id}>
                <Link to="/courses/$courseId" params={{ courseId: u.course.id }} className="hover:underline">
                  {u.course.emoji ?? "📘"} 学习课程「{u.course.name}」
                </Link>
              </li>
            ) : (
              <li key={u.space.id}>
                <Link to="/spaces/$spaceId" params={{ spaceId: u.space.id }} className="hover:underline">
                  {u.space.emoji ?? "#"} 在「{u.space.name}」{u.space.type === "chat" ? "聊天" : "发帖"}
                </Link>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}
