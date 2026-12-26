import { Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";
import { useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";

/** "9+" past nine, so a long absence never widens the row. */
export const unreadLabel = (count: number) => (count > 9 ? "9+" : String(count));

/** A count pill for a space with new posts or messages. */
export function UnreadBadge({ count }: { count: number }) {
  const c = useColors();
  if (count <= 0) return null;
  return (
    <View accessibilityLabel={plural(count, { one: "# unread", other: "# unread" })} style={{ minWidth: 22, minHeight: 22, paddingHorizontal: 6, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
      <Text style={{ fontSize: 13, fontWeight: "600", color: c.onPrimary }}>{unreadLabel(count)}</Text>
    </View>
  );
}

/** How many new posts a space has: blue like all that waits for you, a bare number beside a chat's filled badge. */
export function UnreadCount({ count }: { count: number }) {
  const c = useColors();
  return (
    <Text accessibilityLabel={plural(count, { one: "# unread", other: "# unread" })} style={{ fontSize: 15, fontWeight: "600", color: c.tint, fontVariant: ["tabular-nums"] }}>
      {unreadLabel(count)}
    </Text>
  );
}

/** A dot for a community with something new in it. */
export function UnreadDot({ label }: { label?: string }) {
  const { t } = useLingui();
  const c = useColors();
  return <View accessibilityLabel={label ?? t`New activity`} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.tint }} />;
}
