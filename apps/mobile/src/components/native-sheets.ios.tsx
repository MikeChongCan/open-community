import { Host } from "@expo/ui";
import { BottomSheet, Button, ConfirmationDialog, Group, RNHostView, Text } from "@expo/ui/swift-ui";
import { presentationDragIndicator } from "@expo/ui/swift-ui/modifiers";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useLingui } from "@lingui/react/macro";

type Action = { label: string; onPress: () => void; danger?: boolean };

/** Runs an action once the dialog has gone, so a confirmation or another sheet can present after it. */
const afterDismiss = (fn: () => void) => setTimeout(fn, 350);

/** SwiftUI's confirmation dialog: the iOS action sheet (Cancel is added by the system). */
export function NativeActionSheet({ open, title, actions, onClose }: { open: boolean; title?: string; actions: Action[]; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <Host matchContents style={{ position: "absolute" }}>
      <ConfirmationDialog title={title ?? ""} titleVisibility={title ? "visible" : "hidden"} isPresented={open} onIsPresentedChange={(v) => !v && onClose()}>
        <ConfirmationDialog.Trigger>
          <Text> </Text>
        </ConfirmationDialog.Trigger>
        <ConfirmationDialog.Actions>
          {actions.map((a) => (
            <Button key={a.label} label={a.label} role={a.danger ? "destructive" : "default"} onPress={() => (onClose(), afterDismiss(a.onPress))} />
          ))}
          <Button label={t`Cancel`} role="cancel" onPress={onClose} />
        </ConfirmationDialog.Actions>
      </ConfirmationDialog>
    </Host>
  );
}

/** A SwiftUI sheet sized to its content (drag indicator, swipe down to close) holding React Native content. */
export function NativeFormSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <Host matchContents style={{ position: "absolute" }}>
      <BottomSheet isPresented={open} onIsPresentedChange={(v) => !v && onClose()} fitToContents>
        <Group modifiers={[presentationDragIndicator("visible")]}>
          <RNHostView matchContents={{ vertical: true }}>
            <View>{children}</View>
          </RNHostView>
        </Group>
      </BottomSheet>
    </Host>
  );
}
