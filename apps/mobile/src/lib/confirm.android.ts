import { dialogs } from "./dialogs";

/** Ask before something that cannot be taken back (delete, block): a Material 3 dialog (components/dialog-host). */
export function confirmAction(title: string, message: string | undefined, confirmLabel: string, onConfirm: () => void, cancelLabel = "取消", destructive = true) {
  dialogs.show({ title, message, confirm: confirmLabel, cancel: cancelLabel, destructive, onConfirm });
}

/** A short notice (saved, copied, failed). */
export function notice(message: string) {
  dialogs.show({ title: message, confirm: "好" });
}
