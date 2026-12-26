import { Host } from "@expo/ui/swift-ui";
import type { ComponentProps } from "react";

/**
 * A SwiftUI host laid out inside React Native content (a list row, a header, a bar). Yoga places it, so it must not
 * inset its content for the safe area too: under the navigation bar the hosting controller would push the content out
 * of its frame and over the next row. iOS only.
 */
export function InlineHost(props: Omit<ComponentProps<typeof Host>, "ignoreSafeArea">) {
  return <Host ignoreSafeArea="all" {...props} />;
}
