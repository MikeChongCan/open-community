import { Host } from "@expo/ui";
import { Button, Form, HStack, Image, LabeledContent, Picker, RNHostView, Section, Spacer, Text, TextField, Toggle, useNativeState, VStack } from "@expo/ui/swift-ui";
import {
  background,
  disabled as disabledModifier,
  font,
  frame,
  headerProminence,
  foregroundStyle,
  keyboardType as keyboard,
  lineLimit,
  listRowBackground,
  listRowInsets,
  pickerStyle,
  scrollDismissesKeyboard,
  shapes,
  tag,
  textInputAutocapitalization,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { Stack } from "expo-router";
import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { useColorScheme, View } from "react-native";
import { useHostColorScheme, useTokens } from "@/lib/theme";
import { useLingui } from "@lingui/react/macro";

/**
 * Settings screens on iOS: a SwiftUI form (inset grouped rows, system switches, check-mark pickers), in the app's
 * light or dark choice and tinted with the v0.4 primary. Same rows as settings-form.tsx.
 */
export function SettingsForm({ children }: { children: ReactNode }) {
  const hostScheme = useHostColorScheme();
  const t = useTokens();
  return (
    <>
      {/* The form's grey background runs under a see-through bar, as in the system Settings. */}
      <Stack.Screen options={{ headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
      <Host style={{ flex: 1 }} colorScheme={hostScheme}>
        <Form modifiers={[tint(t.primary), scrollDismissesKeyboard("interactively")]}>{children}</Form>
      </Host>
    </>
  );
}

/** Content above the groups (the profile card), drawn by React Native on a clear row. */
export function SettingsHeader({ children }: { children: ReactNode }) {
  return (
    <Section modifiers={[listRowBackground("clear"), listRowInsets({ top: 0, leading: 0, bottom: 0, trailing: 0 })]}>
      <RNHostView matchContents={{ vertical: true }}>
        <View>{children}</View>
      </RNHostView>
    </Section>
  );
}

export function SettingsSection({ title, footer, children }: { title?: string; footer?: string | null; children: ReactNode }) {
  return (
    // A titled group's header is the small grey footnote of the system Settings, not the bold prominent one.
    <Section title={title} footer={footer ? <Text>{footer}</Text> : undefined} modifiers={title ? [headerProminence("standard")] : undefined}>
      {children}
    </Section>
  );
}

/** A label with a grey note under it, as in the system Settings. */
function Labelled({ label, note, danger }: { label: string; note?: string | null; danger?: boolean }) {
  return (
    <VStack alignment="leading" spacing={2}>
      <Text modifiers={[foregroundStyle(danger ? "red" : "primary")]}>{label}</Text>
      {note ? <Text modifiers={[font({ textStyle: "footnote" }), foregroundStyle("secondary")]}>{note}</Text> : null}
    </VStack>
  );
}

/**
 * The SwiftUI names of the system colors for icon tiles (SwiftUI's blue, orange, ... are the system colors). Rows take
 * one of these keys as `iconColor`; settings-form.tsx (web, Android) ignores the icons.
 */
export type TileColor = "blue" | "orange" | "green" | "red" | "purple" | "pink" | "teal" | "indigo" | "gray" | "yellow" | "mint" | "cyan" | "brown";

// SwiftUI is handed a string here, which it reads as a CSS color ("blue" is #0000FF), not the system's blue: the
// system colors' own values, light and dark.
const TILE_LIGHT: Record<TileColor, string> = { blue: "#007AFF", orange: "#FF9500", green: "#34C759", red: "#FF3B30", purple: "#AF52DE", pink: "#FF2D55", teal: "#30B0C7", indigo: "#5856D6", gray: "#8E8E93", yellow: "#FFCC00", mint: "#00C7BE", cyan: "#32ADE6", brown: "#A2845E" };
const TILE_DARK: Record<TileColor, string> = { blue: "#0A84FF", orange: "#FF9F0A", green: "#30D158", red: "#FF453A", purple: "#BF5AF2", pink: "#FF375F", teal: "#40C8E0", indigo: "#5E5CE6", gray: "#8E8E93", yellow: "#FFD60A", mint: "#63E6E2", cyan: "#64D2FF", brown: "#AC8E68" };

/** A white SF Symbol on a colored rounded square, as in the system Settings list. */
function IconTile({ icon, color = "blue" }: { icon: string; color?: TileColor }) {
  const host = useHostColorScheme();
  const system = useColorScheme();
  const dark = (host ?? system) === "dark";
  const fill = (dark ? TILE_DARK : TILE_LIGHT)[color];
  return (
    <Image
      systemName={icon as ComponentProps<typeof Image>["systemName"]}
      size={16}
      color="white"
      modifiers={[frame({ width: 29, height: 29 }), background(fill, shapes.roundedRectangle({ cornerRadius: 7, roundedCornerStyle: "continuous" }))]}
    />
  );
}

/**
 * A row that opens a page or runs an action; pages get the chevron, actions (Sign out) do not. `icon` draws the colored
 * tile on the left, `value` the grey current value before the chevron (Appearance: Use system setting).
 */
export function SettingsLink({ label, note, danger, onPress, icon, iconColor, value, dot }: { label: string; note?: string | null; danger?: boolean; onPress?: () => void; icon?: string; iconColor?: TileColor; value?: string | null; dot?: boolean }) {
  return (
    <Button onPress={onPress} role={danger ? "destructive" : undefined}>
      <HStack spacing={12}>
        {icon ? <IconTile icon={icon} color={iconColor} /> : null}
        <Labelled label={label} note={note} danger={danger} />
        <Spacer />
        {value ? <Text modifiers={[foregroundStyle("secondary")]}>{value}</Text> : null}
        {dot ? <Image systemName="circle.fill" size={9} color="blue" /> : null}
        {!danger ? <Image systemName="chevron.right" size={13} color="gray" /> : null}
      </HStack>
    </Button>
  );
}

/** A row drawn by React Native (the profile row on Me), on the normal row background with the row's insets. */
export function SettingsRow({ children }: { children: ReactNode }) {
  return (
    <Section>
      <RNHostView matchContents={{ vertical: true }}>
        <View>{children}</View>
      </RNHostView>
    </Section>
  );
}

export function SettingsToggle({ label, note, value, disabled, onChange }: { label: string; note?: string | null; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <Toggle isOn={value} onIsOnChange={onChange} modifiers={[disabledModifier(!!disabled)]}>
      <Labelled label={label} note={note} />
    </Toggle>
  );
}

/** One of a few choices, as the inline check-mark list of the system Settings. */
export function SettingsChoice<T extends string>({ options, value, onChange }: { options: [T, string][]; value: T; onChange: (v: T) => void }) {
  return (
    <Picker selection={value} onSelectionChange={(v) => onChange(v as T)} modifiers={[pickerStyle("inline")]}>
      {options.map(([v, label]) => (
        <Text key={v} modifiers={[tag(v)]}>
          {label}
        </Text>
      ))}
    </Picker>
  );
}

/** A row with a label and a button on the right (Unblock). */
export function SettingsAction({ label, note, action, disabled, onPress }: { label: string; note?: string | null; action: string; disabled?: boolean; onPress: () => void }) {
  return (
    <LabeledContent label={<Labelled label={label} note={note} />}>
      <Button label={action} onPress={onPress} modifiers={[disabledModifier(!!disabled)]} />
    </LabeledContent>
  );
}

/** Plain text inside a section (a note, an empty list). */
export function SettingsText({ children, danger }: { children: string; danger?: boolean }) {
  return <Text modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(danger ? "red" : { type: "hierarchical", style: "secondary" })]}>{children}</Text>;
}

type TextFieldProps = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  keyboardType?: "default" | "decimal-pad" | "url" | "email-address";
  autoCapitalize?: "none" | "sentences";
  placeholder?: string;
  maxLength?: number;
  hint?: string | null;
};

const note = [font({ textStyle: "footnote" }), foregroundStyle("secondary")];

/** A labelled text input (Name, About me, a profile field): the label above, the hint below, as one form row. */
export function SettingsTextField({ label, value, onChange, multiline, keyboardType = "default", autoCapitalize = "sentences", placeholder, maxLength, hint }: TextFieldProps) {
  const text = useNativeState(value);
  const typed = useRef(value);
  // The field keeps its own text; a change from outside (the current-location row filling in the city) is written into it.
  useEffect(() => {
    if (value !== typed.current) {
      typed.current = value;
      text.set(value);
    }
  }, [value, text]);
  return (
    <VStack alignment="leading" spacing={6}>
      <Text modifiers={note}>{label}</Text>
      <TextField
        text={text}
        placeholder={placeholder}
        maxLength={maxLength}
        axis={multiline ? "vertical" : "horizontal"}
        onTextChange={(v) => {
          typed.current = v;
          onChange(v);
        }}
        modifiers={[keyboard(keyboardType), textInputAutocapitalization(autoCapitalize === "none" ? "never" : "sentences"), ...(multiline ? [lineLimit({ min: 3, max: 10 })] : [])]}
      />
      {hint ? <Text modifiers={note}>{hint}</Text> : null}
    </VStack>
  );
}

/** A value shown but not editable here (a field the admins fill in). */
export function SettingsValue({ label, value, note: footnote }: { label: string; value: string; note?: string }) {
  return (
    <LabeledContent label={<Labelled label={label} note={footnote} />}>
      <Text modifiers={[foregroundStyle("secondary")]}>{value}</Text>
    </LabeledContent>
  );
}

/** One option or none (a dropdown profile field): the system pop-up menu. */
export function SettingsMenu({ label, options, value, onChange, hint, emptyLabel }: { label: string; options: string[]; value: string | null; onChange: (v: string | null) => void; hint?: string | null; /** The no-choice entry's name, "Not selected" by default. */ emptyLabel?: string }) {
  const { t } = useLingui();
  return (
    <VStack alignment="leading" spacing={2}>
      <Picker label={label} selection={value ?? ""} onSelectionChange={(v: string) => onChange(v || null)} modifiers={[pickerStyle("menu")]}>
        <Text modifiers={[tag("")]}>{emptyLabel ?? t`Not selected`}</Text>
        {options.map((o) => (
          <Text key={o} modifiers={[tag(o)]}>
            {o}
          </Text>
        ))}
      </Picker>
      {hint ? <Text modifiers={note}>{hint}</Text> : null}
    </VStack>
  );
}

/** Any number of options (a multi-select profile field): one row per option with a check mark. */
export function SettingsMultiChoice({ options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; hint?: string | null }) {
  return (
    <>
      {options.map((o) => (
        <Button key={o} onPress={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])}>
          <HStack>
            <Text modifiers={[foregroundStyle("primary")]}>{o}</Text>
            <Spacer />
            {value.includes(o) ? <Image systemName="checkmark" size={15} /> : null}
          </HStack>
        </Button>
      ))}
    </>
  );
}
