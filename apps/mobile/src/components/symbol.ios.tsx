import { Image } from "expo-image";
import type { SymbolProps } from "./symbol";

const WEIGHT = { regular: "400", medium: "500", semibold: "600", bold: "700" } as const;

/**
 * An SF Symbol. The color goes through the style's `color` (expo-image's alias for the symbol tint): it is passed to
 * processColor natively, so PlatformColor values (label, tintColor, systemRed...) work; the `tintColor` prop is typed
 * as a string only.
 */
export function Symbol({ name, size = 20, color, weight }: SymbolProps) {
  return (
    <Image
      source={`sf:${name}`}
      contentFit="contain"
      style={{ width: size, height: size, color, fontWeight: weight ? WEIGHT[weight] : undefined }}
      accessible={false}
    />
  );
}
