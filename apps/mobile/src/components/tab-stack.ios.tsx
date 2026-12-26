import { Stack } from "expo-router";
import { View } from "react-native";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { HeaderAvatarButton } from "@/components/community-hub";
import { useNavColors } from "@/lib/colors";
import { TAB_SCROLL_EDGES } from "@/lib/style";

/**
 * Native bar items keep the profile button in the navigation bar on every tab. A tab with buttons of its own draws
 * them with `TabToolbar`, which keeps your face after them.
 */
export function TabStack({ screen, title }: { screen: string; title: string }) {
  const nav = useNavColors();
  return (
    <View style={{ flex: 1, backgroundColor: nav.background }}>
      <Stack
        screenOptions={{
          headerShown: true,
          headerLargeTitleEnabled: true,
          headerTransparent: true,
          headerShadowVisible: false,
          headerLargeTitleShadowVisible: false,
          headerTitleStyle: { color: nav.label },
          headerLargeTitleStyle: { color: nav.label },
          headerTintColor: nav.label,
          headerBackButtonDisplayMode: "minimal",
          contentStyle: { backgroundColor: nav.background },
          scrollEdgeEffects: TAB_SCROLL_EDGES,
        }}
      >
        <Stack.Screen name={screen} options={{ title }}>
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.View hidesSharedBackground>
              <HeaderAvatarButton />
            </Stack.Toolbar.View>
          </Stack.Toolbar>
        </Stack.Screen>
      </Stack>
      <BottomEdgeScrim mode="tab" />
    </View>
  );
}
