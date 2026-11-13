import { Host } from "@expo/ui";
import { Button, Image } from "@expo/ui/swift-ui";
import { accessibilityLabel, contentShape, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps } from "react";
import { useColors } from "@/lib/colors";
import { useHostColorScheme } from "@/lib/theme";

/** A header button on iOS: an SF Symbol in a 44 pt square, like the system bar buttons (the bar draws the glass). */
export function HeaderButton({ systemImage, label, selected, onPress }: { systemImage: string; label: string; selected?: boolean; onPress: () => void }) {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  return (
    <Host matchContents colorScheme={hostScheme}>
      <Button onPress={onPress} modifiers={[accessibilityLabel(label)]}>
        <Image systemName={systemImage as ComponentProps<typeof Image>["systemName"]} size={18} color={selected ? c.tint : c.label} modifiers={[frame({ width: 44, height: 44 }), contentShape(shapes.rectangle())]} />
      </Button>
    </Host>
  );
}
