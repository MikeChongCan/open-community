import { Pressable, Text, View } from "react-native";
import { formatTime } from "@terminus/client";
import type { Post } from "@/lib/types";
import { ActorAvatar } from "@/components/actor";
import { countdown, pollTimeLabel, usePollCard, usePollVoters } from "@/components/poll-hooks";
import { FormSheet } from "@/components/ui";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ph } from "@lingui/core/macro";
import { RIPPLE } from "@/lib/style";

export { emptyPoll, pollInput, PollEditor } from "@/components/poll-editor";
export type { PollDraft } from "@/components/poll-editor";

/** The poll in a post: vote (people only), results when allowed, a 15-second undo, voters for the creator and staff. */
export function PollCard({ post }: { post: Post }) {
  const { t } = useLingui();
  const { poll, choose, now, closesAt, undoUntil, closed, canUndo, canVote, showResults, voters, setVoters } = usePollCard(post);
  const totalVotes = poll.totalVotes ?? 0;
  const seconds = canUndo ? Math.ceil((undoUntil! - now) / 1000) : 0;
  const deadline = closesAt ? t`${ph({ countdown: countdown(closesAt - now) })} (${ph({ time: pollTimeLabel(closesAt) })})` : null;
  return (
    <View className="gap-2 rounded-xl border border-border p-4">
      <Text className="text-body font-medium text-foreground">{poll.question}</Text>
      {poll.options.map((o) => {
        const mine = poll.myVote?.optionId === o.id;
        const pct = showResults && poll.totalVotes ? Math.round(((o.votes ?? 0) / poll.totalVotes) * 100) : 0;
        return (
          <Pressable android_ripple={RIPPLE} hitSlop={2}
            key={o.id}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canVote, selected: mine }}
            disabled={!canVote}
            onPress={() => choose(o.id)}
            className={`h-11 flex-row items-center overflow-hidden rounded-lg border px-3 border-border ${mine && !showResults ? "bg-accent" : ""}`}
          >
            {showResults && <View className={`absolute inset-y-0 left-0 ${mine ? "bg-accent" : "bg-muted"}`} style={{ width: `${pct}%` }} />}
            <Text className="flex-1 text-sm text-foreground">
              {o.label}
              {mine && <Text className="text-xs text-accent-foreground">  {t`Your vote`}</Text>}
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
        {poll.totalVotes !== null && (
          <Text className="text-meta text-muted-foreground">
            <Plural value={totalVotes} one="# vote" other="# votes" />
          </Text>
        )}
        {!poll.canSeeResults && (
          <Text className="text-meta text-muted-foreground">
            <Trans>Only the creator and admins can see results</Trans>
          </Text>
        )}
        {closed ? (
          <Text className="text-meta text-muted-foreground">
            <Trans>Poll closed</Trans>
          </Text>
        ) : closesAt ? (
          <Text className="text-meta text-muted-foreground">{deadline}</Text>
        ) : null}
        {canUndo && (
          <Pressable android_ripple={RIPPLE} hitSlop={6} accessibilityRole="button" onPress={() => choose(null)} className="h-9 justify-center">
            <Text className="text-meta font-medium text-foreground underline">
              <Trans>Undo vote ({seconds}s)</Trans>
            </Text>
          </Pressable>
        )}
        {poll.canSeeVoters && totalVotes > 0 && (
          <Pressable android_ripple={RIPPLE} hitSlop={6} accessibilityRole="button" onPress={() => setVoters(true)} className="h-9 justify-center">
            <Text className="text-meta text-muted-foreground">
              <Trans>See voters</Trans>
            </Text>
          </Pressable>
        )}
      </View>
      {voters && <Voters postId={post.id} onClose={() => setVoters(false)} />}
    </View>
  );
}

function Voters({ postId, onClose }: { postId: string; onClose: () => void }) {
  const { t } = useLingui();
  const data = usePollVoters(postId);
  return (
    <FormSheet open title={t`Voters`} onClose={onClose}>
      {data.data?.options.map((o) => (
        <View key={o.id} className="gap-1.5">
          <Text className="text-sm font-semibold text-foreground">
            {o.label} <Text className="font-normal text-muted-foreground">{o.voters.length}</Text>
          </Text>
          {o.voters.length === 0 && (
            <Text className="text-meta text-muted-foreground">
              <Trans>No votes yet</Trans>
            </Text>
          )}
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
