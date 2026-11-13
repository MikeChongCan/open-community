import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Platform, Pressable, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { serif, useTokens } from "@/lib/theme";
import { ActorAvatar } from "@/components/actor";

/** 问知了 (the members' single entry, design v0.4) and the avatar that opens 我的, on the right of every tab. */
function HeaderActions() {
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <View className="flex-row items-center gap-1">
      <Pressable accessibilityRole="button" accessibilityLabel="问知了" onPress={() => router.push("/assistant")} className="h-9 flex-row items-center gap-1.5 rounded-full px-2">
        <View className="size-5 items-center justify-center rounded-[6px] bg-foreground">
          <Text className="text-xs font-semibold text-background">知</Text>
        </View>
        <Text className="text-sm text-foreground">问知了</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="我的" onPress={() => router.push("/me")} className="size-9 items-center justify-center">
        {me.data && <ActorAvatar actor={me.data} size={30} showLevel={false} />}
      </Pressable>
    </View>
  );
}

/**
 * The native stack inside each tab: an iOS large title that collapses into the bar as the list scrolls (the bar is
 * Liquid Glass on iOS 26), serif titles from the v0.4 design, and 问知了 + 我的 on the right.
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
