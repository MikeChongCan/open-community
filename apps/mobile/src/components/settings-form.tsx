import type { ReactNode } from "react";
import { ScrollView, Switch, Text, View } from "react-native";
import { Chip, Field, ListRow } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { UnreadDot } from "@/components/unread";
import { useColors } from "@/lib/colors";

/**
 * Settings screens (Me, Notifications, Messages and blocking, Appearance) built from a few rows. iOS draws them as a SwiftUI form
 * (settings-form.ios.tsx); Android and the web use these: rounded groups of rows with the v0.4 tokens.
 */
export function SettingsForm({ children }: { children: ReactNode }) {
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-5 p-4 pb-12" automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
}

/** Content above the groups (the profile card), drawn by React Native on every platform. */
export function SettingsHeader({ children }: { children: ReactNode }) {
  return <View>{children}</View>;
}

export function SettingsSection({ title, footer, children }: { title?: string; footer?: string | null; children: ReactNode }) {
  return (
    <View className="gap-2">
      {title && <Text className="px-1 text-xs font-medium text-muted-foreground">{title}</Text>}
      <View className="overflow-hidden rounded-xl border border-border">{children}</View>
      {footer && <Text className="px-1 text-meta text-muted-foreground">{footer}</Text>}
    </View>
  );
}

/** The SwiftUI system color names for the iOS icon tiles (settings-form.ios.tsx); these rows draw no icons. */
export type TileColor = "blue" | "orange" | "green" | "red" | "purple" | "pink" | "teal" | "indigo" | "gray" | "yellow" | "mint" | "cyan" | "brown";

/** A row that opens a page or runs an action. `icon` is iOS only; `value` shows as the note here. */
export function SettingsLink({ label, note, danger, onPress, value, dot }: { label: string; note?: string | null; danger?: boolean; onPress?: () => void; icon?: string; iconColor?: TileColor; value?: string | null; dot?: boolean }) {
  return <ListRow label={label} note={note ?? value} danger={danger} onPress={onPress} right={dot ? <UnreadDot /> : undefined} />;
}

/** A row drawn by React Native (the profile row on Me). */
export function SettingsRow({ children }: { children: ReactNode }) {
  return <View className="px-4 py-3">{children}</View>;
}

export function SettingsToggle({ label, note, value, disabled, onChange }: { label: string; note?: string | null; value: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <View className="min-h-14 flex-row items-center gap-3 border-b border-border px-4 py-3">
      <View className="flex-1">
        <Text className="text-body text-foreground">{label}</Text>
        {note && <Text className="text-meta text-muted-foreground">{note}</Text>}
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={label} />
    </View>
  );
}

/** One of a few choices, each a row with a check mark. */
export function SettingsChoice<T extends string>({ options, value, onChange }: { options: [T, string][]; value: T; onChange: (v: T) => void }) {
  const c = useColors();
  return (
    <>
      {options.map(([v, label]) => (
        <ListRow key={v} label={label} onPress={() => onChange(v)} right={value === v ? <Symbol name="checkmark" size={18} color={c.label} /> : <View />} />
      ))}
    </>
  );
}

/** A row with a label and a button on the right (Unblock). */
export function SettingsAction({ label, note, action, disabled, onPress }: { label: string; note?: string | null; action: string; disabled?: boolean; onPress: () => void }) {
  return (
    <ListRow
      label={label}
      note={note}
      right={
        <Text accessibilityRole="button" onPress={disabled ? undefined : onPress} className={`text-sm font-medium text-primary ${disabled ? "opacity-50" : ""}`}>
          {action}
        </Text>
      }
    />
  );
}

/** Plain text inside a section (a note, an empty list). */
export function SettingsText({ children, danger }: { children: string; danger?: boolean }) {
  return <Text className={`px-4 py-3 text-sm ${danger ? "text-destructive" : "text-muted-foreground"}`}>{children}</Text>;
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

/** A labelled text input (Name, About me, a profile field). */
export function SettingsTextField({ label, value, onChange, hint, ...props }: TextFieldProps) {
  return (
    <View className="border-b border-border px-4 py-3">
      <Field label={label} value={value} onChangeText={onChange} hint={hint ?? undefined} {...props} />
    </View>
  );
}

/** A value shown but not editable here (a field the admins fill in). */
export function SettingsValue({ label, value, note }: { label: string; value: string; note?: string }) {
  return <ListRow label={label} note={note} right={<Text className="text-body text-muted-foreground">{value}</Text>} />;
}

/** One option or none (a dropdown profile field). */
export function SettingsMenu({ label, options, value, onChange, hint }: { label: string; options: string[]; value: string | null; onChange: (v: string | null) => void; hint?: string | null; /** The no-choice entry's name (iOS menu), "Not selected" by default. */ emptyLabel?: string }) {
  return (
    <View className="gap-1.5 border-b border-border px-4 py-3">
      <Text className="text-sm font-medium text-foreground">{label}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {options.map((o) => (
          <Chip key={o} label={o} selected={value === o} onPress={() => onChange(value === o ? null : o)} />
        ))}
      </View>
      {hint && <Text className="text-meta text-muted-foreground">{hint}</Text>}
    </View>
  );
}

/** Any number of options (a multi-select profile field). */
export function SettingsMultiChoice({ label, options, value, onChange, hint }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void; hint?: string | null }) {
  return (
    <View className="gap-1.5 border-b border-border px-4 py-3">
      <Text className="text-sm font-medium text-foreground">{label}</Text>
      <View className="flex-row flex-wrap gap-1.5">
        {options.map((o) => (
          <Chip key={o} label={o} selected={value.includes(o)} onPress={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
        ))}
      </View>
      {hint && <Text className="text-meta text-muted-foreground">{hint}</Text>}
    </View>
  );
}
