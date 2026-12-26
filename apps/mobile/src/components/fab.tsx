import { Pressable, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";

/**
 * The Material 3 floating action button for a screen's main action (New post, New message): 16dp corners on primaryContainer,
 * 16dp from the bottom-right corner, level-3 shadow. Extended (with `label`) it reads as an icon and a word. Android
 * only: elsewhere it renders nothing and the screen keeps its in-page entry.
 */
export function Fab({ icon, label, accessibilityLabel, onPress, inTabs = false }: { icon: string; label?: string; accessibilityLabel?: string; onPress: () => void; /** On a tab screen the navigation bar already takes the system inset. */ inTabs?: boolean }) {
  const m = useM3();
  // Above the gesture bar on edge-to-edge screens.
  const insets = useSafeAreaInsets();
  if (!m) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      onPress={() => {
        haptics.light();
        onPress();
      }}
      android_ripple={{ color: `${m.onPrimaryContainer}1F` }}
      style={{
        position: "absolute",
        right: 16,
        bottom: 16 + (inTabs ? 0 : insets.bottom),
        height: 56,
        minWidth: 56,
        paddingHorizontal: label ? 16 : 0,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        borderRadius: 16,
        overflow: "hidden",
        backgroundColor: m.primaryContainer,
        boxShadow: "0 3px 6px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.12)",
      }}
    >
      <Symbol name={icon} size={24} color={m.onPrimaryContainer} />
      {label ? <Text style={{ fontSize: 16, lineHeight: 24, fontWeight: "500", color: m.onPrimaryContainer, paddingRight: 4 }}>{label}</Text> : null}
    </Pressable>
  );
}
