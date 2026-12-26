import { dialogs } from "./dialogs";
import { t } from "@lingui/core/macro";

/** Ask before something that cannot be taken back (delete, block): a Material 3 dialog (components/dialog-host). */
export function confirmAction(title: string, message: string | undefined, confirmLabel: string, onConfirm: () => void, cancelLabel = t`Cancel`, destructive = true) {
  dialogs.show({ title, message, confirm: confirmLabel, cancel: cancelLabel, destructive, onConfirm });
}

export type Choice = { label: string; onPress?: () => void; destructive?: boolean; cancel?: boolean };

/** A question with more than one way out: the first choice confirms, a destructive one and the cancel sit beside it. */
export function chooseAction(title: string, message: string | undefined, choices: Choice[]) {
  const [first, ...rest] = choices.filter((c) => !c.cancel);
  const cancel = choices.find((c) => c.cancel);
  dialogs.show({ title, message, confirm: first!.label, onConfirm: first!.onPress, neutral: rest[0] && { label: rest[0].label, destructive: rest[0].destructive, onPress: rest[0].onPress }, cancel: cancel?.label });
}

/** A short notice (saved, copied, failed). */
export function notice(message: string) {
  dialogs.show({ title: message, confirm: t`OK` });
}
