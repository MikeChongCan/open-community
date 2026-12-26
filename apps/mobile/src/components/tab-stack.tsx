import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Platform, Pressable, View } from "react-native";
import { orpc } from "@/lib/api";
import { serif, useTokens } from "@/lib/theme";
import { ActorAvatar } from "@/components/actor";
import { useLingui } from "@lingui/react/macro";

/** Avatar button opening Me on the right of every tab (Ask AI lives in Me). */
export function HeaderActions({ children }: { children?: React.ReactNode }) {
  const { t } = useLingui();
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <View className="flex-row items-center gap-1">
      {children}
      <Pressable accessibilityRole="button" accessibilityLabel={t`Me`} onPress={() => router.push("/me")} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
        {me.data && <ActorAvatar actor={me.data} size={32} />}
      </Pressable>
    </View>
  );
}

/**
 * The native stack inside each tab: an iOS large title that collapses into the bar as the list scrolls (the bar is
 * Liquid Glass on iOS 26), serif titles from the v0.4 design, and Ask AI + Me on the right.
 */
export function TabStack({ screen, title }: { screen: string; title: string }) {
  const t = useTokens();
  const ios = Platform.OS === "ios";
  return (
    <Stack
      screenOptions={{
        headerShown: true,
        headerLargeTitleEnabled: ios,
        headerTransparent: ios,
        headerShadowVisible: false,
        headerLargeTitleShadowVisible: false,
        headerStyle: ios ? undefined : { backgroundColor: t.background },
        headerTitleStyle: { fontFamily: serif, fontWeight: "600", color: t.foreground },
        headerLargeTitleStyle: { fontFamily: serif, fontWeight: "700", color: t.foreground },
        headerTintColor: t.foreground,
        contentStyle: { backgroundColor: t.background },
        headerRight: () => <HeaderActions />,
      }}
    >
      <Stack.Screen name={screen} options={{ title }} />
    </Stack>
  );
}
