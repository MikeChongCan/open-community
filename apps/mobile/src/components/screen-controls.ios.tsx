import { Button as NativeButton, Picker, Text as NativeText } from "@expo/ui/swift-ui";
import { buttonBorderShape, buttonStyle, controlSize, disabled as disabledModifier, fixedSize, pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import { Stack } from "expo-router";
import type { ComponentProps } from "react";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import type { CapsuleProps, ScreenToolbarProps, SegmentedProps } from "./screen-controls";
import { useHostColorScheme } from "@/lib/theme";
import { InlineHost } from "@/components/inline-host";


type ToolbarIcon = ComponentProps<typeof Stack.Toolbar.Button>["icon"];
type ButtonIcon = ComponentProps<typeof NativeButton>["systemImage"];

/**
 * Items in the navigation bar (right side): SF Symbol or text buttons, and a pull-down menu with check-marked
 * options (sorts, filters). The bar draws them with the system's glass.
 */
export function ScreenToolbar({ items = [], menu }: ScreenToolbarProps) {
  const c = useColors();
  const shown = items.filter((i) => !i.hidden);
  if (!shown.length && !menu) return null;
  return (
    <Stack.Toolbar placement="right">
      {menu && (
        <Stack.Toolbar.Menu icon={menu.icon as ToolbarIcon} accessibilityLabel={menu.label} title={menu.title} tintColor={c.label}>
          {menu.options.map((o) => (
            <Stack.Toolbar.MenuAction
              key={o.label}
              icon={o.icon as ToolbarIcon}
              isOn={o.selected}
              onPress={() => {
                haptics.selection();
                o.onPress();
              }}
            >
              {o.label}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
      )}
      {shown.map((i) =>
        i.icon ? (
          <Stack.Toolbar.Button
            key={i.label}
            icon={i.icon as ToolbarIcon}
            accessibilityLabel={i.label}
            disabled={i.disabled}
            variant={i.prominent ? "prominent" : undefined}
            tintColor={i.prominent ? c.tint : c.label}
            onPress={() => {
              haptics.selection();
              i.onPress();
            }}
          />
        ) : (
          <Stack.Toolbar.Button
            key={i.label}
            disabled={i.disabled}
            variant={i.prominent ? "prominent" : undefined}
            tintColor={i.prominent ? undefined : c.label}
            onPress={() => {
              haptics.selection();
              i.onPress();
            }}
          >
            {i.label}
          </Stack.Toolbar.Button>
        ),
      )}
    </Stack.Toolbar>
  );
}

/** A few mutually exclusive choices: the system segmented control. */
export function Segmented<T extends string>({ options, value, onChange, label, style }: SegmentedProps<T>) {
  const hostScheme = useHostColorScheme();
  return (
    <InlineHost matchContents={{ vertical: true }} style={style ?? { alignSelf: "stretch" }} colorScheme={hostScheme}>
      <Picker
        label={label}
        selection={value}
        onSelectionChange={(v) => {
          haptics.selection();
          onChange(v as T);
        }}
        modifiers={[pickerStyle("segmented")]}
      >
        {options.map(([v, label]) => (
          <NativeText key={v} modifiers={[tag(v)]}>
            {label}
          </NativeText>
        ))}
      </Picker>
    </InlineHost>
  );
}

/**
 * A SwiftUI capsule button sized to its content (icon + label): .borderedProminent for the main action, .bordered
 * otherwise, .borderless when `plain`; red when destructive. Plays the light haptic itself.
 */
export function Capsule({ label, icon, onPress, prominent, plain, disabled, small, size, destructive, tint: tintColor }: CapsuleProps) {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  return (
    <InlineHost matchContents colorScheme={hostScheme}>
      <NativeButton
        label={label}
        systemImage={icon as ButtonIcon}
        role={destructive ? "destructive" : undefined}
        onPress={() => {
          haptics.light();
          onPress();
        }}
        modifiers={[
          buttonStyle(prominent ? "borderedProminent" : plain ? "borderless" : "bordered"),
          buttonBorderShape("capsule"),
          controlSize(small ? "small" : (size ?? "large")),
          tint((tintColor ?? (destructive ? "red" : prominent ? c.tint : c.label)) as string),
          disabledModifier(!!disabled),
          fixedSize(),
        ]}
      />
    </InlineHost>
  );
}

/** One of several choices as the system pop-up menu (the current value with up-down chevrons), for a grouped row. */
export function MenuPicker<T extends string>({ options, value, onChange }: SegmentedProps<T>) {
  const c = useColors();
  const hostScheme = useHostColorScheme();
  return (
    <InlineHost matchContents colorScheme={hostScheme}>
      <Picker
        selection={value}
        onSelectionChange={(v) => {
          haptics.selection();
          onChange(v as T);
        }}
        modifiers={[pickerStyle("menu"), tint(c.label as string)]}
      >
        {options.map(([v, label]) => (
          <NativeText key={v} modifiers={[tag(v)]}>
            {label}
          </NativeText>
        ))}
      </Picker>
    </InlineHost>
  );
}
