import { Children, useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ColorValue, type TextInputProps, type TextProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { router } from "expo-router";
import { useKeyboardShown } from "@/lib/chat-screens";
import { closeScreen } from "@/lib/close-screen";
import { sheetPortal } from "@/lib/sheet-portal";
import { serif, useM3 } from "@/lib/theme";
import { useColors } from "@/lib/colors";
import { NativeActionSheet, NativeFormSheet } from "@/components/native-sheets";
import { Symbol } from "@/components/symbol";

/**
 * The shared pieces of design system v0.4, with the web's names (apps/web/src/components): serif headings, the
 * grey Agent mark, avatars (people round, agents rounded squares), and the restricted / empty / loading / error
 * states of §5.1. On iOS the same components draw as the system does (docs/design/mobile-native.md): system font and
 * semantic colors (PlatformColor), capsule buttons, filled fields and chips, no outlines, SF Symbols.
 */

const ios = process.env.EXPO_OS === "ios";
const WHITE = "#FFFFFF";
/** Ripple and pressed-state overlays (Material 3 state layers): the content color at 12% / 10%. */
const layer = (color: string, alpha = "1F") => `${color}${alpha}`;

export function Heading({ className, style, ...props }: TextProps & { className?: string }) {
  const c = useColors();
  if (ios) return <Text {...props} className={`text-foreground ${className ?? "text-title"}`} style={[{ fontWeight: "700", color: c.label }, style]} />;
  return <Text {...props} className={`font-semibold text-foreground ${className ?? "text-title"}`} style={[{ fontFamily: serif, letterSpacing: -0.2 }, style]} />;
}

export function AgentBadge() {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ borderRadius: 5, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 5 }}>
        <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, fontWeight: "500", color: c.secondaryLabel }}>
          Agent
        </Text>
      </View>
    );
  }
  return (
    <View className="rounded-sm border border-input bg-muted px-1.5">
      <Text className="text-xs font-medium text-agent-mark">Agent</Text>
    </View>
  );
}

/** Imported from another platform and not signed in yet: shown in the directory, with no presence and no messages. */
export function UnclaimedBadge() {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ borderRadius: 5, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 5 }}>
        <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, fontWeight: "500", color: c.secondaryLabel }}>
          未认领
        </Text>
      </View>
    );
  }
  return (
    <View className="rounded-sm border border-dashed border-input px-1.5">
      <Text className="text-xs font-medium text-muted-foreground">未认领</Text>
    </View>
  );
}

export function Avatar({ name, kind, size = 40 }: { name: string; kind: "human" | "agent" | "space"; size?: number }) {
  const c = useColors();
  const radius = kind === "human" ? size / 2 : size * 0.28;
  const initials = name.slice(0, 2);
  const fontSize = Math.max(12, Math.round(size * 0.4));
  if (ios) {
    return (
      <View style={{ width: size, height: size, borderRadius: radius, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
        {initials ? <Text style={{ fontSize, fontWeight: "600", color: c.label }}>{initials}</Text> : <Symbol name="person.fill" size={size * 0.5} color={c.secondaryLabel} />}
      </View>
    );
  }
  return (
    <View
      className={kind === "human" ? "items-center justify-center bg-accent" : "items-center justify-center border border-input bg-muted"}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      {initials ? (
        <Text className={kind === "human" ? "font-semibold text-accent-foreground" : "font-semibold text-agent-mark"} style={{ fontSize }}>
          {initials}
        </Text>
      ) : (
        <Symbol name="person.fill" size={size * 0.5} color={c.secondaryLabel} />
      )}
    </View>
  );
}

/**
 * Nothing here yet. iOS: like the system's ContentUnavailableView, with an optional SF Symbol (`icon`) above the
 * title and the action as a capsule.
 */
export function EmptyState({ title, description, action, icon }: { title: string; description?: string; action?: { label: string; onPress: () => void }; icon?: string }) {
  const c = useColors();
  const m = useM3();
  if (ios) {
    return (
      <View style={{ alignItems: "center", gap: 6, paddingHorizontal: 32, paddingVertical: 48 }}>
        {icon && (
          <View style={{ marginBottom: 6 }}>
            <Symbol name={icon} size={44} color={c.tertiaryLabel} />
          </View>
        )}
        <Text dynamicTypeRamp="title3" style={{ textAlign: "center", fontSize: 20, fontWeight: "600", color: c.label }}>
          {title}
        </Text>
        {description && (
          <Text dynamicTypeRamp="subheadline" style={{ textAlign: "center", fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
            {description}
          </Text>
        )}
        {action && <Button small variant="secondary" label={action.label} onPress={action.onPress} className="mt-3" />}
      </View>
    );
  }
  if (m) {
    // Material 3: an icon in onSurfaceVariant, Title Large, Body Medium, a tonal button.
    return (
      <View style={{ alignItems: "center", gap: 8, paddingHorizontal: 32, paddingVertical: 48 }}>
        {icon && (
          <View style={{ marginBottom: 8 }}>
            <Symbol name={icon} size={48} color={m.onSurfaceVariant} />
          </View>
        )}
        <Text style={{ textAlign: "center", fontSize: 22, lineHeight: 28, color: m.onSurface }}>{title}</Text>
        {description && <Text style={{ textAlign: "center", fontSize: 14, lineHeight: 20, color: m.onSurfaceVariant }}>{description}</Text>}
        {action && <Button variant="secondary" label={action.label} onPress={action.onPress} className="mt-4" />}
      </View>
    );
  }
  return (
    <View className="items-center gap-2 px-6 py-12">
      <Text className="text-center text-body font-semibold text-foreground">{title}</Text>
      {description && <Text className="text-center text-sm text-muted-foreground">{description}</Text>}
      {action && (
        <Pressable onPress={action.onPress} className="mt-2 h-11 items-center justify-center rounded-md border border-input px-4">
          <Text className="font-medium text-foreground">{action.label}</Text>
        </Pressable>
      )}
    </View>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const description = (error as Error | null)?.message || "出了点问题，请稍后再试。";
  if (ios || process.env.EXPO_OS === "android") return <EmptyState icon="exclamationmark.triangle" title="没能加载出来" description={description} action={onRetry ? { label: "重试", onPress: onRetry } : undefined} />;
  return (
    <View className="items-center gap-2 px-6 py-12">
      <Text className="text-center text-body font-semibold text-foreground">没能加载出来</Text>
      <Text className="text-center text-sm text-muted-foreground">{description}</Text>
      {onRetry && (
        <Pressable onPress={onRetry} className="mt-2 h-11 items-center justify-center rounded-md border border-input px-4">
          <Text className="font-medium text-foreground">重试</Text>
        </Pressable>
      )}
    </View>
  );
}

/** Grey rows shaped like a list while it loads (never a spinner). */
export function SkeletonRows({ count = 4 }: { count?: number }) {
  const c = useColors();
  const fill = ios ? { backgroundColor: c.tertiarySystemFill, borderCurve: "continuous" as const } : undefined;
  return (
    <View className="gap-3 p-4" accessibilityLabel="加载中">
      {Array.from({ length: count }, (_, i) => (
        <View key={i} className="flex-row items-center gap-3">
          <View className="size-10 rounded-full bg-muted" style={fill} />
          <View className="flex-1 gap-2">
            <View className="h-3.5 w-1/3 rounded bg-muted" style={fill} />
            <View className="h-3 w-2/3 rounded bg-muted" style={fill} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Pending, error, empty, then the content: the list states of design system §5.1 in one place. */
export function ListState<T>({ query, empty, children }: { query: { data?: T; error: unknown; isPending: boolean; refetch: () => unknown }; empty?: ReactNode; children?: ReactNode }) {
  if (query.isPending) return <SkeletonRows />;
  if (query.error) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  return <>{empty ?? children}</>;
}

/** Lock, one line of why, the blocked action disabled, and one way forward (design system §5.1). */
export function RestrictedAction({ title, reason, blocked, action, children }: { title: string; reason?: string; blocked?: string; action?: { label: string; onPress: () => void; disabled?: boolean }; children?: ReactNode }) {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ gap: 12, padding: 16, borderRadius: 14, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill }}>
        <View style={{ flexDirection: "row", gap: 12 }}>
          <IconTile icon="lock.fill" color={c.systemGray} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
              {title}
            </Text>
            {reason && (
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                {reason}
              </Text>
            )}
          </View>
        </View>
        {children}
        {(blocked || action) && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {blocked && <Button variant="secondary" label={blocked} disabled onPress={() => {}} />}
            {action && <Button label={action.label} disabled={action.disabled} onPress={action.onPress} />}
          </View>
        )}
      </View>
    );
  }
  return (
    <View className="gap-3 rounded-2xl border border-border p-4">
      <View className="flex-row gap-3">
        <View className="size-9 items-center justify-center rounded-lg bg-muted">
          <Symbol name="lock.fill" size={18} color={c.secondaryLabel} />
        </View>
        <View className="flex-1 gap-1">
          <Text className="text-body font-semibold text-foreground">{title}</Text>
          {reason && <Text className="text-sm text-muted-foreground">{reason}</Text>}
        </View>
      </View>
      {children}
      <View className="flex-row flex-wrap gap-2">
        {blocked && (
          <View className="h-11 items-center justify-center rounded-md border border-input bg-muted px-4 opacity-60">
            <Text className="font-medium text-muted-foreground">{blocked}</Text>
          </View>
        )}
        {action && (
          <Pressable disabled={action.disabled} onPress={action.onPress} className="h-11 items-center justify-center rounded-md bg-primary px-4 disabled:opacity-50">
            <Text className="font-medium text-primary-foreground">{action.label}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** "已代你 X · 撤销" (design system §5 rule 6): one line after an action that can be taken back. */
export function UndoToast({ message, agentName, onUndo, onClose }: { message: string; agentName?: string; onUndo: () => void; onClose: () => void }) {
  const c = useColors();
  const m = useM3();
  const text = agentName ? `${agentName}已代你${message}` : message;
  if (ios) {
    return (
      <View
        style={{ position: "absolute", left: 16, right: 16, bottom: 16, flexDirection: "row", alignItems: "center", gap: 12, borderRadius: 26, borderCurve: "continuous", backgroundColor: c.label, paddingLeft: 20, paddingRight: 8, minHeight: 52 }}
      >
        <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.systemBackground }}>
          {text}
        </Text>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onUndo} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 4 }}>
          <Text style={{ fontSize: 15, fontWeight: "600", color: c.systemBackground }}>撤销</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭" hitSlop={8} onPress={onClose} style={{ width: 36, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="xmark" size={14} weight="semibold" color={c.systemBackground} />
        </Pressable>
      </View>
    );
  }
  if (m) {
    // Material 3 snackbar: inverse surface, 4dp corners, the action in inversePrimary.
    return (
      <View
        accessibilityLiveRegion="polite"
        style={{ position: "absolute", left: 16, right: 16, bottom: 16, minHeight: 48, flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 4, backgroundColor: m.inverseSurface, paddingLeft: 16, paddingRight: 4, boxShadow: "0 3px 6px rgba(0, 0, 0, 0.2)" }}
      >
        <Text style={{ flex: 1, paddingVertical: 14, fontSize: 14, lineHeight: 20, color: m.inverseOnSurface }}>{text}</Text>
        <Pressable accessibilityRole="button" onPress={onUndo} android_ripple={{ color: layer(m.inversePrimary) }} style={{ minHeight: 40, justifyContent: "center", paddingHorizontal: 12, borderRadius: 20, overflow: "hidden" }}>
          <Text style={{ fontSize: 14, fontWeight: "500", color: m.inversePrimary }}>撤销</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭" onPress={onClose} android_ripple={{ color: layer(m.inverseOnSurface), borderless: true, radius: 20 }} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="xmark" size={24} color={m.inverseOnSurface} />
        </Pressable>
      </View>
    );
  }
  return (
    <View className="absolute inset-x-4 bottom-4 flex-row items-center gap-3 rounded-xl bg-foreground px-4 py-3">
      <Text className="flex-1 text-sm text-background">{text}</Text>
      <Pressable hitSlop={8} onPress={onUndo}>
        <Text className="text-sm font-semibold text-background">撤销</Text>
      </Pressable>
      <Pressable hitSlop={8} accessibilityLabel="关闭" onPress={onClose} className="opacity-70">
        <Symbol name="xmark" size={14} color={c.systemBackground} />
      </Pressable>
    </View>
  );
}

type ButtonVariant = "primary" | "outline" | "ghost" | "secondary" | "destructive";
const BUTTON: Record<ButtonVariant, [string, string]> = {
  primary: ["bg-primary", "text-primary-foreground"],
  outline: ["border border-input bg-background", "text-foreground"],
  ghost: ["", "text-muted-foreground"],
  secondary: ["bg-muted", "text-foreground"],
  destructive: ["bg-destructive", "text-primary-foreground"],
};

/**
 * A button at the 44px touch height (36 when `small`), in the web's variants. iOS draws them as the system does:
 * primary = filled capsule in the tint (.borderedProminent), outline / secondary = grey capsule with tinted text
 * (.bordered), ghost = plain tinted text, destructive = filled red capsule. `icon` is an SF Symbol before the label.
 */
export function Button({
  label,
  onPress,
  variant = "primary",
  small,
  disabled,
  className,
  accessibilityLabel,
  icon,
}: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  small?: boolean;
  disabled?: boolean;
  className?: string;
  accessibilityLabel?: string;
  icon?: string;
}) {
  const c = useColors();
  const m = useM3();
  if (ios) {
    const height = small ? 34 : 44;
    const filled = variant === "primary" || variant === "destructive";
    const background = variant === "primary" ? c.tint : variant === "destructive" ? c.systemRed : variant === "ghost" ? undefined : c.tertiarySystemFill;
    const color = filled ? WHITE : variant === "ghost" && disabled ? c.tertiaryLabel : c.tint;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={small ? 5 : 0}
        className={className}
        style={({ pressed }) => ({
          minHeight: height,
          paddingHorizontal: variant === "ghost" ? 8 : small ? 14 : 20,
          borderRadius: height / 2,
          borderCurve: "continuous",
          backgroundColor: background,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
        })}
      >
        {icon && <Symbol name={icon} size={small ? 14 : 16} weight="semibold" color={color} />}
        <Text numberOfLines={1} dynamicTypeRamp={small ? "subheadline" : "body"} style={{ color, fontSize: small ? 15 : 17, fontWeight: "600" }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  if (m) {
    // Material 3 common buttons: full-rounded, 40dp (32dp small), Label Large; primary = filled, secondary = filled
    // tonal, outline = outlined, ghost = text, destructive = filled in the error role. 48dp touch target.
    const height = small ? 32 : 40;
    const container = disabled
      ? variant === "ghost" || variant === "outline"
        ? undefined
        : layer(m.onSurface)
      : { primary: m.primary, secondary: m.secondaryContainer, destructive: m.error, outline: undefined, ghost: undefined }[variant];
    const content = disabled ? `${m.onSurface}61` : { primary: m.onPrimary, secondary: m.onSecondaryContainer, destructive: m.onError, outline: m.primary, ghost: m.primary }[variant];
    const pad = variant === "ghost" ? 12 : small ? 12 : icon ? 16 : 24;
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={(48 - height) / 2}
        android_ripple={{ color: layer(content) }}
        className={className}
        style={{
          minHeight: height,
          paddingLeft: pad,
          paddingRight: icon && variant !== "ghost" && !small ? pad + 8 : pad,
          borderRadius: height / 2,
          overflow: "hidden",
          backgroundColor: container,
          borderWidth: variant === "outline" ? 1 : 0,
          borderColor: disabled ? layer(m.onSurface) : m.outline,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
        }}
      >
        {icon && <Symbol name={icon} size={18} color={content} />}
        <Text numberOfLines={1} style={{ color: content, fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0.1 }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  const [box, text] = BUTTON[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`${small ? "h-9 px-3" : "h-11 px-4"} ${icon ? "flex-row gap-1.5" : ""} items-center justify-center rounded-md ${box} ${disabled ? "opacity-50" : ""} ${className ?? ""}`}
    >
      {icon && <Symbol name={icon} size={small ? 14 : 16} color={filled(variant) ? c.systemBackground : c.label} />}
      <Text className={`${small ? "text-sm" : "text-body"} font-medium ${text}`}>{label}</Text>
    </Pressable>
  );
}
const filled = (v: ButtonVariant) => v === "primary" || v === "destructive";

/** A pill to pick one of a few options (tabs, sorts, filters). iOS: a filled capsule, the tint when selected. */
export function Chip({ label, selected, onPress, disabled, icon }: { label: string; selected?: boolean; onPress: () => void; disabled?: boolean; /** SF Symbol before the label. */ icon?: string }) {
  const c = useColors();
  const m = useM3();
  if (ios) {
    return (
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: !!selected, disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={{ top: 5, bottom: 5 }}
        style={({ pressed }) => ({
          height: 34,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
          justifyContent: "center",
          paddingHorizontal: 14,
          borderRadius: 17,
          borderCurve: "continuous",
          backgroundColor: selected ? c.tint : c.tertiarySystemFill,
          opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
        })}
      >
        {icon && <Symbol name={icon} size={14} weight="semibold" color={selected ? WHITE : c.label} />}
        <Text numberOfLines={1} dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: selected ? "600" : "500", color: selected ? WHITE : c.label }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  if (m) {
    // Material 3 filter chip: 32dp, 8dp corners, outlineVariant border; selected = secondaryContainer with a check.
    const content = selected ? m.onSecondaryContainer : m.onSurfaceVariant;
    return (
      <Pressable
        accessibilityRole="tab"
        accessibilityState={{ selected: !!selected, disabled: !!disabled }}
        disabled={disabled}
        onPress={onPress}
        hitSlop={8}
        android_ripple={{ color: layer(content) }}
        style={{
          height: 32,
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: selected || icon ? 8 : 16,
          paddingRight: 16,
          borderRadius: 8,
          overflow: "hidden",
          borderWidth: selected ? 0 : 1,
          borderColor: m.outlineVariant,
          backgroundColor: selected ? m.secondaryContainer : undefined,
          opacity: disabled ? 0.38 : 1,
        }}
      >
        {(selected || icon) && <Symbol name={selected && !icon ? "checkmark" : icon!} size={18} color={selected ? m.onSecondaryContainer : m.primary} />}
        <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", letterSpacing: 0.1, color: content }}>
          {label}
        </Text>
      </Pressable>
    );
  }
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: !!selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      android_ripple={{ color: `${c.tint as string}33`, borderless: false }}
      className={`h-8 shrink-0 flex-row items-center justify-center gap-1.5 overflow-hidden rounded-lg px-3 ${selected ? "bg-accent" : "border border-input"} ${disabled ? "opacity-50" : ""}`}
    >
      {selected && !icon && <Symbol name="checkmark" size={16} color={c.tint} />}
      {icon && <Symbol name={icon} size={16} color={selected ? c.tint : c.secondaryLabel} />}
      <Text className={`text-sm font-medium ${selected ? "text-accent-foreground" : "text-muted-foreground"}`}>{label}</Text>
    </Pressable>
  );
}

/** A row of chips that scrolls sideways when it does not fit. */
export function ChipRow({ children }: { children: ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName="gap-2" className="grow-0">
      {children}
    </ScrollView>
  );
}

/**
 * A text input with its label and, below it, a hint or the error. iOS: a filled rounded field (no outline), the
 * label as a footnote above it, system placeholder color.
 */
export function Field({ label, hint, error, className, notch, ...props }: TextInputProps & { label?: string; hint?: string; error?: string | null; className?: string; /** Android: the color behind the field, for the label's gap in the outline. */ notch?: string }) {
  const c = useColors();
  if (ios) {
    return (
      <View style={{ gap: 6 }}>
        {label && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>
            {label}
          </Text>
        )}
        <TextInput
          placeholderTextColor={c.placeholderText}
          {...props}
          className={className}
          style={[
            {
              minHeight: props.multiline ? 96 : 44,
              paddingHorizontal: 12,
              paddingVertical: props.multiline ? 10 : 0,
              borderRadius: 10,
              borderCurve: "continuous",
              backgroundColor: c.tertiarySystemFill,
              fontSize: 17,
              color: c.label,
            },
            props.multiline ? { textAlignVertical: "top" } : null,
            props.style,
          ]}
        />
        {error ? (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 4 }}>
            {error}
          </Text>
        ) : hint ? (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>
            {hint}
          </Text>
        ) : null}
      </View>
    );
  }
  if (process.env.EXPO_OS === "android") return <M3Field label={label} hint={hint} error={error} className={className} notch={notch} {...props} />;
  return (
    <View className="gap-1.5">
      {label && <Text className="text-sm font-medium text-foreground">{label}</Text>}
      <TextInput
        placeholderTextColor="#8f8a80"
        {...props}
        className={`${props.multiline ? "min-h-24 py-2.5" : "h-11"} rounded-lg border border-input bg-background px-3 text-body text-foreground ${className ?? ""}`}
        style={[props.multiline ? { textAlignVertical: "top" } : null, props.style]}
      />
      {error ? <Text className="text-sm text-destructive">{error}</Text> : hint ? <Text className="text-meta text-muted-foreground">{hint}</Text> : null}
    </View>
  );
}

/**
 * Material 3 outlined text field: 56dp, 4dp corners, a 1dp outline that turns 2dp primary while focused (error when
 * there is one). The label sits inside the field as Body Large and floats onto the outline as Body Small (with a gap
 * in the outline) once the field is focused or filled; supporting text below in Body Small. `notch` is the color
 * behind the field (the label's gap): the surface by default.
 */
function M3Field({ label, hint, error, className, onFocus, onBlur, notch, placeholder, ...props }: TextInputProps & { label?: string; hint?: string; error?: string | null; className?: string; notch?: string }) {
  const m = useM3()!;
  const [focused, setFocused] = useState(false);
  const filled = (props.value ?? props.defaultValue ?? "") !== "";
  const floated = !!label && (focused || filled);
  const progress = useRef(new Animated.Value(floated ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(progress, { toValue: floated ? 1 : 0, duration: 150, useNativeDriver: true }).start();
  }, [floated, progress]);
  const accent = error ? m.error : focused ? m.primary : null;
  const labelColor = error ? m.error : focused ? m.primary : m.onSurfaceVariant;
  return (
    <View style={{ gap: 4 }}>
      <View>
        <TextInput
          accessibilityLabel={label}
          placeholder={label && !focused ? undefined : placeholder}
          placeholderTextColor={m.onSurfaceVariant}
          cursorColor={m.primary}
          selectionColor={`${m.primary}66`}
          selectionHandleColor={m.primary}
          {...props}
          onFocus={(e) => (setFocused(true), onFocus?.(e))}
          onBlur={(e) => (setFocused(false), onBlur?.(e))}
          className={className}
          style={[
            {
              minHeight: props.multiline ? 112 : 56,
              paddingHorizontal: accent ? 15 : 16,
              paddingVertical: props.multiline ? (accent ? 15 : 16) : 0,
              borderRadius: 4,
              borderWidth: accent ? 2 : 1,
              borderColor: accent ?? m.outline,
              fontSize: 16,
              color: m.onSurface,
            },
            props.multiline ? { textAlignVertical: "top" } : null,
            props.style,
          ]}
        />
        {label && (
          <Animated.View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 12,
              top: 16,
              paddingHorizontal: 4,
              backgroundColor: floated ? (notch ?? m.surface) : "transparent",
              transformOrigin: "left center",
              transform: [
                { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [0, -28] }) },
                { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0.75] }) },
              ],
            }}
          >
            <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 24, color: labelColor }}>
              {label}
            </Text>
          </Animated.View>
        )}
      </View>
      {error ? (
        <Text style={{ paddingHorizontal: 16, fontSize: 12, lineHeight: 16, color: m.error }}>{error}</Text>
      ) : hint ? (
        <Text style={{ paddingHorizontal: 16, fontSize: 12, lineHeight: 16, color: m.onSurfaceVariant }}>{hint}</Text>
      ) : null}
    </View>
  );
}

/**
 * The dimmed area behind a sheet or popover; tapping it closes. It sits behind the content as a sibling (not around
 * it), so VoiceOver and UI tests still reach every control inside the sheet instead of one "关闭" button.
 */
export function Backdrop({ onPress, className = "bg-black/40" }: { onPress: () => void; className?: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel="关闭" className={className} style={StyleSheet.absoluteFill} onPress={onPress} />;
}

export type SheetAction = { label: string; onPress: () => void; danger?: boolean; hint?: string; hidden?: boolean; /** SF Symbol shown beside the label in iOS menus. */ icon?: string };

/**
 * The "更多" menu on phones. iOS: the system action sheet (SwiftUI confirmation dialog), or a native sheet when it has
 * a custom header (quick reactions). Elsewhere: a sheet from the bottom with one row per action. 取消 closes it.
 */
export function ActionSheet({ open, title, header, actions, onClose }: { open: boolean; title?: string; header?: ReactNode; actions: SheetAction[]; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const c = useColors();
  const shown = actions.filter((a) => !a.hidden);
  if (NativeActionSheet && !header) return <NativeActionSheet open={open} title={title} actions={shown} onClose={onClose} />;
  const rows = (
    <>
      {title && (
        <Text className="px-4 py-2 text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>
          {title}
        </Text>
      )}
      {header}
      {shown.map((a) => (
        <Pressable
          key={a.label}
          accessibilityRole="menuitem"
          className="min-h-12 justify-center rounded-xl px-4 py-2 active:bg-muted"
          style={ios ? ({ pressed }) => ({ borderCurve: "continuous", backgroundColor: pressed ? c.tertiarySystemFill : undefined }) : undefined}
          onPress={() => {
            onClose();
            // In the native sheet, wait for it to go so what the action opens (a sheet, a dialog) can present.
            if (NativeFormSheet) setTimeout(a.onPress, 350);
            else a.onPress();
          }}
        >
          <Text className={`text-body ${a.danger ? "text-destructive" : "text-foreground"}`} style={ios ? { fontSize: 17, color: a.danger ? c.systemRed : c.label } : undefined}>
            {a.label}
          </Text>
          {a.hint && (
            <Text className="text-meta text-muted-foreground" style={ios ? { fontSize: 13, color: c.secondaryLabel } : undefined}>
              {a.hint}
            </Text>
          )}
        </Pressable>
      ))}
    </>
  );
  if (NativeFormSheet) {
    return (
      <NativeFormSheet open={open} onClose={onClose}>
        <View className="px-2 pt-6" style={{ paddingBottom: insets.bottom + 8 }}>
          {rows}
        </View>
      </NativeFormSheet>
    );
  }
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 justify-end">
        <Backdrop onPress={onClose} />
        <View className="rounded-t-2xl bg-background px-2 pt-2" style={{ paddingBottom: insets.bottom + 8 }}>
          {rows}
          <Pressable accessibilityRole="button" className="mt-1 min-h-12 items-center justify-center rounded-xl bg-muted" onPress={onClose}>
            <Text className="text-body font-medium text-foreground">取消</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

type SheetSubmit = { label: string; onPress: () => void; disabled?: boolean; danger?: boolean };

/**
 * 取消, the title and the action across the top of a sheet with text fields, as in the system sheets: the keyboard
 * never covers them. iOS: the system sheet header (17 pt semibold title, tinted text buttons).
 */
export function SheetBar({ title, submit, onClose }: { title: string; submit: SheetSubmit; onClose: () => void }) {
  const c = useColors();
  const m = useM3();
  if (ios) {
    return (
      <View style={{ minHeight: 44, flexDirection: "row", alignItems: "center" }}>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={8} style={({ pressed }) => ({ minHeight: 44, minWidth: 64, justifyContent: "center", opacity: pressed ? 0.5 : 1 })}>
          <Text style={{ fontSize: 17, color: c.tint }}>取消</Text>
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, textAlign: "center", fontSize: 17, fontWeight: "600", color: c.label }}>
          {title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !!submit.disabled }}
          disabled={submit.disabled}
          onPress={submit.onPress}
          hitSlop={8}
          style={({ pressed }) => ({ minHeight: 44, minWidth: 64, alignItems: "flex-end", justifyContent: "center", opacity: pressed ? 0.5 : 1 })}
        >
          <Text style={{ fontSize: 17, fontWeight: "600", color: submit.disabled ? c.tertiaryLabel : submit.danger ? c.systemRed : c.tint }}>{submit.label}</Text>
        </Pressable>
      </View>
    );
  }
  if (m) {
    // Material 3 full-screen dialog bar: close icon button, Title Large, the action as a text button.
    return (
      <View style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 4, marginHorizontal: -8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="取消" onPress={onClose} android_ripple={{ color: layer(m.onSurface), borderless: true, radius: 20 }} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="xmark" size={24} color={m.onSurface} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontSize: 22, lineHeight: 28, color: m.onSurface }}>
          {title}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !!submit.disabled }}
          disabled={submit.disabled}
          onPress={submit.onPress}
          android_ripple={{ color: layer(submit.danger ? m.error : m.primary) }}
          style={{ minHeight: 40, justifyContent: "center", paddingHorizontal: 12, borderRadius: 20, overflow: "hidden" }}
        >
          <Text style={{ fontSize: 14, fontWeight: "500", letterSpacing: 0.1, color: submit.disabled ? `${m.onSurface}61` : submit.danger ? m.error : m.primary }}>{submit.label}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View className="min-h-11 flex-row items-center">
      <Pressable accessibilityRole="button" onPress={onClose} className="min-h-11 min-w-16 justify-center">
        <Text className="text-body text-foreground">取消</Text>
      </Pressable>
      <Heading numberOfLines={1} className="flex-1 text-center text-body font-semibold">
        {title}
      </Heading>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !!submit.disabled }}
        disabled={submit.disabled}
        onPress={submit.onPress}
        className="min-h-11 min-w-16 items-end justify-center"
      >
        <Text className={`text-body font-semibold ${submit.danger ? "text-destructive" : "text-primary"} ${submit.disabled ? "opacity-40" : ""}`}>{submit.label}</Text>
      </Pressable>
    </View>
  );
}

/** Puts the form into the sheet route while open (lib/sheet-portal); the route closing calls onClose. */
function RouteSheet({ open, page, ...sheet }: { open: boolean; page?: boolean; title: string; description?: string; submit: SheetSubmit; onClose: () => void; children: ReactNode }) {
  const owner = useRef({}).current;
  // Every render while open: the route shows the latest text, errors and button states.
  useEffect(() => {
    if (open) sheetPortal.set({ owner, ...sheet });
  });
  useEffect(() => {
    if (!open) return;
    router.push(page ? "/sheet-page" : "/sheet");
    return () => {
      if (sheetPortal.get()?.owner === owner && sheetPortal.take()) router.back();
    };
  }, [open, owner, page]);
  return null;
}

/**
 * A sheet with a short form. Without text fields it is the native sheet sized to its content (iOS) and the
 * buttons come with the children. With `submit` (a form you type into) the action moves to a top bar; on iOS the
 * sheet is a native screens sheet (see RouteSheet), where the first tap with the keyboard up is not lost.
 */
export function FormSheet({
  open,
  title,
  description,
  submit,
  page,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  description?: string;
  submit?: SheetSubmit;
  /** iOS with `submit`: a page sheet whose body scrolls above the keyboard and its accessory bar, for long writing. Ignored elsewhere. */
  page?: boolean;
  onClose: () => void;
  /** Android Material sheet: pinned under the scrolling form, above the keyboard (the editing toolbar). Elsewhere it follows the children. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  const c = useColors();
  const m = useM3();
  const heading = ios ? (
    <Text accessibilityRole="header" style={{ textAlign: "center", fontSize: 17, fontWeight: "600", color: c.label }}>
      {title}
    </Text>
  ) : m ? (
    <Text accessibilityRole="header" style={{ fontSize: 24, lineHeight: 32, color: m.onSurface }}>
      {title}
    </Text>
  ) : (
    <Heading className="text-title-sm">{title}</Heading>
  );
  const body = (
    <>
      {submit ? <SheetBar title={title} submit={submit} onClose={onClose} /> : heading}
      {description && (
        <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel, textAlign: submit ? undefined : "center" } : m ? { fontSize: 14, lineHeight: 20, color: m.onSurfaceVariant } : undefined}>
          {description}
        </Text>
      )}
      {children}
      {footer}
    </>
  );
  if (NativeFormSheet && !submit) {
    return (
      <NativeFormSheet open={open} onClose={onClose}>
        <View className="gap-3 px-5 pt-7" style={{ paddingBottom: insets.bottom + 12 }}>
          {body}
        </View>
      </NativeFormSheet>
    );
  }
  if (submit && Platform.OS === "ios") {
    return <RouteSheet open={open} page={page} title={title} description={description} submit={submit} onClose={onClose}>{children}</RouteSheet>;
  }
  if (m) {
    // Material 3 modal bottom sheet with text fields: 28dp top corners, drag handle, surfaceContainerLow; drawn edge
    // to edge so the sheet rides on top of the keyboard (the inset comes from the keyboard avoiding view).
    return (
      <Modal visible={open} transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
        <KeyboardAvoidingView style={{ flex: 1, justifyContent: "flex-end" }} behavior="padding">
          <Backdrop onPress={onClose} className="bg-black/30" />
          <View style={{ maxHeight: "90%", borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: m.surfaceContainerLow, paddingBottom: keyboard ? 0 : insets.bottom + 12 }}>
            <View style={{ alignSelf: "center", width: 32, height: 4, borderRadius: 2, marginTop: 16, marginBottom: 4, backgroundColor: m.onSurfaceVariant, opacity: 0.4 }} />
            {/* A form's action bar and toolbar stay put; only the fields scroll (the keyboard never hides them). */}
            {submit && <View style={{ paddingHorizontal: 24 }}><SheetBar title={title} submit={submit} onClose={onClose} /></View>}
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 16, paddingHorizontal: 24, paddingTop: 8, paddingBottom: 8 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              {submit ? <>{description && <Text style={{ fontSize: 14, lineHeight: 20, color: m.onSurfaceVariant }}>{description}</Text>}{children}</> : body}
            </ScrollView>
            {footer}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    );
  }
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      {/* The modal covers the whole screen, so no offset: the sheet rides on top of the keyboard. */}
      <KeyboardAvoidingView className="flex-1 justify-end" behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <Backdrop onPress={onClose} />
        <View className="max-h-[90%] rounded-t-2xl bg-background" style={{ paddingBottom: insets.bottom + 12 }}>
          <ScrollView contentContainerClassName="gap-3 p-5" keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive">
            {body}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A grey note in a rounded box (held post, closed comments, notices). iOS: a filled box, the tone in the text color. */
export function Notice({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "danger" | "success" | "accent" }) {
  const c = useColors();
  const m = useM3();
  // Text with values in it ("另有 {n} 条…") arrives as several strings, not one: all of it goes in a <Text>.
  const plain = Children.toArray(children).every((ch) => typeof ch === "string" || typeof ch === "number");
  if (ios) {
    const color = { muted: c.secondaryLabel, danger: c.systemRed, success: c.systemGreen, accent: c.tint }[tone];
    return (
      <View style={{ borderRadius: 12, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 16, paddingVertical: 12 }}>
        {plain ? (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, lineHeight: 20, color }}>
            {children}
          </Text>
        ) : (
          children
        )}
      </View>
    );
  }
  if (m) {
    const [bg, fg] = { muted: [m.surfaceContainerHigh, m.onSurfaceVariant], danger: [m.errorContainer, m.onErrorContainer], success: [m.surfaceContainerHigh, c.systemGreen], accent: [m.secondaryContainer, m.onSecondaryContainer] }[tone];
    return (
      <View style={{ borderRadius: 12, backgroundColor: bg, paddingHorizontal: 16, paddingVertical: 12 }}>
        {plain ? <Text style={{ fontSize: 14, lineHeight: 20, color: fg }}>{children}</Text> : children}
      </View>
    );
  }
  const box = { muted: "bg-muted", danger: "bg-destructive/10", success: "bg-success-surface", accent: "bg-accent" }[tone];
  const text = { muted: "text-muted-foreground", danger: "text-destructive", success: "text-success", accent: "text-accent-foreground" }[tone];
  return <View className={`rounded-xl px-4 py-3 ${box}`}>{plain ? <Text className={`text-sm ${text}`}>{children}</Text> : children}</View>;
}

/** A section title inside a screen. iOS: Title 3 in the system font. */
export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const c = useColors();
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Text accessibilityRole="header" dynamicTypeRamp={ios ? "title3" : undefined} className="text-h2 font-semibold text-foreground" style={ios ? { fontSize: 20, fontWeight: "600", color: c.label } : undefined}>
        {children}
      </Text>
      {right}
    </View>
  );
}

/** A white SF Symbol on a colored rounded square, as in the iOS Settings list. */
export function IconTile({ icon, color, size = 29 }: { icon: string; color?: ColorValue; size?: number }) {
  const c = useColors();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.24, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: color ?? c.tint }}>
      <Symbol name={icon} size={Math.round(size * 0.6)} color={WHITE} />
    </View>
  );
}

/**
 * A row in a settings-style list: label, optional note, and something on the right (a chevron by default when it
 * opens something). `value` is grey text before the chevron; `icon` (SF Symbol) draws a colored tile on the left on
 * iOS (`iconColor`, the tint by default). iOS rows sit on secondarySystemGroupedBackground with an inset hairline
 * under them (`separator={false}` on the last row of a group).
 */
export function ListRow({
  label,
  note,
  onPress,
  right,
  danger,
  icon,
  iconColor,
  value,
  separator = true,
}: {
  label: string;
  note?: string | null;
  onPress?: () => void;
  right?: ReactNode;
  danger?: boolean;
  icon?: string;
  iconColor?: ColorValue;
  value?: string | null;
  separator?: boolean;
}) {
  const c = useColors();
  const m = useM3();
  if (ios) {
    return (
      <Pressable
        accessibilityRole={onPress ? "button" : undefined}
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 14, backgroundColor: pressed ? c.systemFill : c.secondarySystemGroupedBackground })}
      >
        {icon && <IconTile icon={icon} color={iconColor} />}
        <View style={{ flex: 1, paddingVertical: 11 }}>
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: danger ? c.systemRed : c.label }}>
            {label}
          </Text>
          {note && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, marginTop: 2 }}>
              {note}
            </Text>
          )}
        </View>
        {value != null && value !== "" && (
          <Text numberOfLines={1} dynamicTypeRamp="body" style={{ fontSize: 17, color: c.secondaryLabel, maxWidth: "50%" }}>
            {value}
          </Text>
        )}
        {right ?? (onPress ? <Symbol name="chevron.right" size={14} weight="semibold" color={c.tertiaryLabel} /> : null)}
        {separator && <View style={{ position: "absolute", right: 0, bottom: 0, left: icon ? 57 : 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
      </Pressable>
    );
  }
  if (m) {
    // Material 3 list item: 56dp (72dp with supporting text), a 24dp leading icon, Body Large headline, ripple; no
    // disclosure chevrons on Android.
    return (
      <Pressable
        accessibilityRole={onPress ? "button" : undefined}
        disabled={!onPress}
        onPress={onPress}
        android_ripple={onPress ? { color: layer(m.onSurface) } : undefined}
        style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 16, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: separator ? 1 : 0, borderBottomColor: m.outlineVariant }}
      >
        {icon && <Symbol name={icon} size={24} color={danger ? m.error : ((iconColor as string | undefined) ?? m.onSurfaceVariant)} />}
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 16, lineHeight: 24, color: danger ? m.error : m.onSurface }}>{label}</Text>
          {note && <Text style={{ fontSize: 14, lineHeight: 20, color: m.onSurfaceVariant }}>{note}</Text>}
        </View>
        {value != null && value !== "" && (
          <Text numberOfLines={1} style={{ maxWidth: "50%", fontSize: 14, color: m.onSurfaceVariant }}>
            {value}
          </Text>
        )}
        {right}
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole={onPress ? "button" : undefined} disabled={!onPress} onPress={onPress} className={`min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-muted ${separator ? "border-b border-border" : ""}`}>
      {icon && <Symbol name={icon} size={20} color={iconColor ?? c.secondaryLabel} />}
      <View className="flex-1">
        <Text className={`text-body ${danger ? "text-destructive" : "text-foreground"}`}>{label}</Text>
        {note && <Text className="text-meta text-muted-foreground">{note}</Text>}
      </View>
      {value != null && value !== "" && <Text className="text-body text-muted-foreground">{value}</Text>}
      {right ?? (onPress ? <Symbol name="chevron.right" size={16} color={c.secondaryLabel} /> : null)}
    </Pressable>
  );
}

/** 取消 on the left of a sheet's bar (发帖, 新建活动). Unsaved writing is asked about by the screen (useConfirmDiscard). */
export function HeaderCancel() {
  const c = useColors();
  const m = useM3();
  if (m) {
    // Material 3 full-screen dialog: a close icon button leads the top app bar.
    return (
      <Pressable accessibilityRole="button" accessibilityLabel="取消" onPress={() => router.back()} android_ripple={{ color: layer(m.onSurface), borderless: true, radius: 20 }} style={{ width: 48, height: 48, marginLeft: -12, marginRight: 8, alignItems: "center", justifyContent: "center" }}>
        <Symbol name="xmark" size={24} color={m.onSurface} />
      </Pressable>
    );
  }
  return (
    <Pressable accessibilityRole="button" onPress={closeScreen} className="h-9 justify-center px-3">
      <Text className="text-body text-foreground" style={ios ? { fontSize: 17, color: c.tint } : undefined}>
        取消
      </Text>
    </Pressable>
  );
}
