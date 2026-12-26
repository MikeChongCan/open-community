import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { MoreMenu } from "@/components/more-menu";
import { useReactionBreakdown, useReactionSet, useToggleReaction, type MyReaction, type ReactionSubject, type ReactionSummary } from "@/components/reaction-hooks";
import { Symbol } from "@/components/symbol";
import { FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { useTokens } from "@/lib/theme";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";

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
  const [scale] = useState(() => new Animated.Value(1));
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
export function ReactionBar({
  subjectType,
  subjectId,
  reactions,
  showCounts = true,
  breakdownOpen,
  onBreakdown,
}: {
  subjectType: ReactionSubject;
  subjectId: string;
  reactions: ReactionSummary[];
  showCounts?: boolean;
  /** Who reacted is offered by the row's own menu: the bar only draws the sheet. */
  breakdownOpen?: boolean;
  onBreakdown?: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const colors = useColors();
  const set = useReactionSet();
  const reduceMotion = useReduceMotion();
  const [ownBreakdown, setOwnBreakdown] = useState(false);
  const breakdown = breakdownOpen ?? ownBreakdown;
  const setBreakdown = onBreakdown ?? setOwnBreakdown;
  const toggle = useToggleReaction();
  const labels = new Map(set.data?.reactions.map((reaction) => [reaction.emoji, reaction.label]));
  const react = (emoji: string) => toggle({ subjectType, subjectId, emoji, reacted: reactions.some((r) => r.emoji === emoji && r.reactedByMe) });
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
            onLongPress={showCounts ? () => setBreakdown(true) : undefined}
          />
        );
      })}
      <MoreMenu actions={pickerActions} label={t`Add reaction`} systemImage="face.smiling" large />
      {showCounts && total > 0 && !onBreakdown && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={plural(total, { one: "See reactions, # person", other: "See reactions, # people" })}
          onPress={() => setBreakdown(true)}
          style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 5 }}
        >
          <Symbol name="person.2" size={15} color={colors.secondaryLabel} />
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
            <Trans>See reactions</Trans>
          </Text>
        </Pressable>
      )}
      {breakdown && <ReactionBreakdownSheet subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </View>
  );
}

/** Sheet picker for adding/toggling any enabled community reaction (triggered from PostCard's ••• menu on iOS). */
export function ReactionPickerModal({ open, subjectType, subjectId, reactions, onClose }: { open: boolean; subjectType: ReactionSubject; subjectId: string; reactions: MyReaction[]; onClose: () => void }) {
  const { t } = useLingui();
  const colors = useColors();
  const set = useReactionSet();
  const toggle = useToggleReaction();
  const enabled = (set.data?.reactions ?? []).filter((r) => r.enabled);
  if (!open) return null;
  return (
    <FormSheet open title={t`Add reaction`} onClose={onClose}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {enabled.map((r) => {
          const symbol = symbolForReaction(r.emoji);
          return (
            <Pressable
              key={r.key}
              accessibilityRole="button"
              accessibilityLabel={r.label}
              onPress={() => {
                onClose();
                toggle({ subjectType, subjectId, emoji: r.emoji, reacted: reactions.some((x) => x.emoji === r.emoji && x.reactedByMe) });
              }}
              style={({ pressed }) => ({
                minHeight: 44,
                minWidth: 44,
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "center",
                gap: 6,
                paddingHorizontal: 14,
                borderRadius: RADIUS.full,
                backgroundColor: colors.surfaceSecondary,
                opacity: pressed ? PRESSED_OPACITY : 1,
              })}
            >
              {symbol ? <Symbol name={symbol} size={18} color={colors.label} /> : <Text style={{ fontSize: 18 }}>{r.emoji}</Text>}
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "500", color: colors.label }}>{r.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </FormSheet>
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
  onLongPress,
}: {
  emoji: string;
  symbol?: string;
  label: string;
  count: number;
  showCount: boolean;
  reactedByMe: boolean;
  reduceMotion: boolean;
  onPress: () => void;
  /** Who reacted. */
  onLongPress?: () => void;
}) {
  const colors = useColors();
  const tokens = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: reactedByMe }}
      onPress={onPress}
      onLongPress={onLongPress}
      style={{
        minHeight: 44,
        minWidth: 44,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderRadius: RADIUS.full,
        borderCurve: "continuous",
        paddingHorizontal: 10,
        paddingVertical: 5,
        backgroundColor: reactedByMe ? tokens.accent : "transparent",
      }}
    >
      {symbol ? (
        <Symbol name={symbol} size={17} color={reactedByMe ? tokens.accentForeground : colors.secondaryLabel} />
      ) : (
        <Text accessibilityElementsHidden style={{ fontSize: 16 }}>{emoji}</Text>
      )}
      {showCount && <ReactionCount count={count} color={reactedByMe ? tokens.accentForeground : colors.secondaryLabel} reduceMotion={reduceMotion} />}
    </Pressable>
  );
}

export function ReactionBreakdownSheet({ subjectType, subjectId, onClose }: { subjectType: ReactionSubject; subjectId: string; onClose: () => void }) {
  const { t } = useLingui();
  const colors = useColors();
  const data = useReactionBreakdown(subjectType, subjectId);
  const count = data.data?.total ?? 0;
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((item) => item.emoji === tab) ?? items[0];
  return (
    <FormSheet open title={t`Reactions`} description={data.data ? plural(count, { one: "# person reacted", other: "# people reacted" }) : undefined} onClose={onClose}>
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
                borderRadius: RADIUS.full,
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
        data.data && (
          <Text dynamicTypeRamp="footnote" style={{ color: colors.secondaryLabel, fontSize: 13 }}>
            <Trans>Admins and moderators can see who reacted.</Trans>
          </Text>
        )
      )}
    </FormSheet>
  );
}
