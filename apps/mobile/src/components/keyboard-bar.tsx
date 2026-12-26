import { useLingui } from "@lingui/react/macro";
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";
import { useEffect, useState, type ReactNode, type Ref } from "react";
import { ActivityIndicator, Keyboard, LayoutAnimation, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View, type KeyboardEvent, type TextInputInstance, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useUniwind } from "uniwind";
import { Symbol } from "@/components/symbol";
import { useKeyboardShown } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { useHostColorScheme } from "@/lib/theme";

const ios = process.env.EXPO_OS === "ios";
const glass = Platform.OS === "ios" && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();
/** How far the keyboard covers the bottom of the window (0 when hidden), animated with the keyboard's own curve. */
export function useKeyboardInset() {
  const { height } = useWindowDimensions();
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const move = (e: KeyboardEvent, next: number) => {
      if (e.duration) LayoutAnimation.configureNext({ duration: e.duration, update: { duration: e.duration, type: LayoutAnimation.Types.keyboard } });
      setInset(next);
    };
    const subs = [
      Keyboard.addListener("keyboardWillChangeFrame", (e) => move(e, Math.max(0, height - e.endCoordinates.screenY))),
      Keyboard.addListener("keyboardWillHide", (e) => move(e, 0)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [height]);
  return inset;
}

/**
 * A bar pinned to the bottom of the screen that rides on top of the keyboard (the iMessage input bar, the composer's
 * attachment bar). Clear of the home indicator when the keyboard is down. `onHeight` reports its height so the
 * screen's scroll view can keep its last rows above it.
 */
export function KeyboardBar({ children, onHeight, separator = true, rides = true }: { children: ReactNode; onHeight?: (height: number) => void; separator?: boolean; rides?: boolean }) {
  const c = useColors();
  const dark = useUniwind().theme === "dark";
  const hostScheme = useHostColorScheme();
  const insets = useSafeAreaInsets();
  const inset = useKeyboardInset();
  // Another field on the screen (a quiz answer) has the keyboard: stay at the bottom, out of its way.
  const keyboard = rides ? inset : 0;
  const materialBg = dark ? "rgba(28, 28, 30, 0.92)" : "rgba(249, 249, 251, 0.94)";
  const materialTint = dark ? "rgba(28, 28, 30, 0.78)" : "rgba(249, 249, 251, 0.82)";
  const barPadding = {
    paddingTop: 8,
    paddingBottom: keyboard > 0 ? 8 : Math.max(insets.bottom, 12),
    paddingHorizontal: 16,
  };
  return (
    <View
      onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: keyboard,
        borderTopWidth: separator ? 0.5 : 0,
        borderTopColor: c.hairline,
        backgroundColor: ios && glass ? "transparent" : ios ? materialBg : c.systemBackground,
      }}
    >
      {ios && glass ? (
        <GlassView glassEffectStyle="regular" colorScheme={hostScheme} tintColor={materialTint} style={barPadding}>
          {children}
        </GlassView>
      ) : (
        <View style={barPadding}>{children}</View>
      )}
    </View>
  );
}

/** The inline bar: the same chrome, laid out last inside a KeyboardAvoidingView (behavior "padding") instead of floating. */
function InlineBar({ children }: { children: ReactNode }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  return (
    <View
      style={{
        paddingTop: 8,
        paddingBottom: keyboard ? 8 : Math.max(insets.bottom, 12),
        paddingHorizontal: 16,
        backgroundColor: c.systemBackground,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: c.hairline,
      }}
    >
      {children}
    </View>
  );
}

export type InputBarProps = {
  value: string;
  onChangeText: (v: string) => void;
  /** Called by the round send arrow; the caller plays the haptic and clears the field. */
  onSend: () => void;
  canSend: boolean;
  /** Shows a spinner in place of the arrow. */
  sending?: boolean;
  placeholder?: string;
  accessibilityLabel?: string;
  inputRef?: Ref<TextInputInstance>;
  /** Extra TextInput props (the @mention cursor tracking). */
  inputProps?: Pick<TextInputProps, "selection" | "onSelectionChange" | "autoFocus" | "onFocus" | "editable">;
  /** Above the field (a reply chip, an error, picked photos). */
  above?: ReactNode;
  /** Under the field (an error, a privacy note). */
  below?: ReactNode;
  /** Left of the capsule (the chat's photo button). */
  leading?: ReactNode;
  /**
   * "pinned" floats over the screen on top of the keyboard (report the height with onHeight so the scroll view can
   * pad); "inline" goes last inside a KeyboardAvoidingView.
   */
  mode?: "pinned" | "inline";
  onHeight?: (height: number) => void;
};

/**
 * The iMessage-style input bar (comments, chat, the assistant, the welcome introduction): a capsule multiline field with the
 * round arrow.up send button inside it, optional rows above and below, an optional button before the capsule. At large
 * text the field takes the whole width and the buttons go under it, so the placeholder is not cut.
 */
export function InputBar({ value, onChangeText, onSend, canSend, sending, placeholder, accessibilityLabel, inputRef, inputProps, above, below, leading, mode = "inline", onHeight }: InputBarProps) {
  const c = useColors();
  const { t } = useLingui();
  const android = process.env.EXPO_OS === "android";
  const target = android ? 48 : 44;
  const [focused, setFocused] = useState(false);
  const stacked = useWindowDimensions().fontScale >= 1.6;
  const field = (
    <View
      style={{
        flex: stacked ? undefined : 1,
        minHeight: target,
        justifyContent: "center",
        paddingHorizontal: 14,
        borderRadius: RADIUS.sheet,
        borderCurve: "continuous",
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: c.hairline,
        backgroundColor: c.surfaceSecondary,
      }}
    >
      <TextInput
        ref={inputRef}
        accessibilityLabel={accessibilityLabel ?? placeholder}
        multiline
        allowFontScaling
        // The bar stays a bar: past twice the size it would fill the screen over what is being answered.
        maxFontSizeMultiplier={2}
        placeholder={placeholder}
        placeholderTextColor={c.secondaryLabel}
        value={value}
        onChangeText={onChangeText}
        {...inputProps}
        onFocus={(e) => {
          setFocused(true);
          inputProps?.onFocus?.(e);
        }}
        onBlur={() => setFocused(false)}
        style={{
          minHeight: target,
          maxHeight: stacked ? 200 : 140,
          paddingTop: android ? 12 : 11,
          paddingBottom: android ? 12 : 11,
          fontSize: ios ? 17 : 16,
          lineHeight: 22,
          color: c.label,
        }}
      />
    </View>
  );
  const send = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t`Send`}
      accessibilityState={{ disabled: !canSend, busy: !!sending }}
      disabled={!canSend}
      onPress={onSend}
      android_ripple={android && canSend ? { color: "#FFFFFF33", borderless: true, radius: 22, foreground: true } : undefined}
      style={({ pressed }) => ({
        width: target,
        height: target,
        alignItems: "center",
        justifyContent: "center",
        opacity: pressed && canSend && ios ? PRESSED_OPACITY : 1,
      })}
    >
      <View
        style={{
          width: ios ? 32 : 34,
          height: ios ? 32 : 34,
          borderRadius: RADIUS.full,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: canSend ? c.tint : ios ? c.tertiarySystemFill : c.composerDisabledBg,
        }}
      >
        {sending ? (
          <ActivityIndicator size="small" color={canSend ? c.onPrimary : c.composerDisabledGlyph} />
        ) : (
          <Symbol name="arrow.up" size={ios ? 16 : 17} weight="semibold" color={canSend ? c.onPrimary : c.composerDisabledGlyph} />
        )}
      </View>
    </Pressable>
  );
  const content = (
    <View style={{ gap: 6 }}>
      {above}
      {stacked ? (
        <>
          {field}
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            <View>{leading}</View>
            {send}
          </View>
        </>
      ) : (
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
          {leading}
          {field}
          {send}
        </View>
      )}
      {below}
    </View>
  );
  return mode === "pinned" ? <KeyboardBar onHeight={onHeight} rides={focused}>{content}</KeyboardBar> : <InlineBar>{content}</InlineBar>;
}
