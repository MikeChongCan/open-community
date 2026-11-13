import { NativeTabs } from "expo-router/unstable-native-tabs";
import { useTokens } from "@/lib/theme";

export type TabBadges = { notifications?: string; messages?: string };

/**
 * The system tab bar (UITabBar with Liquid Glass on iOS 26, Material 3 on Android) with SF Symbols / Material icons.
 * 搜索 is the search role: on iOS 26 it sits apart at the end of the bar and opens straight into the search field.
 */
export function AppTabs({ notifications, messages }: TabBadges) {
  const t = useTokens();
  return (
    <NativeTabs tintColor={t.primary} minimizeBehavior="onScrollDown">
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Icon sf={{ default: "house", selected: "house.fill" }} md="home" />
        <NativeTabs.Trigger.Label>首页</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(spaces)">
        <NativeTabs.Trigger.Icon sf={{ default: "square.grid.2x2", selected: "square.grid.2x2.fill" }} md="grid_view" />
        <NativeTabs.Trigger.Label>空间</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(notifications)">
        <NativeTabs.Trigger.Icon sf={{ default: "bell", selected: "bell.fill" }} md="notifications" />
        <NativeTabs.Trigger.Label>通知</NativeTabs.Trigger.Label>
        {notifications ? <NativeTabs.Trigger.Badge>{notifications}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(messages)">
        <NativeTabs.Trigger.Icon sf={{ default: "bubble.left.and.bubble.right", selected: "bubble.left.and.bubble.right.fill" }} md="forum" />
        <NativeTabs.Trigger.Label>消息</NativeTabs.Trigger.Label>
        {messages ? <NativeTabs.Trigger.Badge>{messages}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" role="search">
        <NativeTabs.Trigger.Label>搜索</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
