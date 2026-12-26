import { Host } from "@expo/ui";
import { DropdownMenu, RNHostView, SegmentedButton, SelectableDropdownMenuItem, SingleChoiceSegmentedButtonRow, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { fillMaxWidth, weight } from "@expo/ui/jetpack-compose/modifiers";
import { useState, type ReactNode } from "react";
import { Pressable, Text } from "react-native";
import { Button, Chip, ChipRow } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";
import { RADIUS } from "@/lib/style";
import type { CapsuleProps, ScreenToolbarProps, SegmentedProps } from "./screen-controls";
import { useColors } from "@/lib/colors";

export type { CapsuleProps, ScreenToolbarProps, SegmentedProps, ToolbarItem, ToolbarMenu } from "./screen-controls";

/** Navigation bar items are iOS only; Android screens keep their in-page buttons. */
export function ScreenToolbar(_: ScreenToolbarProps): ReactNode {
  return null;
}

/**
 * One of a few choices. Up to four short options: Material 3 segmented buttons (Jetpack Compose), full width, a check
 * on the selected one. More than that do not fit a phone's width, so they stay filter chips in a scrolling row.
 */
export function Segmented<T extends string>({ options, value, onChange, label }: SegmentedProps<T>) {
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  if (options.length > 4) {
    return (
      <ChipRow>
        {options.map(([v, text]) => (
          <Chip key={v} label={text} selected={value === v} onPress={() => onChange(v)} />
        ))}
      </ChipRow>
    );
  }
  return (
    <Host matchContents={{ vertical: true }} seedColor={seed} colorScheme={scheme} style={{ width: "100%" }} accessibilityLabel={label}>
      <SingleChoiceSegmentedButtonRow modifiers={[fillMaxWidth()]}>
        {options.map(([v, text]) => (
          <SegmentedButton
            key={v}
            selected={value === v}
            modifiers={[weight(1)]}
            onClick={() => {
              if (value === v) return;
              haptics.selection();
              onChange(v);
            }}
          >
            <SegmentedButton.Label>
              <ComposeText maxLines={1} overflow="ellipsis">
                {text}
              </ComposeText>
            </SegmentedButton.Label>
          </SegmentedButton>
        ))}
      </SingleChoiceSegmentedButtonRow>
    </Host>
  );
}

/**
 * One of several choices: the current one as a text button with a drop-down arrow that opens a Material 3 menu
 * (Jetpack Compose DropdownMenu), as in a form row.
 */
export function MenuPicker<T extends string>({ options, value, onChange, label }: SegmentedProps<T>) {
  const c = useColors();
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  const [open, setOpen] = useState(false);
  const current = options.find(([v]) => v === value)?.[1] ?? "";
  return (
    <Host matchContents seedColor={seed} colorScheme={scheme}>
      <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)} color={m.surfaceContainer} properties={{ clippingEnabled: false }}>
        <DropdownMenu.Trigger>
          <RNHostView matchContents>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label ? `${label}：${current}` : current}
              onPress={() => setOpen(true)}
              android_ripple={{ color: `${m.primary}1F` }}
              style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 12, paddingRight: 8, borderRadius: RADIUS.full, overflow: "hidden" }}
            >
              <Text style={{ fontSize: 14, fontWeight: "500", color: m.primary }}>{current}</Text>
              <Symbol name="chevron.down" size={18} color={m.primary} />
            </Pressable>
          </RNHostView>
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {options.map(([v, text]) => (
            <SelectableDropdownMenuItem
              key={v}
              selected={v === value}
              colors={{ selectedContainerColor: c.selectedBg }}
              onClick={() => {
                setOpen(false);
                haptics.selection();
                onChange(v);
              }}
            >
              <SelectableDropdownMenuItem.Text>
                <ComposeText color={m.onSurface} style={{ typography: "bodyLarge" }}>
                  {text}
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

/** Material 3 buttons: prominent = filled, plain = text, otherwise outlined; destructive in the error color. */
export function Capsule({ label, icon, onPress, prominent, plain, disabled, small, size, destructive }: CapsuleProps) {
  const variant = destructive ? "destructive" : prominent ? "primary" : plain ? "ghost" : "outline";
  return <Button label={label} icon={icon} onPress={onPress} small={small || size === "small"} disabled={disabled} variant={variant} />;
}
