import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Pressable, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { Symbol } from "@/components/symbol";
import { orpc } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";
import { useLingui } from "@lingui/react/macro";

/** A Material 3 icon button: 48dp target, 40dp ripple circle, 24dp icon. */
function IconButton({ label, onPress, children }: { label: string; onPress: () => void; children: React.ReactNode }) {
  const m = useM3()!;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      android_ripple={{ color: `${m.onSurface}1F`, borderless: true, radius: 20 }}
      style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
    >
      {children}
    </Pressable>
  );
}

/** Avatar button opening Me (48×48 dp touch target); Ask AI lives in Me and the header ••• menu. */
export function HeaderActions({ children }: { children?: React.ReactNode }) {
  const { t } = useLingui();
  const m = useM3()!;
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <View style={{ flexDirection: "row", alignItems: "center", marginRight: -8 }}>
      {children}
      <IconButton
        label={t`Me`}
        onPress={() => {
          haptics.selection();
          router.push("/me");
        }}
      >
        {me.data ? <ActorAvatar actor={me.data} size={34} /> : <Symbol name="person.crop.circle" size={28} color={m.onSurface} />}
      </IconButton>
    </View>
  );
}

/**
 * The Material 3 small top app bar inside each tab: the title in Title Large (22sp, system sans) on flat systemBackground,
 * trailing Me avatar button (48 dp target).
 */
export function TabStack({ screen, title }: { screen: string; title: string }) {
  const m = useM3()!;
  return (
    <View style={{ flex: 1, backgroundColor: m.surface }}>
      <Stack
        screenOptions={{
          headerShown: true,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: m.surface },
          headerTitleStyle: { fontSize: 22, fontWeight: "400", color: m.onSurface },
          headerTintColor: m.onSurface,
          contentStyle: { backgroundColor: m.surface },
          headerRight: () => <HeaderActions />,
        }}
      >
        <Stack.Screen name={screen} options={{ title }} />
      </Stack>
      <BottomEdgeScrim mode="tab" />
    </View>
  );
}
