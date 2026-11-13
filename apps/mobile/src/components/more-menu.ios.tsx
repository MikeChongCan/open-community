import { Host } from "@expo/ui";
import { Button, Image, Label, Menu, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, contentShape, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps } from "react";
import { useColors } from "@/lib/colors";
import type { SheetAction } from "@/components/ui";
import { useHostColorScheme } from "@/lib/theme";

type SFSymbol = NonNullable<ComponentProps<typeof Label>["systemImage"]>;

/** The "more" (ellipsis) button on iOS: the system pull-down menu, destructive actions in red, hints as subtitles. */
export function MoreMenu({ actions, label = "更多", large, systemImage = "ellipsis" }: { actions: SheetAction[]; label?: string; large?: boolean; systemImage?: string }) {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  const side = large ? 44 : 36;
  return (
    <Host matchContents colorScheme={hostScheme}>
      {/* The whole 36/44 pt square is the button, not just the three dots. */}
      <Menu
        label={<Image systemName={systemImage as ComponentProps<typeof Image>["systemName"]} size={large ? 19 : 17} color={c.secondaryLabel} modifiers={[frame({ width: side, height: side }), contentShape(shapes.rectangle())]} />}
        modifiers={[accessibilityLabel(label)]}
      >
        {actions
          .filter((a) => !a.hidden)
          .map((a) => (
            // Run the action once the menu has closed, so a sheet or alert it opens can present.
            <Button key={a.label} role={a.danger ? "destructive" : undefined} onPress={() => setTimeout(a.onPress, 300)}>
              {a.hint
                ? [a.icon ? <Label key="l" title={a.label} systemImage={a.icon as SFSymbol} /> : <Text key="l">{a.label}</Text>, <Text key="h">{a.hint}</Text>]
                : a.icon
                  ? <Label title={a.label} systemImage={a.icon as SFSymbol} />
                  : <Text>{a.label}</Text>}
            </Button>
          ))}
      </Menu>
    </Host>
  );
}
