
import { Button, HStack, Image, Label, Menu, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, contentShape, font, foregroundStyle, frame, padding, shapes, strokeBorder } from "@expo/ui/swift-ui/modifiers";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme } from "@/lib/theme";
import type { MenuChipProps } from "./menu-chip";
import { InlineHost } from "@/components/inline-host";

export type { MenuChipProps } from "./menu-chip";

/**
 * Outlined full-capsule 34 pt native iOS menu chip ("Upcoming ⌄", "All courses ⌄", "Latest ⌄") with 44 pt hit target
 * in both light and dark modes (transparent fill, 1 pt outline, label text).
 */
export function MenuChip<T extends string>({ title, options, value, onChange }: MenuChipProps<T>) {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  const current = options.find(([k]) => k === value)?.[1] ?? "";
  return (
    <InlineHost matchContents style={{ alignSelf: "flex-start" }} colorScheme={hostScheme}>
      <Menu
        modifiers={[accessibilityLabel(`${title}: ${current}`)]}
        label={
          <HStack
            spacing={5}
            modifiers={[
              padding({ leading: 14, trailing: 10, top: 6, bottom: 6 }),
              frame({ minHeight: 34 }),
              strokeBorder({ content: c.chipBorder as string, style: { lineWidth: 1 }, shape: "capsule" }),
              frame({ minHeight: 44 }),
              contentShape(shapes.rectangle()),
            ]}
          >
            <Text modifiers={[font({ textStyle: "subheadline", weight: "medium" }), foregroundStyle(c.label as string)]}>
              {current}
            </Text>
            <Image systemName="chevron.down" size={12} color={c.label} />
          </HStack>
        }
      >
        {options.map(([k, label]) => (
          <Button
            key={k}
            onPress={() => {
              haptics.selection();
              onChange(k);
            }}
          >
            {k === value ? <Label title={label} systemImage="checkmark" /> : <Text>{label}</Text>}
          </Button>
        ))}
      </Menu>
    </InlineHost>
  );
}
