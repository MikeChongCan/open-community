import { Host } from "@expo/ui";
import { Column, DropdownMenu, DropdownMenuItem, RNHostView, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { useState } from "react";
import { Pressable } from "react-native";
import { Symbol } from "@/components/symbol";
import type { SheetAction } from "@/components/ui";
import { haptics } from "@/lib/haptics";
import { SEED } from "@/lib/material";
import { useHostColorScheme, useM3 } from "@/lib/theme";

/**
 * The overflow (⋮) icon button with a post's, comment's or page's actions in a Material 3 menu (Jetpack Compose
 * DropdownMenu) anchored to it; destructive actions in the error color, a hint as supporting text.
 */
export function MoreMenu({ actions, label = "更多", large, systemImage = "ellipsis" }: { actions: SheetAction[]; label?: string; large?: boolean; systemImage?: string }) {
  const [open, setOpen] = useState(false);
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const shown = actions.filter((a) => !a.hidden);
  const box = large ? 48 : 40;
  return (
    <Host matchContents seedColor={SEED} colorScheme={scheme}>
      <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)} color={m.surfaceContainer} properties={{ clippingEnabled: false }}>
        <DropdownMenu.Trigger>
          <RNHostView matchContents>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={label}
                hitSlop={4}
                onPress={() => {
                  haptics.light();
                  setOpen(true);
                }}
                android_ripple={{ color: `${m.onSurface}1F`, borderless: true, radius: 20 }}
                style={{ width: box, height: box, alignItems: "center", justifyContent: "center" }}
              >
                <Symbol name={systemImage} size={large ? 24 : 20} color={m.onSurfaceVariant} />
              </Pressable>
          </RNHostView>
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {shown.map((a) => (
            <DropdownMenuItem
              key={a.label}
              onClick={() => {
                setOpen(false);
                a.onPress();
              }}
            >
              <DropdownMenuItem.Text>
                <Column>
                  <ComposeText color={a.danger ? m.error : m.onSurface} style={{ typography: "bodyLarge" }}>
                    {a.label}
                  </ComposeText>
                  {a.hint ? (
                    <ComposeText color={m.onSurfaceVariant} style={{ typography: "bodySmall" }}>
                      {a.hint}
                    </ComposeText>
                  ) : null}
                </Column>
              </DropdownMenuItem.Text>
            </DropdownMenuItem>
          ))}
        </DropdownMenu.Items>
      </DropdownMenu>
    </Host>
  );
}
