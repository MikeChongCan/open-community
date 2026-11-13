import { Alert, Platform } from "react-native";

/**
 * Ask before something that cannot be taken back (delete, block). React Native Web has no Alert with buttons, so the
 * browser's own confirm dialog asks there.
 */
export function confirmAction(title: string, message: string | undefined, confirmLabel: string, onConfirm: () => void, cancelLabel = "取消", destructive = true) {
  if (Platform.OS === "web") {
    if (globalThis.confirm?.(message ? `${title}\n${message}` : title)) onConfirm();
    return;
  }
  Alert.alert(title, message, [
    { text: cancelLabel, style: "cancel" },
    { text: confirmLabel, style: destructive ? "destructive" : "default", onPress: onConfirm },
  ]);
}

/** A short notice (saved, copied, failed). */
export function notice(message: string) {
  if (Platform.OS === "web") globalThis.alert?.(message);
  else Alert.alert(message);
}
