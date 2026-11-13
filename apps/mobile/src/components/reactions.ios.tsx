import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { MoreMenu } from "@/components/more-menu";
import { useReactionBreakdown, useReactionSet, useToggleReaction, type ReactionSubject, type ReactionSummary } from "@/components/reaction-hooks";
import { Symbol } from "@/components/symbol";
import { FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

export { useReactionSet } from "@/components/reaction-hooks";

const reactionSymbols: Record<string, string> = {
  "👍": "hand.thumbsup.fill",
  "🎉": "party.popper",
  "🙌": "hands.sparkles.fill",
  "❤️": "heart.fill",
  "❤": "heart.fill",
  "💡": "lightbulb.fill",
  "😂": "face.smiling",
};

function symbolForReaction(emoji: string) {
  return reactionSymbols[emoji];
}

function useReduceMotion() {
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let mounted = true;
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => mounted && setReduceMotion(enabled))
      .catch(() => mounted && setReduceMotion(true));
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}

function ReactionCount({ count, color, reduceMotion }: { count: number; color: ReturnType<typeof useColors>["secondaryLabel"]; reduceMotion: boolean }) {
  const scale = useRef(new Animated.Value(1)).current;
  const previousCount = useRef(0);

  useEffect(() => {
    if (previousCount.current !== count && !reduceMotion) {
      Animated.sequence([
        Animated.timing(scale, { toValue: 1.14, duration: 100, useNativeDriver: true }),
        Animated.spring(scale, { toValue: 1, speed: 22, bounciness: 4, useNativeDriver: true }),
      ]).start();
    }
    previousCount.current = count;
    return () => scale.stopAnimation();
  }, [count, reduceMotion, scale]);

  useEffect(() => {
    if (reduceMotion) {
      scale.stopAnimation();
      scale.setValue(1);
    }
  }, [reduceMotion, scale]);

  return (
    <Animated.Text dynamicTypeRamp="footnote" style={{ color, fontSize: 13, fontVariant: ["tabular-nums"], transform: [{ scale }] }}>
      {count}
    </Animated.Text>
  );
}

/** Native reaction chips use SF Symbols for the built-in set and retain custom configured emoji. */
export function ReactionBar({ subjectType, subjectId, reactions, showCounts = true }: { subjectType: ReactionSubject; subjectId: string; reactions: ReactionSummary[]; showCounts?: boolean }) {
  const colors = useColors();
  const set = useReactionSet();
  const reduceMotion = useReduceMotion();
  const [breakdown, setBreakdown] = useState(false);
  const toggle = useToggleReaction(haptics.selection);
  const labels = new Map(set.data?.reactions.map((reaction) => [reaction.emoji, reaction.label]));
  const react = (emoji: string) => { if (!toggle.isPending) toggle.mutate({ subjectType, subjectId, emoji }); };
  const total = reactions.reduce((sum, reaction) => sum + reaction.count, 0);
  const pickerActions = (set.data?.reactions ?? [])
    .filter((reaction) => reaction.enabled)
    .map((reaction) => ({
      label: reaction.label,
      hint: symbolForReaction(reaction.emoji) ? undefined : reaction.emoji,
      onPress: () => react(reaction.emoji),
    }));

  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
      {reactions.map((reaction) => {
        const symbol = symbolForReaction(reaction.emoji);
        return (
          <ReactionChip
            key={reaction.emoji}
            emoji={reaction.emoji}
            symbol={symbol}
            label={`${labels.get(reaction.emoji) ?? reaction.emoji}${showCounts ? ` ${reaction.count}` : ""}`}
            count={reaction.count}
            showCount={showCounts}
            reactedByMe={reaction.reactedByMe}
            reduceMotion={reduceMotion}
            onPress={() => react(reaction.emoji)}
          />
        );
      })}
      <MoreMenu actions={pickerActions} label="添加回应" systemImage="face.smiling" large />
      {showCounts && total > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看回应，${total} 人`}
          onPress={() => setBreakdown(true)}
          style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 5 }}
        >
          <Symbol name="person.2" size={15} color={colors.secondaryLabel} />
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>查看回应</Text>
        </Pressable>
      )}
      {breakdown && <Breakdown subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </View>
  );
}
function ReactionChip({
  emoji,
  symbol,
  label,
  count,
  showCount,
  reactedByMe,
  reduceMotion,
  onPress,
}: {
  emoji: string;
  symbol?: string;
  label: string;
  count: number;
  showCount: boolean;
  reactedByMe: boolean;
  reduceMotion: boolean;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: reactedByMe }}
      onPress={onPress}
      style={{
        minHeight: 44,
        minWidth: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderRadius: 999,
        borderCurve: "continuous",
        paddingHorizontal: 10,
        paddingVertical: 5,
        backgroundColor: reactedByMe ? colors.systemFill : "transparent",
      }}
    >
      {symbol ? (
        <Symbol name={symbol} size={17} color={reactedByMe ? colors.tint : colors.secondaryLabel} />
      ) : (
        <Text accessibilityElementsHidden style={{ fontSize: 16 }}>{emoji}</Text>
      )}
      {showCount && <ReactionCount count={count} color={reactedByMe ? colors.tint : colors.secondaryLabel} reduceMotion={reduceMotion} />}
    </Pressable>
  );
}

function Breakdown({ subjectType, subjectId, onClose }: { subjectType: ReactionSubject; subjectId: string; onClose: () => void }) {
  const colors = useColors();
  const data = useReactionBreakdown(subjectType, subjectId);
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((item) => item.emoji === tab) ?? items[0];
  return (
    <FormSheet open title="回应" description={data.data ? `${data.data.total} 人回应` : undefined} onClose={onClose}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {items.map((item) => {
          const symbol = symbolForReaction(item.emoji);
          return (
            <Pressable
              key={item.emoji}
              accessibilityRole="tab"
              accessibilityState={{ selected: current?.emoji === item.emoji }}
              onPress={() => setTab(item.emoji)}
              style={{
                minHeight: 44,
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                borderRadius: 999,
                borderCurve: "continuous",
                paddingHorizontal: 12,
                backgroundColor: current?.emoji === item.emoji ? colors.systemFill : "transparent",
              }}
            >
              {symbol ? <Symbol name={symbol} size={16} color={colors.secondaryLabel} /> : <Text accessibilityElementsHidden style={{ fontSize: 15 }}>{item.emoji}</Text>}
              <Text dynamicTypeRamp="subheadline" style={{ color: colors.secondaryLabel, fontSize: 15 }}>{item.label}</Text>
              <Text dynamicTypeRamp="footnote" style={{ color: colors.label, fontSize: 13, fontVariant: ["tabular-nums"] }}>{item.count}</Text>
            </Pressable>
          );
        })}
      </View>
      {current?.people ? (
        current.people.map((actor) => (
          <View key={actor.id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ActorAvatar actor={actor} size={28} />
            <Text dynamicTypeRamp="body" style={{ color: colors.label, fontSize: 17 }}>{actor.displayName}</Text>
          </View>
        ))
      ) : (
        data.data && <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>管理员和版主可以看到谁做了回应。</Text>
      )}
    </FormSheet>
  );
}
