import { useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { useReactionBreakdown, useReactionSet, useToggleReaction } from "@/components/reaction-hooks";
import { Symbol } from "@/components/symbol";
import { Backdrop, FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { useTokens } from "@/lib/theme";
import { RADIUS, RIPPLE } from "@/lib/style";
import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";

export { useReactionSet } from "@/components/reaction-hooks";

type Summary = import("@/components/reaction-hooks").ReactionSummary;

/** "3 people reacted": the reactions sheet's subtitle. */
const reactedCount = (count: number) => plural(count, { one: "# person reacted", other: "# people reacted" });

/**
 * Reactions on a post or comment (design v0.4): the ones given so far as chips (tap to add or take back yours), a
 * picker with the reactions the community has on, and who reacted (names for admins and moderators).
 */
export function ReactionBar({
  subjectType,
  subjectId,
  reactions,
  showCounts = true,
  breakdownOpen,
  onBreakdown,
}: {
  subjectType: "post" | "comment";
  subjectId: string;
  reactions: Summary[];
  showCounts?: boolean;
  /** Who reacted is offered by the row's own menu: the bar only draws the sheet. */
  breakdownOpen?: boolean;
  onBreakdown?: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const c = useColors();
  const tokens = useTokens();
  const set = useReactionSet();
  const [picking, setPicking] = useState(false);
  const [ownBreakdown, setOwnBreakdown] = useState(false);
  const breakdown = breakdownOpen ?? ownBreakdown;
  const setBreakdown = onBreakdown ?? setOwnBreakdown;
  const toggle = useToggleReaction();
  const labels = new Map(set.data?.reactions.map((r) => [r.emoji, r.label]));
  const react = (emoji: string) => toggle({ subjectType, subjectId, emoji, reacted: reactions.some((r) => r.emoji === emoji && r.reactedByMe) });
  const total = reactions.reduce((n, r) => n + r.count, 0);
  const minTarget = process.env.EXPO_OS === "android" ? 48 : 44;
  const hitV = Math.ceil((minTarget - 32) / 2);
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      {reactions.map((r) => (
        <Pressable android_ripple={RIPPLE}
          key={r.emoji}
          accessibilityRole="button"
          accessibilityLabel={`${labels.get(r.emoji) ?? r.emoji}${showCounts ? ` ${r.count}` : ""}`}
          accessibilityState={{ selected: r.reactedByMe }}
          onPress={() => react(r.emoji)}
          hitSlop={{ top: hitV, bottom: hitV, left: 4, right: 4 }}
          style={{ minHeight: minTarget, minWidth: minTarget, justifyContent: "center" }}
        >
          <View
            style={{
              minHeight: 32,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              borderRadius: RADIUS.full,
              paddingHorizontal: 10,
              borderWidth: 1,
              borderColor: r.reactedByMe ? tokens.accent : c.hairline,
              backgroundColor: r.reactedByMe ? tokens.accent : "transparent",
            }}
          >
            <Text>{r.emoji}</Text>
            {showCounts && <Text style={{ fontSize: 13, color: r.reactedByMe ? tokens.accentForeground : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>{r.count}</Text>}
          </View>
        </Pressable>
      ))}
      <Pressable android_ripple={RIPPLE}
        accessibilityRole="button"
        accessibilityLabel={t`Add reaction`}
        onPress={() => setPicking(true)}
        style={{ minHeight: minTarget, minWidth: minTarget, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4, paddingHorizontal: 8 }}
      >
        <Symbol name="face.smiling" size={18} color={c.secondaryLabel} />
        {reactions.length === 0 && <Text style={{ fontSize: 13, color: c.secondaryLabel }}>{t({ message: "React", context: "verb" })}</Text>}
      </Pressable>
      {showCounts && total > 0 && !onBreakdown && (
        <Pressable android_ripple={RIPPLE}
          accessibilityRole="button"
          onPress={() => setBreakdown(true)}
          style={{ minHeight: minTarget, justifyContent: "center", paddingHorizontal: 6 }}
        >
          <Text style={{ fontSize: 13, color: c.secondaryLabel }}>
            <Trans>See reactions</Trans>
          </Text>
        </Pressable>
      )}
      <ReactionPickerModal open={picking} subjectType={subjectType} subjectId={subjectId} reactions={reactions} onClose={() => setPicking(false)} />
      {breakdown && <ReactionBreakdownSheet subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </View>
  );
}

/** Modal picker for adding/toggling any enabled community reaction (used by ReactionBar and PostCard's ••• menu). */
export function ReactionPickerModal({ open, subjectType, subjectId, reactions, onClose }: { open: boolean; subjectType: "post" | "comment"; subjectId: string; reactions: import("@/components/reaction-hooks").MyReaction[]; onClose: () => void }) {
  const c = useColors();
  const set = useReactionSet();
  const toggle = useToggleReaction();
  const minTarget = process.env.EXPO_OS === "android" ? 48 : 44;
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View className="flex-1 items-center justify-center px-4">
        <Backdrop className="bg-black/40" onPress={onClose} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 4, borderRadius: RADIUS.full, borderWidth: 1, borderColor: c.hairline, backgroundColor: c.systemBackground, padding: 8 }}>
          {set.data?.reactions
            .filter((r) => r.enabled)
            .map((r) => (
              <Pressable android_ripple={RIPPLE}
                key={r.key}
                accessibilityRole="button"
                accessibilityLabel={r.label}
                onPress={() => {
                  onClose();
                  toggle({ subjectType, subjectId, emoji: r.emoji, reacted: reactions.some((x) => x.emoji === r.emoji && x.reactedByMe) });
                }}
                style={({ pressed }) => ({
                  width: minTarget,
                  height: minTarget,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: minTarget / 2,
                  backgroundColor: pressed ? c.surfaceSecondary : undefined,
                })}
              >
                <Text style={{ fontSize: 22 }}>{r.emoji}</Text>
              </Pressable>
            ))}
        </View>
      </View>
    </Modal>
  );
}
export function ReactionBreakdownSheet({ subjectType, subjectId, onClose }: { subjectType: "post" | "comment"; subjectId: string; onClose: () => void }) {
  const { t } = useLingui();
  const data = useReactionBreakdown(subjectType, subjectId);
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((i) => i.emoji === tab) ?? items[0];
  return (
    <FormSheet open title={t`Reactions`} description={data.data && data.data.total !== null ? reactedCount(data.data.total) : undefined} onClose={onClose}>
      <View className="flex-row flex-wrap gap-1.5">
        {items.map((i) => (
          <Pressable android_ripple={RIPPLE} hitSlop={6}
            key={i.emoji}
            accessibilityRole="tab"
            accessibilityState={{ selected: current?.emoji === i.emoji }}
            onPress={() => setTab(i.emoji)}
            className={`h-9 flex-row items-center gap-1.5 rounded-full border px-3 ${current?.emoji === i.emoji ? "border-transparent bg-muted" : "border-border"}`}
          >
            <Text>{i.emoji}</Text>
            <Text className="text-sm text-muted-foreground">{i.label}</Text>
            <Text className="text-sm text-foreground">{i.count}</Text>
          </Pressable>
        ))}
      </View>
      {current?.people ? (
        current.people.map((a) => (
          <View key={a.id} className="flex-row items-center gap-2">
            <ActorAvatar actor={a} size={28} />
            <Text className="text-body text-foreground">{a.displayName}</Text>
          </View>
        ))
      ) : (
        data.data && (
          <Text className="text-meta text-muted-foreground">
            <Trans>Admins and moderators can see who reacted.</Trans>
          </Text>
        )
      )}
    </FormSheet>
  );
}
