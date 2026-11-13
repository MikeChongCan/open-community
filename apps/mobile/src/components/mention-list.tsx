import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { ActorAvatar } from "@/components/actor";
import type { MentionSuggestions } from "@/components/mention-hooks";
import { Symbol } from "@/components/symbol";
import { AgentBadge } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";
const ROW = ios ? 48 : 56;
/** About four rows show at once; the rest scroll. */
const MAX_HEIGHT = ROW * 4 + 8;

/**
 * The @ suggestions above a field; nothing while no "@word" is being typed. iOS: an inset rounded group like the
 * system's suggestion rows (avatar, system fonts, inset hairlines). Android: a Material 3 list on a surface container
 * with two-line rows and a ripple.
 */
export function MentionList({ mentions }: { mentions: MentionSuggestions }) {
  const c = useColors();
  if (!mentions.active) return null;
  const empty = mentions.suggestions.length === 0;
  return (
    <View
      accessibilityLabel="提及成员"
      style={
        ios
          ? { borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }
          : { borderRadius: 16, overflow: "hidden", backgroundColor: c.secondarySystemBackground, elevation: 2, paddingVertical: 4 }
      }
    >
      {empty ? (
        <View style={{ minHeight: ROW, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16 }}>
          <Symbol name="questionmark.circle" size={20} color={c.secondaryLabel} />
          <Text style={{ fontSize: ios ? 15 : 14, color: c.secondaryLabel }}>没有找到成员</Text>
        </View>
      ) : (
        <ScrollView style={{ maxHeight: MAX_HEIGHT }} keyboardShouldPersistTaps="always" nestedScrollEnabled>
          {mentions.suggestions.map((a, i) => (
            <View key={a.id}>
              {ios && i > 0 && <View style={{ marginLeft: 56, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`提及 ${a.displayName}`}
                android_ripple={{ color: c.systemFill }}
                onPress={() => {
                  haptics.selection();
                  mentions.pick(a);
                }}
                style={({ pressed }) => ({
                  minHeight: ROW,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: ios ? 12 : 16,
                  paddingHorizontal: 16,
                  paddingVertical: 6,
                  backgroundColor: ios && pressed ? c.systemFill : undefined,
                })}
              >
                <ActorAvatar actor={a} size={ios ? 32 : 40} showLevel={false} />
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} dynamicTypeRamp={ios ? "body" : undefined} style={{ fontSize: ios ? 17 : 16, fontWeight: ios ? "400" : "500", color: c.label }}>
                    {a.displayName}
                  </Text>
                  <Text numberOfLines={1} dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 13 : 14, color: c.secondaryLabel }}>
                    @{a.handle}
                  </Text>
                </View>
                {a.kind === "agent" && <AgentBadge />}
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}
    </View>
  );
}
