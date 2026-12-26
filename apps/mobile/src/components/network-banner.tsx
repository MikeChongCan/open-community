import { onlineManager } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useSegments } from "expo-router";
import { Animated, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { useM3 } from "@/lib/theme";
import { Trans } from "@lingui/react/macro";

const ios = process.env.EXPO_OS === "ios";
/** A moment of no network (a tunnel, a handover) is not worth a banner. */
const SHOW_AFTER = 1000;
/** A floating tab bar (iOS 26) with its margin: tab roots have a large title under the bar, so the banner rides above the tab bar there. */
const TAB_BAR = 92;
/** Standard inline navigation bar (iOS) and top app bar (Material 3) heights. */
const BAR_HEIGHT = 44;
/** Material 3 navigation bar height; the Android banner is a snackbar-style bar above it so it never covers a header or filter row. */
const NAV_BAR = 80;

const useOnline = () => useSyncExternalStore(onlineManager.subscribe.bind(onlineManager), () => onlineManager.isOnline(), () => true);

/**
 * "No connection" under the navigation bar while the device is offline: a quiet system-style strip on iOS (like Mail's),
 * a Material 3 banner on Android. It does not take touches; the cached screen underneath stays usable.
 */
export function NetworkBanner() {
  const online = useOnline();
  const [visible, setVisible] = useState(false);
  const progress = useState(() => new Animated.Value(0))[0];
  const insets = useSafeAreaInsets();
  const c = useColors();
  const m = useM3()!;
  const segments: string[] = useSegments();
  // A tab root's expanded large title would sit under a strip pinned below the bar, so there it floats above the tab bar.
  const tabRoot = segments[0] === "(tabs)" && segments.length <= 3;

  // Back online hides the banner at once.
  if (online && visible) setVisible(false);
  useEffect(() => {
    if (online) return;
    const timer = setTimeout(() => setVisible(true), SHOW_AFTER);
    return () => clearTimeout(timer);
  }, [online]);

  useEffect(() => {
    Animated.timing(progress, { toValue: visible ? 1 : 0, duration: 220, useNativeDriver: true }).start();
  }, [visible, progress]);

  const style = {
    position: "absolute" as const,
    left: 0,
    right: 0,
    ...(ios ? (tabRoot ? { bottom: insets.bottom + TAB_BAR } : { top: insets.top + BAR_HEIGHT }) : { bottom: insets.bottom + (tabRoot ? NAV_BAR : 0) }),
    opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [tabRoot || !ios ? 8 : -8, 0] }) }],
  };

  if (ios) {
    return (
      <Animated.View pointerEvents="none" accessibilityRole="alert" accessibilityElementsHidden={!visible} style={style}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 6, paddingHorizontal: 16, backgroundColor: c.secondarySystemBackground, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.separator, ...(tabRoot ? { marginHorizontal: 16, borderRadius: 16, borderCurve: "continuous" as const } : {}) }}>
          <Symbol name="wifi.slash" size={14} weight="semibold" color={c.systemOrange} fallback="cloud-offline-outline" />
          <Text dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, fontWeight: "500", color: c.label }}>
            <Trans>No connection. Showing saved content.</Trans>
          </Text>
        </View>
      </Animated.View>
    );
  }
  return (
    <Animated.View pointerEvents="none" accessibilityRole="alert" importantForAccessibility={visible ? "yes" : "no-hide-descendants"} style={{ ...style, paddingHorizontal: 8, paddingBottom: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48, paddingVertical: 12, paddingHorizontal: 16, borderRadius: 4, backgroundColor: m.inverseSurface, elevation: 6 }}>
        <Symbol name="wifi.slash" size={20} color={m.inverseOnSurface} fallback="cloud-offline-outline" />
        <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, color: m.inverseOnSurface }}>
          <Trans>No connection. Showing saved content.</Trans>
        </Text>
      </View>
    </Animated.View>
  );
}
