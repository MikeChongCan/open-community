import { Pressable, Text, View } from "react-native";
import { formatTime } from "@terminus/client";
import type { Post } from "@/lib/types";
import { ActorAvatar } from "@/components/actor";
import { countdown, pollTimeLabel, usePollCard, usePollVoters } from "@/components/poll-hooks";
import { FormSheet } from "@/components/ui";

export { emptyPoll, pollInput, PollEditor } from "@/components/poll-editor";
export type { PollDraft } from "@/components/poll-editor";

/** The poll in a post: vote (people only), results when allowed, a 15-second undo, voters for the creator and staff. */
export function PollCard({ post }: { post: Post }) {
  const { poll, vote, undo, now, closesAt, undoUntil, closed, canUndo, canVote, showResults, voters, setVoters } = usePollCard(post);
  return (
    <View className="gap-2 rounded-xl border border-border p-4">
      <Text className="text-body font-medium text-foreground">{poll.question}</Text>
      {poll.options.map((o) => {
        const mine = poll.myVote?.optionId === o.id;
        const pct = showResults && poll.totalVotes ? Math.round(((o.votes ?? 0) / poll.totalVotes) * 100) : 0;
        return (
          <Pressable
            key={o.id}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canVote, selected: mine }}
            disabled={!canVote || vote.isPending}
            onPress={() => vote.mutate({ postId: post.id, optionId: o.id })}
            className={`h-11 flex-row items-center overflow-hidden rounded-lg border px-3 ${mine ? "border-primary/50" : "border-border"}`}
          >
            {showResults && <View className="absolute inset-y-0 left-0 bg-accent" style={{ width: `${pct}%` }} />}
            <Text className="flex-1 text-sm text-foreground">
              {o.label}
              {mine && <Text className="text-xs text-accent-foreground">  我的选择</Text>}
            </Text>
            {showResults && (
              <Text className="text-meta text-muted-foreground">
                {pct}% · {o.votes}
              </Text>
            )}
          </Pressable>
        );
      })}
      <View className="flex-row flex-wrap items-center gap-x-3 gap-y-1">
        {poll.totalVotes !== null && <Text className="text-meta text-muted-foreground">{poll.totalVotes} 票</Text>}
        {!poll.canSeeResults && <Text className="text-meta text-muted-foreground">结果只对发起人和管理员可见</Text>}
        {closed ? (
          <Text className="text-meta text-muted-foreground">投票已截止</Text>
        ) : closesAt ? (
          <Text className="text-meta text-muted-foreground">
            {countdown(closesAt - now)}（{pollTimeLabel(closesAt)}）
          </Text>
        ) : null}
        {canUndo && (
          <Pressable accessibilityRole="button" onPress={() => undo.mutate({ postId: post.id })} className="h-9 justify-center">
            <Text className="text-meta font-medium text-foreground underline">撤销投票（{Math.ceil((undoUntil! - now) / 1000)} 秒）</Text>
          </Pressable>
        )}
        {poll.canSeeVoters && (
          <Pressable accessibilityRole="button" onPress={() => setVoters(true)} className="h-9 justify-center">
            <Text className="text-meta text-muted-foreground">查看投票人</Text>
          </Pressable>
        )}
      </View>
      {voters && <Voters postId={post.id} onClose={() => setVoters(false)} />}
    </View>
  );
}

function Voters({ postId, onClose }: { postId: string; onClose: () => void }) {
  const data = usePollVoters(postId);
  return (
    <FormSheet open title="投票人" onClose={onClose}>
      {data.data?.options.map((o) => (
        <View key={o.id} className="gap-1.5">
          <Text className="text-sm font-semibold text-foreground">
            {o.label} <Text className="font-normal text-muted-foreground">{o.voters.length}</Text>
          </Text>
          {o.voters.length === 0 && <Text className="text-meta text-muted-foreground">还没有人选</Text>}
          {o.voters.map((v) => (
            <View key={v.actor.id} className="flex-row items-center gap-2">
              <ActorAvatar actor={v.actor} size={24} />
              <Text className="flex-1 text-sm text-foreground">{v.actor.displayName}</Text>
              <Text className="text-meta text-muted-foreground">{formatTime(new Date(v.votedAt))}</Text>
            </View>
          ))}
        </View>
      ))}
    </FormSheet>
  );
}
