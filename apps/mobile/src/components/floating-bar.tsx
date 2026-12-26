import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useHostColorScheme } from "@/lib/theme";
import { RADIUS } from "@/lib/style";

/** iOS 26: Liquid Glass. Checked once; older iOS, Android and the web keep the docked bar. */
const glass = Platform.OS === "ios" && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

/** Room to leave under scrolling content so its end can scroll clear of the floating bar (0 when the bar is docked). */
export function useFloatingBarInset() {
  const insets = useSafeAreaInsets();
  return glass ? Math.max(insets.bottom, 12) + 88 : 0;
}

/**
 * The action bar at the bottom of a screen (Sign up). On iOS 26 it is a glass capsule floating over the content, like
 * the tab bar; elsewhere it is docked under the content.
 */
export function FloatingBar({ children }: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const hostScheme = useHostColorScheme();
  if (glass) {
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme={hostScheme}
        style={{ position: "absolute", left: 12, right: 12, bottom: Math.max(insets.bottom, 12), borderRadius: RADIUS.full }}
      >
        <View className="min-h-16 flex-row items-center gap-3 px-5 py-2.5">{children}</View>
      </GlassView>
    );
  }
  return (
    <View className="flex-row items-center gap-3 border-t border-border bg-background px-4 pt-3" style={{ paddingBottom: insets.bottom + 12 }}>
      {children}
    </View>
  );
}
