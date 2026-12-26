import type { ReactNode } from "react";

/**
 * What the sheet route (app/sheet.tsx) draws. A FormSheet with text fields puts its content here and opens the
 * route, so on iOS the form sits in a native screens sheet: there a tap on Save with the keyboard up is one tap
 * (in a Modal or a SwiftUI sheet the first tap only ends editing).
 */
export type PortalSheet = {
  owner: object;
  title: string;
  description?: string;
  submit: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean };
  onClose: () => void;
  children: ReactNode;
};

let current: PortalSheet | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const sheetPortal = {
  get: () => current,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  set(sheet: PortalSheet) {
    current = sheet;
    emit();
  },
  /** Empties the portal and returns what it held; null when it was already closed. */
  take() {
    const sheet = current;
    current = null;
    if (sheet) emit();
    return sheet;
  },
};
