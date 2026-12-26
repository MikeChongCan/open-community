import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { HeaderAvatarButton } from "@/components/community-hub";
import { useNavColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

export type TabAction = { icon: ComponentProps<typeof Stack.Toolbar.Button>["icon"]; label: string; onPress: () => void };

/**
 * The trailing items of an iOS tab's navigation bar: the page's own actions, then your face. A screen that renders
 * this replaces the stack's default, which is your face alone. Native toolbar items take the place of `headerRight`,
 * so a page's button has to be one of them to show at all. iOS only.
 */
export function TabToolbar({ actions = [] }: { actions?: TabAction[] }) {
  const nav = useNavColors();
  return (
    <Stack.Toolbar placement="right">
      {actions.map((a) => (
        <Stack.Toolbar.Button
          key={a.label}
          icon={a.icon}
          accessibilityLabel={a.label}
          tintColor={nav.label}
          onPress={() => {
            haptics.selection();
            a.onPress();
          }}
        />
      ))}
      <Stack.Toolbar.View hidesSharedBackground>
        <HeaderAvatarButton />
      </Stack.Toolbar.View>
    </Stack.Toolbar>
  );
}
