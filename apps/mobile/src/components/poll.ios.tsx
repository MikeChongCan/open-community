import { Pressable, Text, View } from "react-native";
import { formatTime } from "@terminus/client";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { usePollCard, usePollVoters, countdown, pollTimeLabel } from "@/components/poll-hooks";
import { FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";
import { useTokens } from "@/lib/theme";
import type { Post } from "@/lib/types";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { ph } from "@lingui/core/macro";

export { emptyPoll, pollInput, PollEditor } from "@/components/poll-editor";
export type { PollDraft } from "@/components/poll-editor";

/** Filled, borderless poll rows using system surfaces and SF typography on iOS. */
export function PollCard({ post }: { post: Post }) {
  const { t } = useLingui();
  const colors = useColors();
  const tokens = useTokens();
  const { poll, choose, now, closesAt, undoUntil, closed, canUndo, canVote, showResults, voters, setVoters } = usePollCard(post);
  const totalVotes = poll.totalVotes ?? 0;
  const seconds = canUndo ? Math.ceil((undoUntil! - now) / 1000) : 0;
  const deadline = closesAt ? t`${ph({ countdown: countdown(closesAt - now) })} (${ph({ time: pollTimeLabel(closesAt) })})` : null;
  return (
    <View style={{ gap: 10, paddingVertical: 4 }}>
      <Text dynamicTypeRamp="headline" style={{ color: colors.label, fontSize: 17, fontWeight: "600" }}>{poll.question}</Text>
      <View style={{ gap: 8 }}>
        {poll.options.map((option) => {
          const mine = poll.myVote?.optionId === option.id;
          const percent = showResults && poll.totalVotes ? Math.round(((option.votes ?? 0) / poll.totalVotes) * 100) : 0;
          return (
            <Pressable
              key={option.id}
              accessibilityRole="button"
              accessibilityLabel={mine ? t`${ph({ option: option.label })}, your vote` : option.label}
              accessibilityState={{ disabled: !canVote, selected: mine }}
              disabled={!canVote}
              onPress={() => {
                choose(option.id);
              }}
              style={{
                minHeight: 48,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                overflow: "hidden",
                borderRadius: RADIUS.field,
                borderCurve: "continuous",
                paddingHorizontal: 14,
                paddingVertical: 10,
                backgroundColor: mine && !showResults ? tokens.accent : colors.tertiarySystemFill,
              }}
            >
              {showResults && (
                <View
                  pointerEvents="none"
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: `${percent}%`,
                    borderRadius: RADIUS.field,
                    borderCurve: "continuous",
                    backgroundColor: mine ? tokens.accent : colors.secondarySystemFill,
                  }}
                />
              )}
              <Text dynamicTypeRamp="body" style={{ flex: 1, color: colors.label, fontSize: 17, fontWeight: mine ? "600" : "400" }}>
                {option.label}
              </Text>
              {mine && <Symbol name="checkmark.circle.fill" size={20} color={tokens.accentForeground} />}
              {showResults && (
                <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13, fontVariant: ["tabular-nums"] }}>
                  {percent}% · {option.votes ?? 0}
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 }}>
        {poll.totalVotes !== null && (
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13, fontVariant: ["tabular-nums"] }}>
            <Plural value={totalVotes} one="# vote" other="# votes" />
          </Text>
        )}
        {!poll.canSeeResults && (
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
            <Trans>Only the creator and admins can see results</Trans>
          </Text>
        )}
        {closed ? (
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
            <Trans>Poll closed</Trans>
          </Text>
        ) : closesAt ? (
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>{deadline}</Text>
        ) : null}
        {canUndo && (
          <Pressable accessibilityRole="button" onPress={() => choose(null)} style={{ minHeight: 36, justifyContent: "center" }}>
            <Text dynamicTypeRamp="subheadline" style={{ color: colors.label, fontSize: 13, fontWeight: "600" }}>
              <Trans>Undo vote ({seconds}s)</Trans>
            </Text>
          </Pressable>
        )}
        {poll.canSeeVoters && totalVotes > 0 && (
          <Pressable accessibilityRole="button" onPress={() => setVoters(true)} style={{ minHeight: 36, flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Symbol name="person.2" size={15} color={colors.secondaryLabel} />
            <Text dynamicTypeRamp="subheadline" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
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
  const colors = useColors();
  return (
    <FormSheet open title={t`Voters`} onClose={onClose}>
      {data.data?.options.map((option) => (
        <View key={option.id} style={{ gap: 6 }}>
          <Text dynamicTypeRamp="subheadline" style={{ color: colors.label, fontSize: 15, fontWeight: "600" }}>
            {option.label} <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontWeight: "400", fontVariant: ["tabular-nums"] }}>{option.voters.length}</Text>
          </Text>
          {option.voters.length === 0 && (
            <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
              <Trans>No votes yet</Trans>
            </Text>
          )}
          {option.voters.map((voter) => (
            <View key={voter.actor.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <ActorAvatar actor={voter.actor} size={24} />
              <Text dynamicTypeRamp="body" style={{ flex: 1, color: colors.label, fontSize: 15 }}>{voter.actor.displayName}</Text>
              <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>{formatTime(new Date(voter.votedAt))}</Text>
            </View>
          ))}
        </View>
      ))}
    </FormSheet>
  );
}
