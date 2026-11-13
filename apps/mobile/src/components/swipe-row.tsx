import type { ReactNode } from "react";
import type { ColorValue, ViewProps } from "react-native";

export type SwipeAction = { label: string; icon: string; color: ColorValue; onPress: () => void; destructive?: boolean };
export type SwipeRowAccessibility = Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">;
export type SwipeRowProps = {
  leading?: readonly SwipeAction[];
  trailing?: readonly SwipeAction[];
  children: ReactNode | ((accessibility: SwipeRowAccessibility, shouldPreventPress?: () => boolean) => ReactNode);
};

/** Swipe actions are iOS-only; other platforms keep the original row. */
export function SwipeRow({ children }: SwipeRowProps) {
  return typeof children === "function" ? children({}) : children;
}
