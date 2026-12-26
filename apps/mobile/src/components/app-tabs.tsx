import { useLingui } from "@lingui/react/macro";
import { NativeTabs } from "expo-router/native-tabs";
import { useColors } from "@/lib/colors";

export type TabBadges = { notifications?: string; messages?: string };

/**
 * iOS tab bar:
 * - Standard SF Symbols (`house.fill`, `bell.fill`, `bubble.left.fill`, `magnifyingglass`) in template/monochrome
 *   rendering mode at uniform weight.
 * - 10 pt medium labels and icons: the brand on the tab you are in, secondary label on the others.
 * - Thicker system bar material so content scrolls crisply behind it; the system's red badges.
 */
export function AppTabs({ notifications, messages }: TabBadges) {
  const { t } = useLingui();
  const c = useColors();
  const active = c.tint;
  const inactive = c.secondaryLabel;
  return (
    <NativeTabs
      tintColor={active}
      iconColor={{ default: inactive, selected: active }}
      blurEffect="systemThickMaterial"
      disableTransparentOnScrollEdge
      labelStyle={{
        default: { color: inactive, fontSize: 10, fontWeight: "500" },
        selected: { color: active, fontSize: 10, fontWeight: "500" },
      }}
      minimizeBehavior="onScrollDown"
    >
      <NativeTabs.Trigger name="(home)">
        <NativeTabs.Trigger.Icon sf={{ default: "house.fill", selected: "house.fill" }} md="home" renderingMode="template" />
        <NativeTabs.Trigger.Label>{t`Home`}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(notifications)">
        <NativeTabs.Trigger.Icon sf={{ default: "bell.fill", selected: "bell.fill" }} md="notifications" renderingMode="template" />
        <NativeTabs.Trigger.Label>{t`Notifications`}</NativeTabs.Trigger.Label>
        {notifications ? <NativeTabs.Trigger.Badge>{notifications}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(messages)">
        <NativeTabs.Trigger.Icon sf={{ default: "bubble.left.fill", selected: "bubble.left.fill" }} md="chat_bubble" renderingMode="template" />
        <NativeTabs.Trigger.Label>{t`Messages`}</NativeTabs.Trigger.Label>
        {messages ? <NativeTabs.Trigger.Badge>{messages}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" role="search">
        <NativeTabs.Trigger.Icon sf={{ default: "magnifyingglass", selected: "magnifyingglass" }} md="search" renderingMode="template" />
        <NativeTabs.Trigger.Label>{t`Search`}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
