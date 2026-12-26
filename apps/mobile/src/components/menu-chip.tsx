import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { ActionSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";

export type MenuChipProps<T extends string> = {
  title: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (next: T) => void;
};

/**
 * Outlined 34 pt menu chip ("Upcoming ⌄", "All courses ⌄", "Latest ⌄") with 44 pt hit target.
 * Web fallback opens ActionSheet; iOS uses SwiftUI Menu (menu-chip.ios.tsx) and Android uses Compose DropdownMenu (menu-chip.android.tsx).
 */
export function MenuChip<T extends string>({ title, options, value, onChange }: MenuChipProps<T>) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  const current = options.find(([k]) => k === value)?.[1] ?? "";
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${current}`}
        onPress={() => {
          haptics.selection();
          setOpen(true);
        }}
        hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
        style={({ pressed }) => ({
          minHeight: 44,
          minWidth: 44,
          justifyContent: "center",
          flexShrink: 0,
          opacity: pressed ? PRESSED_OPACITY : 1,
        })}
      >
        <View
          style={{
            minHeight: 34,
            paddingLeft: 14,
            paddingRight: 10,
            paddingVertical: 6,
            borderRadius: RADIUS.full,
            borderWidth: 1,
            borderColor: c.chipBorder,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 5,
          }}
        >
          <Text numberOfLines={1} allowFontScaling style={{ fontSize: 15, lineHeight: 20, fontWeight: "500", color: c.label }}>
            {current}
          </Text>
          <Symbol name="chevron.down" size={12} weight="semibold" color={c.secondaryLabel} />
        </View>
      </Pressable>
      <ActionSheet
        open={open}
        title={title}
        onClose={() => setOpen(false)}
        actions={options.map(([k, label]) => ({
          label: k === value ? `✓ ${label}` : label,
          selected: k === value,
          onPress: () => {
            haptics.selection();
            onChange(k);
          },
        }))}
      />
    </>
  );
}
