import { useLingui } from "@lingui/react/macro";
import { formatRelative } from "@terminus/client";
import { Animated, Pressable, Text, View, type ColorValue } from "react-native";
import { commentCountLabel } from "@/components/post-card-hooks";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useLikePop } from "@/lib/like-pop";
import { PRESSED_OPACITY } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";
const TARGET = android ? 48 : 44;
const ICON = android ? 24 : 22;

/**
 * A post's one action row: the thumb and its count, the bubble and its count. A count sits beside its icon, is in the
 * brand only when the viewer did it, and zero is not shown. Hidden like counts stay hidden. Long-press on the thumb:
 * who reacted.
 */
export function PostActionRow({
  liked,
  onLike,
  showLikes,
  totalReactions,
  onOpenReactions,
  showComments,
  commentCount,
  lastCommentAt,
  onOpenPost,
}: {
  liked: boolean;
  onLike: () => void;
  showLikes: boolean;
  totalReactions: number;
  onOpenReactions: () => void;
  showComments: boolean;
  commentCount: number;
  /** Feed cards: when somebody last answered. */
  lastCommentAt?: Date;
  onOpenPost: () => void;
}) {
  const { t } = useLingui();
  const c = useColors();
  const like = useLikePop();
  const ripple = android ? { color: `${c.label as string}1F`, borderless: true, radius: 22 } : undefined;
  const target = ({ pressed }: { pressed: boolean }) => ({
    minWidth: TARGET,
    minHeight: TARGET,
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: 6,
    paddingHorizontal: 12,
    opacity: pressed && !android ? PRESSED_OPACITY : 1,
  });
  const count = (value: number, color: ColorValue) =>
    value > 0 && (
      <Text dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: android ? 14 : 15, lineHeight: 20, color, fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
    );
  const likes = showLikes ? totalReactions : 0;
  const when = lastCommentAt ? formatRelative(lastCommentAt) : "";
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginHorizontal: -12 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={liked ? t`Unlike` : t`Like`}
        accessibilityValue={likes ? { text: String(likes) } : undefined}
        accessibilityState={{ selected: liked }}
        onPress={() => {
          if (!liked) like.pop();
          onLike();
        }}
        onLongPress={
          likes
            ? () => {
                haptics.selection();
                onOpenReactions();
              }
            : undefined
        }
        android_ripple={ripple}
        style={target}
      >
        <Animated.View style={like.style}>
          <Symbol name={liked ? "hand.thumbsup.fill" : "hand.thumbsup"} size={ICON} color={liked ? c.tint : c.secondaryLabel} />
        </Animated.View>
        {count(likes, liked ? c.tint : c.secondaryLabel)}
      </Pressable>
      {showComments && (
        <Pressable accessibilityRole="button" accessibilityLabel={commentCountLabel(commentCount)} onPress={onOpenPost} android_ripple={ripple} style={target}>
          <Symbol name="bubble.right" size={ICON} color={c.secondaryLabel} />
          {count(commentCount, c.secondaryLabel)}
        </Pressable>
      )}
      {showComments && lastCommentAt && (
        <Text numberOfLines={1} dynamicTypeRamp={ios ? "footnote" : undefined} style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
          {t`last comment ${when}`}
        </Text>
      )}
    </View>
  );
}
