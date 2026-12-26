import { useLingui } from "@lingui/react/macro";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import { iconColor } from "@/lib/icon-color";
import { useTokens } from "@/lib/theme";
import type { TabBadges } from "./app-tabs";

/** The web build keeps the JavaScript tab bar (the native one is iOS and Android only); each tab has its own header. */
export function AppTabs({ notifications, messages }: TabBadges) {
  const tokens = useTokens();
  const { t } = useLingui();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: tokens.primary,
        tabBarInactiveTintColor: tokens.mutedForeground,
        tabBarLabelStyle: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
        // The web has no safe-area inset to grow into; give two-line and longer labels room.
        tabBarStyle: { backgroundColor: tokens.background, borderTopColor: tokens.border, height: 60, paddingBottom: 6 },
        tabBarBadgeStyle: { backgroundColor: tokens.primary, fontSize: 12 },
        sceneStyle: { backgroundColor: tokens.background },
      }}
    >
      <Tabs.Screen name="(home)" options={{ title: t`Home`, tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" color={iconColor(color)} size={size} /> }} />
      <Tabs.Screen
        name="(notifications)"
        options={{ title: t`Notifications`, tabBarBadge: notifications, tabBarIcon: ({ color, size }) => <Ionicons name="notifications-outline" color={iconColor(color)} size={size} /> }}
      />
      <Tabs.Screen
        name="(messages)"
        options={{ title: t`Messages`, tabBarBadge: messages, tabBarIcon: ({ color, size }) => <Ionicons name="chatbubbles-outline" color={iconColor(color)} size={size} /> }}
      />
      <Tabs.Screen name="(search)" options={{ title: t`Search`, tabBarIcon: ({ color, size }) => <Ionicons name="search-outline" color={iconColor(color)} size={size} /> }} />
    </Tabs>
  );
}
