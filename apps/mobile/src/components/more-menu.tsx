import { useState, type ReactElement } from "react";
import { Pressable } from "react-native";
import { Symbol } from "@/components/symbol";
import { useColors, useHeaderButtonSurface } from "@/lib/colors";
import { PRESSED_OPACITY } from "@/lib/style";
import { ActionSheet, type SheetAction } from "@/components/ui";
import { useLingui } from "@lingui/react/macro";

/**
 * The "more" (ellipsis) button with a post's, comment's or page's actions. iOS shows the system pull-down menu
 * (more-menu.ios.tsx); Android and the web open the action sheet.
 */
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
  /** Drawn in place of the glyph (an avatar). */
  trigger?: ReactElement;
  /** The trigger keeps its own size instead of the 44 pt square. */
  fit?: boolean;
  /** What a press does instead; the menu is then on a long press. */
  onPrimaryAction?: () => void;
}) {
  const { t } = useLingui();
  const label = labelProp ?? t`More`;
  const [open, setOpen] = useState(false);
  const c = useColors();
  const surface = useHeaderButtonSurface();
  const glyphColor = circular ? surface.glyphColor : c.secondaryLabel;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onPrimaryAction ?? (() => setOpen(true))}
        onLongPress={onPrimaryAction ? () => setOpen(true) : undefined}
        style={({ pressed }) => ({
          width: fit ? undefined : 44,
          height: fit ? undefined : 44,
          borderRadius: circular ? 22 : 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: circular ? surface.backgroundColor : undefined,
          borderWidth: circular ? surface.borderWidth : 0,
          borderColor: circular ? surface.borderColor : undefined,
          boxShadow: circular ? surface.boxShadow : undefined,
          opacity: pressed ? PRESSED_OPACITY : 1,
        })}
      >
        {trigger ?? <Symbol name={systemImage} size={large || circular ? 18 : 17} weight="semibold" color={glyphColor} />}
      </Pressable>
      <ActionSheet open={open} actions={actions} onClose={() => setOpen(false)} />
    </>
  );
}
