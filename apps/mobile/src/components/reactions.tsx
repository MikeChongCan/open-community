import { useState } from "react";
import { Modal, Pressable, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { useReactionBreakdown, useReactionSet, useToggleReaction } from "@/components/reaction-hooks";
import { Symbol } from "@/components/symbol";
import { Backdrop, FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";

export { useReactionSet } from "@/components/reaction-hooks";

type Summary = import("@/components/reaction-hooks").ReactionSummary;

/**
 * Reactions on a post or comment (design v0.4): the ones given so far as chips (tap to add or take back yours), a
 * picker with the reactions the community has on, and who reacted (names for admins and moderators).
 */
export function ReactionBar({ subjectType, subjectId, reactions, showCounts = true }: { subjectType: "post" | "comment"; subjectId: string; reactions: Summary[]; showCounts?: boolean }) {
  const c = useColors();
  const set = useReactionSet();
  const [picking, setPicking] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const toggle = useToggleReaction();
  const labels = new Map(set.data?.reactions.map((r) => [r.emoji, r.label]));
  const react = (emoji: string) => toggle.mutate({ subjectType, subjectId, emoji });
  const total = reactions.reduce((n, r) => n + r.count, 0);
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      {reactions.map((r) => (
        <Pressable
          key={r.emoji}
          accessibilityRole="button"
          accessibilityLabel={`${labels.get(r.emoji) ?? r.emoji}${showCounts ? ` ${r.count}` : ""}`}
          accessibilityState={{ selected: r.reactedByMe }}
          onPress={() => react(r.emoji)}
          className={`h-8 flex-row items-center gap-1 rounded-full border px-2.5 ${r.reactedByMe ? "border-primary/40 bg-accent" : "border-border"}`}
        >
          <Text>{r.emoji}</Text>
          {showCounts && <Text className={`text-meta ${r.reactedByMe ? "text-accent-foreground" : "text-muted-foreground"}`}>{r.count}</Text>}
        </Pressable>
      ))}
      <Pressable accessibilityRole="button" accessibilityLabel="添加回应" onPress={() => setPicking(true)} className="h-8 flex-row items-center gap-1 rounded-full px-2">
        <Symbol name="face.smiling" size={18} color={c.secondaryLabel} />
        {reactions.length === 0 && <Text className="text-meta text-muted-foreground">回应</Text>}
      </Pressable>
      {showCounts && total > 0 && (
        <Pressable accessibilityRole="button" onPress={() => setBreakdown(true)} className="h-8 justify-center px-1">
          <Text className="text-meta text-muted-foreground">查看回应</Text>
        </Pressable>
      )}
      <Modal visible={picking} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setPicking(false)}>
        <View className="flex-1 items-center justify-center px-4">
          <Backdrop className="bg-black/30" onPress={() => setPicking(false)} />
          <View className="flex-row flex-wrap justify-center gap-1 rounded-full border border-border bg-background p-1.5">
            {set.data?.reactions
              .filter((r) => r.enabled)
              .map((r) => (
                <Pressable
                  key={r.key}
                  accessibilityRole="button"
                  accessibilityLabel={r.label}
                  onPress={() => {
                    setPicking(false);
                    react(r.emoji);
                  }}
                  className="size-11 items-center justify-center rounded-full active:bg-muted"
                >
                  <Text style={{ fontSize: 22 }}>{r.emoji}</Text>
                </Pressable>
              ))}
          </View>
        </View>
      </Modal>
      {breakdown && <Breakdown subjectType={subjectType} subjectId={subjectId} onClose={() => setBreakdown(false)} />}
    </View>
  );
}

function Breakdown({ subjectType, subjectId, onClose }: { subjectType: "post" | "comment"; subjectId: string; onClose: () => void }) {
  const data = useReactionBreakdown(subjectType, subjectId);
  const [tab, setTab] = useState<string | null>(null);
  const items = data.data?.items ?? [];
  const current = items.find((i) => i.emoji === tab) ?? items[0];
  return (
    <FormSheet open title="回应" description={data.data ? `${data.data.total} 人回应` : undefined} onClose={onClose}>
      <View className="flex-row flex-wrap gap-1.5">
        {items.map((i) => (
          <Pressable
            key={i.emoji}
            accessibilityRole="tab"
            accessibilityState={{ selected: current?.emoji === i.emoji }}
            onPress={() => setTab(i.emoji)}
            className={`h-9 flex-row items-center gap-1.5 rounded-full border px-3 ${current?.emoji === i.emoji ? "border-transparent bg-accent" : "border-border"}`}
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
        data.data && <Text className="text-meta text-muted-foreground">管理员和版主可以看到谁做了回应。</Text>
      )}
    </FormSheet>
  );
}
