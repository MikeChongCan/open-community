/**
 * The dialog shown by the Android dialog host (components/dialog-host.android.tsx): confirmAction and notice put a
 * request here instead of calling React Native's Alert, whose Android dialog is not Material 3 (an empty message
 * still leaves a blank gap under the title, and the title is not the M3 headline).
 */
export type DialogRequest = {
  title: string;
  message?: string;
  confirm: string;
  cancel?: string;
  destructive?: boolean;
  /** A second action beside the confirm one (delete a draft). */
  neutral?: { label: string; destructive?: boolean; onPress?: () => void };
  onConfirm?: () => void;
};

let current: DialogRequest | null = null;
const listeners = new Set<() => void>();

export const dialogs = {
  get: () => current,
  show(request: DialogRequest) {
    current = request;
    listeners.forEach((l) => l());
  },
  close() {
    current = null;
    listeners.forEach((l) => l());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};
