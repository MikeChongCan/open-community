
import { Button, Image, Label, Menu, RNHostView, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, background, clipShape, contentShape, frame, shadow, shapes, strokeBorder } from "@expo/ui/swift-ui/modifiers";
import type { ComponentProps, ReactElement } from "react";
import { View } from "react-native";
import { useColors, useHeaderButtonSurface } from "@/lib/colors";
import type { SheetAction } from "@/components/ui";
import { useHostColorScheme } from "@/lib/theme";
import { useLingui } from "@lingui/react/macro";
import { InlineHost } from "@/components/inline-host";

type SFSymbol = NonNullable<ComponentProps<typeof Label>["systemImage"]>;

/** The "more" (ellipsis) button on iOS: always 44×44 pt hit target, unified header-button circle when `circular`. */
export function MoreMenu({
  actions,
  label: labelProp,
  large,
  circular,
  systemImage = "ellipsis",
  trigger,
  fit,
  onPrimaryAction,
}: {
  actions: SheetAction[];
  label?: string;
  large?: boolean;
  circular?: boolean;
  systemImage?: string;
  trigger?: ReactElement;
  /** The trigger keeps its own size (a capsule in a row) instead of the 44 pt square of a bar button. */
  fit?: boolean;
  /** What a tap does instead; the menu is then on a long press, anchored to the trigger. */
  onPrimaryAction?: () => void;
}) {
  const { t } = useLingui();
  const label = labelProp ?? t`More`;
  const c = useColors();
  const surface = useHeaderButtonSurface();
  const hostScheme = useHostColorScheme();
  const glyphColor = circular ? surface.glyphColor : c.secondaryLabel;
  const modifiers = [
    frame({ width: 44, height: 44 }),
    ...(circular
      ? [
          background(surface.backgroundColor),
          clipShape("circle"),
          ...(surface.dark ? [] : [strokeBorder({ content: surface.borderColor, style: { lineWidth: 0.5 }, shape: "circle" }), shadow({ radius: 3, x: 0, y: 1, color: "rgba(0,0,0,0.08)" })]),
        ]
      : []),
    contentShape(shapes.rectangle()),
  ];
  // A fixed size, not matchContents: a navigation bar item is sized once, before SwiftUI reports a measurement.
  return (
    <InlineHost matchContents={fit} style={fit ? undefined : { width: 44, height: 44 }} colorScheme={hostScheme}>
      <Menu
        label={
          trigger ? (
            <RNHostView matchContents>
              <View pointerEvents="none" style={fit ? undefined : { width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
                {trigger}
              </View>
            </RNHostView>
          ) : (
            <Image systemName={systemImage as ComponentProps<typeof Image>["systemName"]} size={large || circular ? 18 : 17} color={glyphColor} modifiers={modifiers} />
          )
        }
        modifiers={[accessibilityLabel(label)]}
        onPrimaryAction={onPrimaryAction}
      >
        {actions
          .filter((a) => !a.hidden)
          .map((a) => {
            const icon = a.selected ? ("checkmark" as SFSymbol) : (a.icon as SFSymbol | undefined);
            return (
              // Run the action once the menu has closed, so a sheet or alert it opens can present.
              <Button key={a.label} role={a.danger ? "destructive" : undefined} onPress={() => setTimeout(a.onPress, 300)}>
                {a.hint
                  ? [icon ? <Label key="l" title={a.label} systemImage={icon} /> : <Text key="l">{a.label}</Text>, <Text key="h">{a.hint}</Text>]
                  : icon
                    ? <Label title={a.label} systemImage={icon} />
                    : <Text>{a.label}</Text>}
              </Button>
            );
          })}
      </Menu>
    </InlineHost>
  );
}
