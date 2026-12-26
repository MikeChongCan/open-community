import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatTime } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { useOptimistic } from "@/lib/optimistic";
import { pollPatch } from "@/lib/patches";
import type { Post } from "@/lib/types";
import { t } from "@lingui/core/macro";

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  // eslint-disable-next-line react-hooks/purity -- while ticking, read the clock at render so a countdown that just became active is current at once instead of up to a second stale.
  return active ? Date.now() : now;
}

/** "Closes in 2d 5h", "Closes in 3h 12m", "Closes in 4m 30s". */
export function countdown(ms: number) {
  const total = Math.floor(ms / 60_000);
  if (total >= 60 * 24) {
    const days = Math.floor(total / 1440);
    const hours = Math.floor((total % 1440) / 60);
    return t`Closes in ${days}d ${hours}h`;
  }
  if (total >= 60) {
    const hours = Math.floor(total / 60);
    const minutes = total % 60;
    return t`Closes in ${hours}h ${minutes}m`;
  }
  const minutes = total;
  const seconds = Math.floor((ms % 60_000) / 1000);
  return t`Closes in ${minutes}m ${seconds}s`;
}

export function pollTimeLabel(timestamp: number) {
  return formatTime(new Date(timestamp));
}

export function usePollCard(post: Post) {
  const poll = post.poll!;
  const me = useQuery(orpc.me.get.queryOptions());
  const [voters, setVoters] = useState(false);
  const closesAt = poll.closesAt ? new Date(poll.closesAt).getTime() : null;
  const undoUntil = poll.myVote?.undoUntil ? new Date(poll.myVote.undoUntil).getTime() : null;
  const now = useNow((!!closesAt && !poll.closed) || !!undoUntil);
  const optimistic = useOptimistic();
  /** Vote for an option, or take the vote back (null): the card changes on press. */
  const choose = (optionId: string | null) =>
    optimistic({
      key: `poll:${post.id}`,
      from: poll.myVote?.optionId ?? null,
      to: optionId,
      roots: [orpc.posts.key(), orpc.feed.key(), orpc.events.key()],
      patch: (value) => pollPatch(post.id, value),
      send: (value) => (value ? client.polls.vote({ postId: post.id, optionId: value }) : client.polls.undoVote({ postId: post.id })),
    });
  const closed = poll.closed || (closesAt !== null && closesAt <= now);
  const canUndo = undoUntil !== null && undoUntil > now && !closed;
  const canVote = !poll.myVote && !closed && post.status === "published" && me.data?.kind === "human";
  const showResults = poll.canSeeResults && (!!poll.myVote || closed || !canVote);
  return { poll, choose, now, closesAt, undoUntil, closed, canUndo, canVote, showResults, voters, setVoters };
}

export function usePollVoters(postId: string) {
  return useQuery(orpc.polls.voters.queryOptions({ input: { postId } }));
}
