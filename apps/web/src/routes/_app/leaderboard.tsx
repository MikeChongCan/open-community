import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock, MessageSquare, Unlock, Trophy } from "lucide-react";
import { useState } from "react";
import type { Client } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { LevelBadge, LevelProgress, levelTitle, useGamification, type Level } from "@/components/levels";
import { MemberHoverCard, MemberTags } from "@/components/members";
import { Button } from "@/components/ui/button";
import { PageHead } from "@/components/ui/page-head";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Skeleton, QueryState, EmptyState } from "@/components/ui/states";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatNumber } from "@terminus/client";

export const Route = createFileRoute("/_app/leaderboard")({ component: Leaderboard });

const WINDOWS = {
  "7d": msg`7 days`,
  "30d": msg`30 days`,
  all: msg({ message: "All time", context: "leaderboard window" }),
};
type Window = keyof typeof WINDOWS;

/**
 * Leaderboard (#10, after Skool): my level and the way to the next one, the nine levels with what each unlocks,
 * and the ranking for 7 days, 30 days or all time. Points come only from likes received; admins, agents
 * and members hidden from the directory are not ranked.
 */
function Leaderboard() {
  const { t } = useLingui();
  const g = useGamification();
  const [window, setWindow] = useState<Window>("30d");
  const board = useQuery(orpc.gamification.leaderboard.queryOptions({ input: { window, limit: 20 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <div className="space-y-5">
      <div>
        <PageHead title={<Trans>Leaderboard</Trans>} />
        <p className="text-sm text-muted-foreground">
          <Trans>Earn 1 point for every like your posts and comments receive. Leveling up unlocks more spaces and features.</Trans>
        </p>
      </div>

      {g.data?.me && me.data && (
        <section className="flex items-center gap-3 rounded-xl border bg-card p-4">
          <ActorAvatar actor={{ ...me.data, level: g.data.me.level }} size={44} showLevel />
          <LevelProgress level={g.data.me.level} points={g.data.me.points} className="min-w-0 flex-1" />
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-h2 font-semibold">
            <Trans>Ranking</Trans>
          </h2>
          <div className="flex flex-wrap gap-1" role="tablist">
            {(Object.keys(WINDOWS) as Window[]).map((w) => (
              <Button key={w} size="sm" role="tab" aria-selected={w === window} variant={w === window ? "selected" : "ghost"} onClick={() => setWindow(w)}>
                {t(WINDOWS[w])}
              </Button>
            ))}
          </div>
        </div>
        {!board.data && <QueryState query={board} skeleton={<Skeleton className="h-48 rounded-xl" />} />}
        {board.data?.items.length === 0 && (
          <EmptyState
            className="rounded-xl border bg-card"
            icon={Trophy}
            title={window === "all" ? t`No one has scored yet` : window === "7d" ? t`No one has scored in the last 7 days` : t`No one has scored in the last 30 days`}
            description={t`Like the posts and comments you enjoy.`}
            action={
              <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/" />}>
                <Trans>Go to the feed</Trans>
              </Button>
            }
          />
        )}
        {!!board.data?.items.length && (
          <ol className="divide-y overflow-hidden rounded-xl border bg-card">
            {board.data.items.map((e) => (
              <Row key={e.actor.id} entry={e} highlight={e.actor.id === me.data?.id} />
            ))}
            {board.data.me && !board.data.items.some((e) => e.actor.id === board.data.me!.actor.id) && <Row entry={board.data.me} highlight />}
          </ol>
        )}
        <p className="text-meta text-muted-foreground">
          <Trans>Admins, Agents and members who chose to hide from the member directory are not ranked.</Trans>
        </p>
      </section>
      <section className="space-y-3">
        <h2 className="text-h2 font-semibold">
          <Trans>Levels</Trans>
        </h2>
        {!g.data ? (
          <QueryState query={g} skeleton={<Skeleton className="h-40 rounded-xl" />} />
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
  const { t } = useLingui();
  const rank = entry.rank;
  const medal = MEDALS[entry.rank - 1];
  return (
    <li className={cn("flex items-center gap-3 px-4 text-sm", medal ? "py-4" : "py-3", highlight && "bg-accent/60")}>
      {medal ? (
        <span className="w-7 shrink-0 text-center text-2xl leading-none" role="img" aria-label={t`Rank ${rank}`}>
          {medal}
        </span>
      ) : (
        <span className="w-7 shrink-0 text-center font-sans font-semibold text-body text-muted-foreground tabular-nums">{entry.rank}</span>
      )}
      <ActorAvatar actor={entry.actor} size={medal ? 44 : 36} showLevel />
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
        <MemberHoverCard actorId={entry.actor.id} className={cn("truncate font-medium", medal && "text-body font-semibold")}>
          {entry.actor.displayName}
        </MemberHoverCard>
        <MemberTags tags={entry.actor.tags} max={1} />
      </div>
      <span className="shrink-0 font-medium tabular-nums">+{formatNumber(entry.points)}</span>
    </li>
  );
}

/** One level: name, points needed, share of members, and what it unlocks (spaces to post in, DMs). */
function LevelCard({ level: l, reached, total }: { level: Level; reached: boolean; total: number }) {
  const { t } = useLingui();
  const share = formatNumber(total ? Math.round((l.memberCount / total) * 100) / 100 : 0, { style: "percent" });
  const points = l.minPoints;
  return (
    <div className={cn("space-y-2 rounded-xl border p-4 text-sm", reached ? "bg-card" : "bg-muted/40")}>
      <div className="flex items-center gap-2">
        <LevelBadge level={l.level} />
        <span className="min-w-0 flex-1 truncate font-medium">{levelTitle(l)}</span>
        {reached ? <Unlock className="size-3.5 text-muted-foreground" aria-label={t`Unlocked`} /> : <Lock className="size-3.5 text-muted-foreground" aria-label={t`Locked`} />}
      </div>
      <p className="text-meta text-muted-foreground">
        <Plural value={points} one="# point" other="# points" /> · <Trans>{share} of members</Trans>
      </p>
      {l.unlocks.length > 0 && (
        <ul className="space-y-1 text-meta">
          {l.unlocks.map((u) =>
            u.kind === "dms" ? (
              <li key="dms" className="flex items-center gap-1.5">
                <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" /> <Trans>Send direct messages to other members</Trans>
              </li>
            ) : u.kind === "course" ? (
              <li key={u.course.id}>
                <Link to="/courses/$courseId" params={{ courseId: u.course.id }} className="hover:underline">
                  {u.course.emoji ?? "📘"} <UnlockCourse name={u.course.name} />
                </Link>
              </li>
            ) : (
              <li key={u.space.id}>
                <Link to="/spaces/$spaceId" params={{ spaceId: u.space.id }} className="hover:underline">
                  {u.space.emoji ?? "#"} {u.space.type === "chat" ? <UnlockChat name={u.space.name} /> : <UnlockPost name={u.space.name} />}
                </Link>
              </li>
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function UnlockCourse({ name }: { name: string }) {
  return <Trans>Take the course "{name}"</Trans>;
}

function UnlockChat({ name }: { name: string }) {
  return <Trans>Chat in "{name}"</Trans>;
}

function UnlockPost({ name }: { name: string }) {
  return <Trans>Post in "{name}"</Trans>;
}
