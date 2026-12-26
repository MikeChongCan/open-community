import type { ColorValue, OpaqueColorValue } from "react-native";

/** RN 0.88's ColorValue also admits null and numbers; @expo/vector-icons takes a color string or a platform color. */
export function iconColor(color: ColorValue | undefined): string | OpaqueColorValue | undefined {
  return (color ?? undefined) as string | OpaqueColorValue | undefined;
}
