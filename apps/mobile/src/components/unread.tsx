import { Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import { useM3 } from "@/lib/theme";

/** "9+" past nine, so a long absence never widens the row. */
export const unreadLabel = (count: number) => (count > 9 ? "9+" : String(count));

/** A count pill for a space with new posts or messages. */
export function UnreadBadge({ count }: { count: number }) {
  const c = useColors();
  // Android: Material 3 on-primary, which is dark on the light dark-mode primary (white would be unreadable there).
  const on = useM3()?.onPrimary ?? "#fff";
  if (count <= 0) return null;
  return (
    <View accessibilityLabel={`${count} 条未读`} style={{ minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
      <Text style={{ fontSize: 13, fontWeight: "600", color: on }}>{unreadLabel(count)}</Text>
    </View>
  );
}

/** A dot for a community with something new in it. */
export function UnreadDot({ label = "有新内容" }: { label?: string }) {
  const c = useColors();
  return <View accessibilityLabel={label} style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: c.tint }} />;
}
