import { NativeTabs } from "expo-router/unstable-native-tabs";
import { useM3 } from "@/lib/theme";
import type { TabBadges } from "./app-tabs";

export type { TabBadges } from "./app-tabs";

/**
 * The Material 3 navigation bar: every destination labelled, the active one in a pill (secondaryContainer), the bar on
 * surfaceContainer, Material icons, error-colored badges. 搜索 is a regular destination here (role="search" is iOS only).
 */
export function AppTabs({ notifications, messages }: TabBadges) {
  const m = useM3()!;
  return (
    <NativeTabs
      backgroundColor={m.surfaceContainer}
      indicatorColor={m.secondaryContainer}
      rippleColor={`${m.onSurface}1F`}
      iconColor={{ default: m.onSurfaceVariant, selected: m.onSecondaryContainer }}
      labelStyle={{ default: { color: m.onSurfaceVariant, fontSize: 12, fontWeight: "500" }, selected: { color: m.onSurface, fontSize: 12, fontWeight: "600" } }}
      badgeBackgroundColor={m.error}
      badgeTextColor={m.onError}
      labelVisibilityMode="labeled"
    >
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Icon md="home" />
        <NativeTabs.Trigger.Label>首页</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(spaces)">
        <NativeTabs.Trigger.Icon md="grid_view" />
        <NativeTabs.Trigger.Label>空间</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(notifications)">
        <NativeTabs.Trigger.Icon md="notifications" />
        <NativeTabs.Trigger.Label>通知</NativeTabs.Trigger.Label>
        {notifications ? <NativeTabs.Trigger.Badge>{notifications}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(messages)">
        <NativeTabs.Trigger.Icon md="forum" />
        <NativeTabs.Trigger.Label>消息</NativeTabs.Trigger.Label>
        {messages ? <NativeTabs.Trigger.Badge>{messages}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)">
        <NativeTabs.Trigger.Icon md="search" />
        <NativeTabs.Trigger.Label>搜索</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
