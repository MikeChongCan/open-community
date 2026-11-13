import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Image, Pressable, Text, View } from "react-native";
import { useUniwind } from "uniwind";
import { Symbol } from "@/components/symbol";
import { fileSource, orpc } from "@/lib/api";
import { useColors, useNavColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

/** Native bar items keep the assistant and profile in the navigation bar on every tab. */
export function TabStack({ screen, title }: { screen: string; title: string }) {
  const colors = useColors();
  const nav = useNavColors();
  const me = useQuery(orpc.me.get.queryOptions());
  // The brand blue sinks into the dark-mode glass button; the system label color keeps the ✨ readable there.
  const assistantTint = useUniwind().theme === "dark" ? nav.label : colors.tint;
  return (
    <Stack
      screenOptions={{
        headerShown: true,
        headerLargeTitleEnabled: true,
        headerTransparent: true,
        headerShadowVisible: false,
        headerLargeTitleShadowVisible: false,
        headerTitleStyle: { color: nav.label },
        headerLargeTitleStyle: { color: nav.label },
        headerTintColor: colors.tint,
        headerBackButtonDisplayMode: "minimal",
        contentStyle: { backgroundColor: nav.background },
      }}
    >
      <Stack.Screen name={screen} options={{ title }}>
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button icon="sparkles" accessibilityLabel="问知了" tintColor={assistantTint} onPress={() => { haptics.selection(); router.push("/assistant"); }} />
          <Stack.Toolbar.View hidesSharedBackground>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="我的"
              onPress={() => { haptics.selection(); router.push("/me"); }}
              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
            >
              {me.data ? <BarAvatar name={me.data.displayName} url={me.data.avatarUrl} /> : <Symbol name="person.crop.circle" size={30} color={colors.tint} />}
            </Pressable>
          </Stack.Toolbar.View>
        </Stack.Toolbar>
      </Stack.Screen>
    </Stack>
  );
}

/**
 * The profile avatar inside the bar. Toolbar views live in a native container that does not always carry the app's
 * trait collection, so semantic PlatformColors resolved light there (black initial on a dark fill). Concrete
 * light/dark values follow the theme instead.
 */
function BarAvatar({ name, url }: { name: string; url?: string | null }) {
  const dark = useUniwind().theme === "dark";
  const size = 30;
  return (
    <View
      accessibilityElementsHidden
      style={{ width: size, height: size, borderRadius: size / 2, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: dark ? "#48484A" : "#D1D1D6" }}
    >
      {url ? (
        <Image source={fileSource(url)} style={{ width: size, height: size }} resizeMode="cover" />
      ) : (
        <Text style={{ fontSize: 14, fontWeight: "600", color: dark ? "#FFFFFF" : "#1C1C1E" }}>{name.slice(0, 1)}</Text>
      )}
    </View>
  );
}
