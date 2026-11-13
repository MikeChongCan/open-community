import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { formatTime } from "@terminus/client";
import { orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import type { Post } from "@/lib/types";

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return active ? Date.now() : now;
}

export function countdown(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes >= 60 * 24) return `${Math.floor(minutes / 1440)} 天 ${Math.floor((minutes % 1440) / 60)} 小时后截止`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分后截止`;
  return `${minutes} 分 ${Math.floor((ms % 60_000) / 1000)} 秒后截止`;
}

export function pollTimeLabel(timestamp: number) {
  return formatTime(new Date(timestamp));
}

export function usePollCard(post: Post, onVoteSuccess?: () => void) {
  const poll = post.poll!;
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const [voters, setVoters] = useState(false);
  const closesAt = poll.closesAt ? new Date(poll.closesAt).getTime() : null;
  const undoUntil = poll.myVote?.undoUntil ? new Date(poll.myVote.undoUntil).getTime() : null;
  const now = useNow((!!closesAt && !poll.closed) || !!undoUntil);
  const refresh = () => queryClient.invalidateQueries();
  const mutationOptions = { onSuccess: refresh, onError: (error: Error) => notice(error.message) };
  const vote = useMutation(orpc.polls.vote.mutationOptions({
    ...mutationOptions,
    onSuccess: () => {
      const invalidation = refresh();
      onVoteSuccess?.();
      return invalidation;
    },
  }));
  const undo = useMutation(orpc.polls.undoVote.mutationOptions(mutationOptions));
  const closed = poll.closed || (closesAt !== null && closesAt <= now);
  const canUndo = undoUntil !== null && undoUntil > now && !closed;
  const canVote = !poll.myVote && !closed && post.status === "published" && me.data?.kind === "human";
  const showResults = poll.canSeeResults && (!!poll.myVote || closed || !canVote);
  return { poll, vote, undo, now, closesAt, undoUntil, closed, canUndo, canVote, showResults, voters, setVoters };
}

export function usePollVoters(postId: string) {
  return useQuery(orpc.polls.voters.queryOptions({ input: { postId } }));
}
