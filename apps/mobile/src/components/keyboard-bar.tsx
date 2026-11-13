import { useEffect, useState, type ReactNode, type Ref } from "react";
import { ActivityIndicator, Keyboard, LayoutAnimation, Pressable, StyleSheet, TextInput, useWindowDimensions, View, type KeyboardEvent, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Symbol } from "@/components/symbol";
import { useKeyboardShown } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";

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
export function KeyboardBar({ children, onHeight, separator = true }: { children: ReactNode; onHeight?: (height: number) => void; separator?: boolean }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardInset();
  return (
    <View
      onLayout={(e) => onHeight?.(e.nativeEvent.layout.height)}
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: keyboard,
        paddingTop: 8,
        paddingBottom: keyboard > 0 ? 8 : Math.max(insets.bottom, 8),
        paddingHorizontal: 12,
        backgroundColor: c.systemBackground,
        borderTopWidth: separator ? StyleSheet.hairlineWidth : 0,
        borderTopColor: c.separator,
      }}
    >
      {children}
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
        paddingBottom: keyboard ? 8 : Math.max(insets.bottom, 8),
        paddingHorizontal: 12,
        backgroundColor: c.systemBackground,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: c.separator,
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
  inputRef?: Ref<TextInput>;
  /** Extra TextInput props (the @mention cursor tracking). */
  inputProps?: Pick<TextInputProps, "selection" | "onSelectionChange">;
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
 * The iMessage-style input bar (comments, chat, 问知了, the welcome introduction): a capsule multiline field with the
 * round arrow.up send button inside it, optional rows above and below, an optional button before the capsule.
 */
export function InputBar({ value, onChangeText, onSend, canSend, sending, placeholder, accessibilityLabel, inputRef, inputProps, above, below, leading, mode = "inline", onHeight }: InputBarProps) {
  const c = useColors();
  const content = (
    <View style={{ gap: 6 }}>
      {above}
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
        {leading}
        <View
          style={{
            flex: 1,
            minHeight: 36,
            flexDirection: "row",
            alignItems: "flex-end",
            paddingLeft: 14,
            paddingRight: 3,
            borderRadius: 18,
            borderCurve: "continuous",
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: c.separator,
            backgroundColor: c.secondarySystemBackground,
          }}
        >
          <TextInput
            ref={inputRef}
            accessibilityLabel={accessibilityLabel ?? placeholder}
            multiline
            placeholder={placeholder}
            placeholderTextColor={c.placeholderText}
            value={value}
            onChangeText={onChangeText}
            {...inputProps}
            style={{ flex: 1, maxHeight: 120, paddingTop: 8, paddingBottom: 8, fontSize: 17, lineHeight: 21, color: c.label }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送"
            accessibilityState={{ disabled: !canSend, busy: !!sending }}
            disabled={!canSend}
            onPress={onSend}
            hitSlop={6}
            style={styles.send}
          >
            {({ pressed }) => (
              <View style={{ opacity: pressed ? 0.6 : 1 }}>
                {sending ? <ActivityIndicator size="small" /> : <Symbol name="arrow.up.circle.fill" size={30} color={canSend ? c.tint : c.tertiaryLabel} />}
              </View>
            )}
          </Pressable>
        </View>
      </View>
      {below}
    </View>
  );
  return mode === "pinned" ? <KeyboardBar onHeight={onHeight}>{content}</KeyboardBar> : <InlineBar>{content}</InlineBar>;
}

const styles = StyleSheet.create({
  send: { width: 30, height: 30, marginBottom: 3, marginLeft: 4, alignItems: "center", justifyContent: "center" },
});
