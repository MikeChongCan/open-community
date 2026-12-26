import { Host } from "@expo/ui";
import { DropdownMenu, RNHostView, SelectableDropdownMenuItem, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";
import { RADIUS } from "@/lib/style";
import type { MenuChipProps } from "./menu-chip";

export type { MenuChipProps } from "./menu-chip";

/**
 * Outlined full-capsule dropdown chip ("Upcoming ⌄", "All courses ⌄", "Latest ⌄"):
 * 34 dp visible inside a 48 dp touch target, transparent fill + 1 dp outlineVariant in both modes, native DropdownMenu.
 */
export function MenuChip<T extends string>({ title, options, value, onChange }: MenuChipProps<T>) {
  const c = useColors();
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  const [open, setOpen] = useState(false);
  const current = options.find(([k]) => k === value)?.[1] ?? "";
  return (
    <Host matchContents seedColor={seed} colorScheme={scheme}>
      <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)} color={c.sheetBg as string} properties={{ clippingEnabled: false }}>
        <DropdownMenu.Trigger>
          <RNHostView matchContents>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}: ${current}`}
              onPress={() => {
                haptics.selection();
                setOpen(true);
              }}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              android_ripple={{ color: `${m.onSurface}1F`, foreground: true }}
              style={{ borderRadius: RADIUS.control, overflow: "hidden", minHeight: 48, minWidth: 48, justifyContent: "center", flexShrink: 0 }}
            >
              <View
                style={{
                  minHeight: 36,
                  paddingLeft: 16,
                  paddingRight: 12,
                  paddingVertical: 6,
                  borderRadius: RADIUS.control,
                  borderWidth: 1,
                  borderColor: m.outlineVariant,
                  backgroundColor: "transparent",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 5,
                }}
              >
                <Text numberOfLines={1} allowFontScaling style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: m.onSurface }}>
                  {current}
                </Text>
                <Symbol name="chevron.down" size={16} color={m.onSurface} />
              </View>
            </Pressable>
          </RNHostView>
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {options.map(([k, label]) => (
            // The system's one-of-several item: a screen reader hears "selected", not a check mark character.
            <SelectableDropdownMenuItem
              key={k}
              colors={{ selectedContainerColor: c.selectedBg }}
              selected={k === value}
              onClick={() => {
                setOpen(false);
                haptics.selection();
                onChange(k);
              }}
            >
              <SelectableDropdownMenuItem.Text>
                <ComposeText color={m.onSurface} style={{ typography: "bodyLarge" }}>
                  {label}
                </ComposeText>
              </SelectableDropdownMenuItem.Text>
              <SelectableDropdownMenuItem.SelectedLeadingIcon>
                <RNHostView matchContents>
                  <Symbol name="checkmark" size={20} color={m.onSurface} />
                </RNHostView>
              </SelectableDropdownMenuItem.SelectedLeadingIcon>
            </SelectableDropdownMenuItem>
          ))}
        </DropdownMenu.Items>
      </DropdownMenu>
    </Host>
  );
}
