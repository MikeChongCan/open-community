
import { Button, Image } from "@expo/ui/swift-ui";
import { accessibilityLabel, background, clipShape, contentShape, frame, shadow, shapes, strokeBorder } from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps } from "react";
import { useColors, useHeaderButtonSurface } from "@/lib/colors";
import { useHostColorScheme } from "@/lib/theme";
import { InlineHost } from "@/components/inline-host";

/** Unified 44 pt circular header button on iOS: white + 0.5 pt #D1D1D6 + shadow in light; #1C1C1E no ring in dark. */
export function HeaderButton({ systemImage, label, selected, onPress }: { systemImage: string; label: string; selected?: boolean; onPress: () => void }) {
  const c = useColors();
  const surface = useHeaderButtonSurface();
  const hostScheme = useHostColorScheme();
  const glyphColor = selected ? c.tint : surface.glyphColor;
  const modifiers = [
    frame({ width: 44, height: 44 }),
    background(surface.backgroundColor),
    clipShape("circle"),
    ...(surface.dark ? [] : [strokeBorder({ content: surface.borderColor, style: { lineWidth: 0.5 }, shape: "circle" }), shadow({ radius: 3, x: 0, y: 1, color: "rgba(0,0,0,0.08)" })]),
    contentShape(shapes.rectangle()),
  ];
  // A fixed size, not matchContents: see MoreMenu.
  return (
    <InlineHost style={{ width: 44, height: 44 }} colorScheme={hostScheme}>
      <Button onPress={onPress} modifiers={[accessibilityLabel(label)]}>
        <Image systemName={systemImage as ComponentProps<typeof Image>["systemName"]} size={18} color={glyphColor} modifiers={modifiers} />
      </Button>
    </InlineHost>
  );
}
