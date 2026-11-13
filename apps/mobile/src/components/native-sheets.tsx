import type { ReactNode } from "react";

type Action = { label: string; onPress: () => void; danger?: boolean };

/** iOS only (SwiftUI, native-sheets.ios.tsx); elsewhere the React Native sheets in ui.tsx are used. */
export const NativeActionSheet: null | ((props: { open: boolean; title?: string; actions: Action[]; onClose: () => void }) => ReactNode) = null;
export const NativeFormSheet: null | ((props: { open: boolean; onClose: () => void; children: ReactNode }) => ReactNode) = null;
