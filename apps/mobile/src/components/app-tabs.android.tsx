import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { useLingui } from "@lingui/react/macro";
import { NativeTabs } from "expo-router/native-tabs";
import { useUniwind } from "uniwind";
import { useM3 } from "@/lib/theme";
import type { TabBadges } from "./app-tabs";

export type { TabBadges } from "./app-tabs";

/**
 * Material 3 navigation bar (80 dp, equal-width destinations, above the system nav bar inset):
 * - Active destination uses filled icon; inactive destinations use outlined icons.
 * - Colours read from `useM3()` (`lib/material.android.ts`).
 */
export function AppTabs({ notifications, messages }: TabBadges) {
  const m = useM3()!;
  const { t } = useLingui();
  const dark = useUniwind().theme === "dark";
  const barBg = m.surfaceContainer;
  // Where you are takes the accent container: the fill behind the icon, and its text.
  const indicator = m.secondaryContainer;
  const active = m.onSecondaryContainer;
  const inactive = m.onSurfaceVariant;
  const triggerNativeProps = {
    android: {
      standardAppearance: {
        tabBarBackgroundColor: barBg,
        tabBarItemRippleColor: `${m.onSurface}1F`,
        tabBarItemLabelVisibilityMode: "labeled" as const,
        tabBarItemActiveIndicatorColor: indicator,
        tabBarItemActiveIndicatorEnabled: true,
        tabBarItemActiveIndicatorWidth: 64,
        tabBarItemActiveIndicatorHeight: 32,
        tabBarItemIconSize: 24,
        tabBarItemTitleSmallLabelFontSize: 12,
        tabBarItemTitleLargeLabelFontSize: 12,
        tabBarItemBadgeBackgroundColor: m.error,
        tabBarItemBadgeTextColor: m.onError,
        normal: { tabBarItemIconColor: inactive, tabBarItemTitleFontColor: inactive },
        selected: { tabBarItemIconColor: active, tabBarItemTitleFontColor: active },
      },
    },
  };
  return (
    <NativeTabs
      backgroundColor={barBg}
      indicatorColor={indicator}
      rippleColor={`${m.onSurface}1F`}
      iconColor={{ default: inactive, selected: active }}
      labelStyle={{ default: { color: inactive, fontSize: 12, fontWeight: "500" }, selected: { color: active, fontSize: 12, fontWeight: "600" } }}
      badgeBackgroundColor={m.error}
      badgeTextColor={m.onError}
      labelVisibilityMode="labeled"
      unstable_nativeProps={{ nativeContainerStyle: { backgroundColor: barBg }, colorScheme: dark ? "dark" : "light" }}
    >
      <NativeTabs.Trigger name="(home)" unstable_nativeProps={triggerNativeProps}>
        <NativeTabs.Trigger.Icon
          src={{
            default: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="home-outline" />,
            selected: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="home" />,
          }}
        />
        <NativeTabs.Trigger.Label>{t`Home`}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(notifications)" unstable_nativeProps={triggerNativeProps}>
        <NativeTabs.Trigger.Icon
          src={{
            default: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="bell-outline" />,
            selected: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="bell" />,
          }}
        />
        <NativeTabs.Trigger.Label>{t`Notifications`}</NativeTabs.Trigger.Label>
        {notifications ? <NativeTabs.Trigger.Badge>{notifications}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(messages)" unstable_nativeProps={triggerNativeProps}>
        <NativeTabs.Trigger.Icon
          src={{
            default: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="chat-outline" />,
            selected: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="chat" />,
          }}
        />
        <NativeTabs.Trigger.Label>{t`Messages`}</NativeTabs.Trigger.Label>
        {messages ? <NativeTabs.Trigger.Badge>{messages}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(search)" unstable_nativeProps={triggerNativeProps}>
        <NativeTabs.Trigger.Icon
          src={{
            default: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="magnify" />,
            selected: <NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="magnify" />,
          }}
        />
        <NativeTabs.Trigger.Label>{t`Search`}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
