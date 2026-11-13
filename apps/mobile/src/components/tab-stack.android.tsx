import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Pressable, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { orpc } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";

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

/** 问知了 and the avatar that opens 我的: trailing icon buttons of the top app bar. */
function HeaderActions() {
  const m = useM3()!;
  const me = useQuery(orpc.me.get.queryOptions());
  return (
    <View style={{ flexDirection: "row", alignItems: "center", marginRight: -8 }}>
      <IconButton
        label="问知了"
        onPress={() => {
          haptics.selection();
          router.push("/assistant");
        }}
      >
        <Symbol name="sparkles" size={24} color={m.onSurfaceVariant} />
      </IconButton>
      <IconButton
        label="我的"
        onPress={() => {
          haptics.selection();
          router.push("/me");
        }}
      >
        {me.data ? <ActorAvatar actor={me.data} size={32} showLevel={false} /> : <Symbol name="person.crop.circle" size={28} color={m.onSurfaceVariant} />}
      </IconButton>
    </View>
  );
}

/**
 * The Material 3 small top app bar inside each tab: the title in Title Large (22sp, system sans) on the surface color,
 * trailing icon buttons for 问知了 and 我的.
 */
export function TabStack({ screen, title }: { screen: string; title: string }) {
  const m = useM3()!;
  return (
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
  );
}
