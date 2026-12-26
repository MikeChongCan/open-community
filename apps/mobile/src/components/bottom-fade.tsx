import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { useM3 } from "@/lib/theme";

const android = process.env.EXPO_OS === "android";

/**
 * Edge chrome at the bottom of scrolling screens:
 * - `mode="tab"`:
 *   - iOS: none (content scrolls crisply behind the floating Liquid Glass tab bar with no tall fade hiding text).
 *   - Android: 1 dp `outlineVariant` hairline directly above the 80 dp Material 3 navigation bar.
 * - `mode="nav"`:
 *   - Android pushed screens: 24 dp surface-to-transparent scrim above the 3-button / gesture navigation bar plus
 *     solid surface behind the system buttons so body text never sits underneath them.
 */
export function BottomEdgeScrim({ mode }: { mode: "tab" | "nav" }) {
  const insets = useSafeAreaInsets();
  const m = useM3();
  const dark = useUniwind().theme === "dark";

  if (!android) return null;

  if (mode === "tab") {
    if (!m) return null;
    return (
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 1,
          backgroundColor: m.outlineVariant,
        }}
      />
    );
  }

  const surface = (m?.surface ?? (dark ? "#000000" : "#FFFFFF")) as string;
  const clear = dark ? "rgba(0, 0, 0, 0)" : "rgba(255, 255, 255, 0)";
  const navHeight = insets.bottom;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        height: 24 + navHeight,
      }}
    >
      <View
        style={{
          height: 24,
          backgroundImage: `linear-gradient(to bottom, ${clear} 0%, ${surface} 100%)`,
        }}
      />
      {navHeight > 0 && <View style={{ height: navHeight, backgroundColor: surface }} />}
    </View>
  );
}
