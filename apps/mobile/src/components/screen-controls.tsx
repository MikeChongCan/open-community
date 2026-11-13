import type { ReactNode } from "react";
import type { ColorValue, StyleProp, ViewStyle } from "react-native";
import { Button, Chip, ChipRow } from "@/components/ui";

/**
 * Small native controls for the iOS branches of the screens: navigation-bar items and menus, the segmented control,
 * the pop-up menu picker and capsule buttons. iOS draws them with SwiftUI / the native toolbar
 * (screen-controls.ios.tsx); Android and the web keep the design-system pieces.
 */

export type ToolbarItem = { label: string; icon?: string; onPress: () => void; disabled?: boolean; prominent?: boolean; hidden?: boolean };
export type ToolbarMenu = { label: string; icon: string; title?: string; options: { label: string; icon?: string; selected?: boolean; onPress: () => void }[] };
export type ScreenToolbarProps = { items?: ToolbarItem[]; menu?: ToolbarMenu };
export type SegmentedProps<T extends string> = {
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
  /** The accessibility label of the control (iOS). */
  label?: string;
  /** iOS: the native control's frame (full width by default). */
  style?: StyleProp<ViewStyle>;
};
export type CapsuleProps = {
  label: string;
  /** SF Symbol before the label. */
  icon?: string;
  onPress: () => void;
  /** Filled in the tint (.borderedProminent); otherwise the grey capsule (.bordered). */
  prominent?: boolean;
  /** Plain tinted text (.borderless). */
  plain?: boolean;
  disabled?: boolean;
  /** Shorthand for size "small". */
  small?: boolean;
  /** Control size; "large" by default ("small" when `small`). */
  size?: "small" | "regular" | "large";
  destructive?: boolean;
  tint?: ColorValue;
};

/** Navigation bar items are iOS only (screen-controls.ios.tsx); elsewhere the screens keep their in-page buttons. */
export function ScreenToolbar(_: ScreenToolbarProps): ReactNode {
  return null;
}

/** One of a few choices; iOS draws the system segmented control. */
export function Segmented<T extends string>({ options, value, onChange }: SegmentedProps<T>) {
  return (
    <ChipRow>
      {options.map(([v, label]) => (
        <Chip key={v} label={label} selected={value === v} onPress={() => onChange(v)} />
      ))}
    </ChipRow>
  );
}

/** One of several choices; iOS draws the system pop-up menu button. */
export function MenuPicker<T extends string>(props: SegmentedProps<T>) {
  return <Segmented {...props} />;
}

/** A capsule button on iOS (SwiftUI); the design-system button elsewhere. */
export function Capsule({ label, icon, onPress, prominent, plain, disabled, small, size, destructive }: CapsuleProps) {
  const variant = destructive ? "destructive" : prominent ? "primary" : plain ? "ghost" : "outline";
  return <Button label={label} icon={icon} onPress={onPress} small={small || size === "small"} disabled={disabled} variant={variant} />;
}
