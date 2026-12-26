import { Alert, Platform } from "react-native";
import { t } from "@lingui/core/macro";

/**
 * Ask before something that cannot be taken back (delete, block). React Native Web has no Alert with buttons, so the
 * browser's own confirm dialog asks there.
 */
export function confirmAction(title: string, message: string | undefined, confirmLabel: string, onConfirm: () => void, cancelLabel = t`Cancel`, destructive = true) {
  if (Platform.OS === "web") {
    if (globalThis.confirm?.(message ? `${title}\n${message}` : title)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: cancelLabel, style: "cancel" },
    { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);
}

export type Choice = { label: string; onPress?: () => void; destructive?: boolean; cancel?: boolean };

/** A question with more than one way out. The browser can only ask yes or no: the first choice, or nothing. */
export function chooseAction(title: string, message: string | undefined, choices: Choice[]) {
  if (Platform.OS === "web") {
    if (globalThis.confirm?.(message ? `${title}\n${message}` : title)) choices[0]?.onPress?.();
    return;
  }
  Alert.alert(
    title,
    message,
    choices.map((c) => ({ text: c.label, style: c.cancel ? "cancel" : c.destructive ? "destructive" : "default", onPress: c.onPress })),
  );
}

/** A short notice (saved, copied, failed). */
export function notice(message: string) {
  if (Platform.OS === "web") globalThis.alert?.(message);
  else Alert.alert(message);
}
