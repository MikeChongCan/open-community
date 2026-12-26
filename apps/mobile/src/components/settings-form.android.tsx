import { Host } from "@expo/ui";
import { Switch } from "@expo/ui/jetpack-compose";
import type { ReactNode } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Chip, Field } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { UnreadDot } from "@/components/unread";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";
import { RADIUS } from "@/lib/style";

export type { TileColor } from "./settings-form";

/**
 * Settings screens (Me, Notifications, Messages and blocking, Appearance) as Android's own Settings app draws them (Material 3): a section
 * title in the primary color, its rows in one rounded surfaceContainer group with thin dividers, 16sp titles with
 * 14sp supporting text, Material switches (Jetpack Compose) and radio buttons.
 */
export function SettingsForm({ children }: { children: ReactNode }) {
  const m = useM3()!;
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: m.surface }}
      contentContainerStyle={{ gap: 24, paddingHorizontal: 16, paddingTop: 8, paddingBottom: Math.max(insets.bottom, 16) + 32 }}
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
    >
      {children}
    </ScrollView>
  );
}

export function SettingsHeader({ children }: { children: ReactNode }) {
  return <View>{children}</View>;
}

export function SettingsSection({ title, footer, children }: { title?: string; footer?: string | null; children: ReactNode }) {
  const m = useM3()!;
  return (
    <View style={{ gap: 8 }}>
      {title && (
        <Text accessibilityRole="header" style={{ paddingHorizontal: 16, fontSize: 14, lineHeight: 20, fontWeight: "500", color: m.primary }}>
          {title}
        </Text>
      )}
      {/* Rows are split by a 2dp gap of the page color (Android 16 Settings); the group clips the last one. */}
      <View style={{ borderRadius: RADIUS.sheet, overflow: "hidden", backgroundColor: m.surfaceContainer }}>
        <View style={{ marginBottom: -2 }}>{children}</View>
      </View>
      {footer && <Text style={{ paddingHorizontal: 16, fontSize: 12, lineHeight: 16, color: m.onSurfaceVariant }}>{footer}</Text>}
    </View>
  );
}

/** A row: ripple when it acts, a divider under it, 56dp tall for one line and 72dp with supporting text. */
function Row({ onPress, disabled, label, role = "button", checked, children }: { onPress?: () => void; disabled?: boolean; label?: string; role?: "button" | "switch" | "radio"; checked?: boolean; children: ReactNode }) {
  const m = useM3()!;
  return (
    <Pressable
      accessibilityRole={onPress ? role : undefined}
      accessibilityState={{ checked, disabled: !!disabled }}
      accessibilityLabel={label}
      disabled={!onPress || disabled}
      onPress={onPress}
      android_ripple={onPress ? { color: `${m.onSurface}1F` } : undefined}
      style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: m.surface, opacity: disabled ? 0.38 : 1 }}
    >
      {children}
    </Pressable>
  );
}

function Texts({ label, note, danger }: { label: string; note?: string | null; danger?: boolean }) {
  const m = useM3()!;
  return (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ fontSize: 16, lineHeight: 24, color: danger ? m.error : m.onSurface }}>{label}</Text>
      {note ? <Text style={{ fontSize: 14, lineHeight: 20, color: m.onSurfaceVariant }}>{note}</Text> : null}
    </View>
  );
}

/** The SwiftUI tile colors are iOS only; Android rows lead with a Material icon in onSurfaceVariant instead. */
export function SettingsLink({ label, note, danger, onPress, value, dot, icon }: { label: string; note?: string | null; danger?: boolean; onPress?: () => void; icon?: string; iconColor?: import("./settings-form").TileColor; value?: string | null; dot?: boolean }) {
  const m = useM3()!;
  return (
    <Row onPress={onPress} label={[label, note ?? value].filter(Boolean).join(", ")}>
      {icon && <Symbol name={icon} size={24} color={danger ? m.error : m.onSurfaceVariant} />}
      <Texts label={label} note={note ?? value} danger={danger} />
      {dot && <UnreadDot />}
    </Row>
  );
}

export function SettingsRow({ children }: { children: ReactNode }) {
  const m = useM3()!;
  return <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 2, borderBottomColor: m.surface }}>{children}</View>;
}

/** The whole row toggles the Material switch, as in Android's Settings. */
export function SettingsToggle({ label, note, value, disabled, onChange }: { label: string; note?: string | null; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  const toggle = (v: boolean) => {
    haptics.selection();
    onChange(v);
  };
  return (
    <Row onPress={() => toggle(!value)} disabled={disabled} role="switch" checked={value} label={[label, note].filter(Boolean).join(", ")}>
      <Texts label={label} note={note} />
      <Host matchContents seedColor={seed} colorScheme={scheme}>
        <Switch value={value} enabled={!disabled} onCheckedChange={toggle} colors={{ checkedTrackColor: m.primary, checkedThumbColor: m.onPrimary }} />
      </Host>
    </Row>
  );
}

/** One of a few choices: radio rows. */
export function SettingsChoice<T extends string>({ options, value, onChange }: { options: [T, string][]; value: T; onChange: (v: T) => void }) {
  const m = useM3()!;
  return (
    <>
      {options.map(([v, label]) => (
        <Row
          key={v}
          label={label}
          role="radio"
          checked={v === value}
          onPress={() => {
            if (v === value) return;
            haptics.selection();
            onChange(v);
          }}
        >
          <View style={{ width: 20, height: 20, borderRadius: RADIUS.field, borderWidth: 2, borderColor: value === v ? m.primary : m.onSurfaceVariant, alignItems: "center", justifyContent: "center" }}>
            {value === v && <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: m.primary }} />}
          </View>
          <Texts label={label} />
        </Row>
      ))}
    </>
  );
}

/** A row with a text button on the right (Unblock). */
export function SettingsAction({ label, note, action, disabled, onPress }: { label: string; note?: string | null; action: string; disabled?: boolean; onPress: () => void }) {
  const m = useM3()!;
  return (
    <Row label={label}>
      <Texts label={label} note={note} />
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={onPress}
        android_ripple={{ color: `${m.primary}1F`, borderless: false }}
        style={{ minHeight: 48, marginVertical: -4, justifyContent: "center", paddingHorizontal: 12, borderRadius: RADIUS.full, overflow: "hidden", opacity: disabled ? 0.38 : 1 }}
      >
        <Text style={{ fontSize: 14, fontWeight: "500", color: m.primary }}>{action}</Text>
      </Pressable>
    </Row>
  );
}

export function SettingsText({ children, danger }: { children: string; danger?: boolean }) {
  const m = useM3()!;
  return <Text style={{ paddingHorizontal: 16, paddingVertical: 12, fontSize: 14, lineHeight: 20, color: danger ? m.error : m.onSurfaceVariant }}>{children}</Text>;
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

export function SettingsTextField({ label, value, onChange, hint, ...props }: TextFieldProps) {
  const m = useM3()!;
  return (
    <SettingsRow>
      <Field label={label} value={value} onChangeText={onChange} hint={hint ?? undefined} notch={m.surfaceContainer} {...props} />
    </SettingsRow>
  );
}

export function SettingsValue({ label, value, note }: { label: string; value: string; note?: string }) {
  const m = useM3()!;
  return (
    <Row label={label}>
      <Texts label={label} note={note} />
      <Text style={{ fontSize: 14, color: m.onSurfaceVariant }}>{value}</Text>
    </Row>
  );
}

function ChipField({ label, hint, children }: { label: string; hint?: string | null; children: ReactNode }) {
  const m = useM3()!;
  return (
    <SettingsRow>
      <View style={{ gap: 8 }}>
        <Text style={{ fontSize: 16, lineHeight: 24, color: m.onSurface }}>{label}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>{children}</View>
        {hint && <Text style={{ fontSize: 12, lineHeight: 16, color: m.onSurfaceVariant }}>{hint}</Text>}
      </View>
    </SettingsRow>
  );
}

/** One option or none (a dropdown profile field): filter chips. */
export function SettingsMenu({ label, options, value, onChange, hint }: { label: string; options: string[]; value: string | null; onChange: (v: string | null) => void; hint?: string | null; emptyLabel?: string }) {
  return (
    <ChipField label={label} hint={hint}>
      {options.map((o) => (
        <Chip key={o} label={o} selected={value === o} onPress={() => onChange(value === o ? null : o)} />
      ))}
    </ChipField>
  );
}

export function SettingsMultiChoice({ label, options, value, onChange, hint }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; hint?: string | null }) {
  return (
    <ChipField label={label} hint={hint}>
      {options.map((o) => (
        <Chip key={o} label={o} selected={value.includes(o)} onPress={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
      ))}
    </ChipField>
  );
}
