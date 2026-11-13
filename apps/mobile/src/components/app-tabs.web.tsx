import Ionicons from "@expo/vector-icons/Ionicons";
import { Tabs } from "expo-router";
import { useTokens } from "@/lib/theme";
import type { TabBadges } from "./app-tabs";

/** The web build keeps the JavaScript tab bar (the native one is iOS and Android only); each tab has its own header. */
export function AppTabs({ notifications, messages }: TabBadges) {
  const t = useTokens();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.primary,
        tabBarInactiveTintColor: t.mutedForeground,
        tabBarLabelStyle: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
        // The web has no safe-area inset to grow into; give CJK labels room.
        tabBarStyle: { backgroundColor: t.background, borderTopColor: t.border, height: 60, paddingBottom: 6 },
        tabBarBadgeStyle: { backgroundColor: t.primary, fontSize: 12 },
        sceneStyle: { backgroundColor: t.background },
      }}
    >
      <Tabs.Screen name="(home)" options={{ title: "首页", tabBarIcon: ({ color, size }) => <Ionicons name="home-outline" color={color} size={size} /> }} />
      <Tabs.Screen name="(spaces)" options={{ title: "空间", tabBarIcon: ({ color, size }) => <Ionicons name="grid-outline" color={color} size={size} /> }} />
      <Tabs.Screen
        name="(notifications)"
        options={{ title: "通知", tabBarBadge: notifications, tabBarIcon: ({ color, size }) => <Ionicons name="notifications-outline" color={color} size={size} /> }}
      />
      <Tabs.Screen
        name="(messages)"
        options={{ title: "消息", tabBarBadge: messages, tabBarIcon: ({ color, size }) => <Ionicons name="chatbubbles-outline" color={color} size={size} /> }}
      />
      <Tabs.Screen name="(search)" options={{ title: "搜索", tabBarIcon: ({ color, size }) => <Ionicons name="search-outline" color={color} size={size} /> }} />
    </Tabs>
  );
}
