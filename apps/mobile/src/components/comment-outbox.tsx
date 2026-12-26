import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { useCommentOutbox } from "@/components/comment-hooks";
import { MIN_TARGET } from "@/components/community-hub";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import type { OutgoingComment } from "@/lib/comment-sends";
import { haptics } from "@/lib/haptics";
import { RIPPLE } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";
/** Most comments are there sooner than this: a row that came and went would only make the bar jump. */
const SLOW_MS = 800;

type Outbox = ReturnType<typeof useCommentOutbox>;

/** Comments that have left the field and not reached the post, above the field: on their way, or not sent. */
export function CommentOutbox({ outbox }: { outbox: Outbox }) {
  return outbox.items.map((item) => <Row key={item.id} item={item} going={outbox.sending(item)} outbox={outbox} />);
}

function Row({ item, going, outbox }: { item: OutgoingComment; going: boolean; outbox: Outbox }) {
  const c = useColors();
  const { t } = useLingui();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  if (going && !slow) return null;
  const text = item.draft.text || t`Picture`;
  const small = { fontSize: 13, color: going ? c.secondaryLabel : c.destructive } as const;
  const retry = () => {
    haptics.light();
    outbox.retry(item);
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 6 }}>
      <Pressable
        android_ripple={RIPPLE}
        accessibilityRole={going ? "text" : "button"}
        accessibilityLabel={`${text}. ${going ? t`Sending` : t`Not sent. Tap to try again.`}`}
        disabled={going}
        onPress={retry}
        style={{ flex: 1, minHeight: MIN_TARGET, justifyContent: "center", gap: 2 }}
      >
        <Text numberOfLines={2} dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, color: c.label }}>
          {text}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Symbol name={going ? "clock" : "exclamationmark.circle"} size={13} color={small.color} />
          <Text dynamicTypeRamp={ios ? "footnote" : undefined} style={[small, { flexShrink: 1 }]}>
            {going ? t`Sending` : t`Not sent. Tap to try again.`}
          </Text>
        </View>
      </Pressable>
      {!going && (
        <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Delete`} onPress={() => outbox.discard(item)} style={{ minHeight: MIN_TARGET, minWidth: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
          <Text dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, fontWeight: "600", color: c.label }}>{t`Delete`}</Text>
        </Pressable>
      )}
    </View>
  );
}
