import { Host } from "@expo/ui";
import { Column, ListItem, ModalBottomSheet, RNHostView, Text, type ModalBottomSheetRef } from "@expo/ui/jetpack-compose";
import { clickable, fillMaxWidth, padding } from "@expo/ui/jetpack-compose/modifiers";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";

type Action = { label: string; onPress: () => void; danger?: boolean };

/** Runs an action once the sheet has animated away, so a dialog or another sheet can present after it. */
const afterDismiss = (fn: () => void) => setTimeout(fn, 300);

/**
 * A Material 3 modal bottom sheet (Jetpack Compose): drag handle, scrim, swipe down or back to close. It is mounted
 * while open; when `open` turns false it animates down before it goes.
 */
function Sheet({ open, onClose, sheet, children }: { open: boolean; onClose: () => void; sheet: React.RefObject<ModalBottomSheetRef | null>; children: ReactNode }) {
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open) return;
    if (sheet.current) void sheet.current.hide().finally(() => setMounted(false));
    else setMounted(false);
  }, [open, sheet]);
  if (!mounted) return null;
  return (
    <Host matchContents seedColor={seed} colorScheme={scheme} style={{ position: "absolute" }}>
      <ModalBottomSheet ref={sheet} onDismissRequest={onClose} skipPartiallyExpanded containerColor={m.surfaceContainerLow}>
        {children}
      </ModalBottomSheet>
    </Host>
  );
}

/** The actions as one-line list items in a bottom sheet (Android has no action sheet; back or a swipe cancels). */
export function NativeActionSheet({ open, title, actions, onClose }: { open: boolean; title?: string; actions: Action[]; onClose: () => void }) {
  const m = useM3()!;
  const sheet = useRef<ModalBottomSheetRef>(null);
  const pick = (a: Action) => {
    haptics.light();
    onClose();
    afterDismiss(a.onPress);
  };
  return (
    <Sheet open={open} onClose={onClose} sheet={sheet}>
      <Column modifiers={[fillMaxWidth(), padding(0, 0, 0, 24)]}>
        {title ? (
          <Text color={m.onSurfaceVariant} style={{ typography: "titleSmall" }} modifiers={[padding(24, 4, 24, 12)]}>
            {title}
          </Text>
        ) : null}
        {actions.map((a) => (
          <ListItem key={a.label} colors={{ containerColor: m.surfaceContainerLow }} modifiers={[fillMaxWidth(), clickable(() => pick(a))]}>
            <ListItem.HeadlineContent>
              <Text color={a.danger ? m.error : m.onSurface} style={{ typography: "bodyLarge" }} modifiers={[padding(8, 0, 8, 0)]}>
                {a.label}
              </Text>
            </ListItem.HeadlineContent>
          </ListItem>
        ))}
      </Column>
    </Sheet>
  );
}

/** A bottom sheet sized to its React Native content (no text fields: those use the full-screen form). */
export function NativeFormSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const sheet = useRef<ModalBottomSheetRef>(null);
  return (
    <Sheet open={open} onClose={onClose} sheet={sheet}>
      <RNHostView matchContents={{ vertical: true }}>
        <View>{children}</View>
      </RNHostView>
    </Sheet>
  );
}
