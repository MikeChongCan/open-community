import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { ComponentProps } from "react";
import { iconColor } from "@/lib/icon-color";
import { communityIcons, materialIcons } from "@/lib/material-icons";
import type { SymbolProps } from "./symbol";

export type { IoniconName, SymbolProps } from "./symbol";

/** `weight` only changes the iOS symbol; Material icons have one weight. */
export function Symbol({ name, size = 20, color }: SymbolProps) {
  const community = communityIcons[name];
  if (community) return <MaterialCommunityIcons name={community} size={size} color={iconColor(color)} accessible={false} />;
  return <MaterialIcons name={materialIcons[name] ?? (name.replace(/\./g, "-") as ComponentProps<typeof MaterialIcons>["name"])} size={size} color={iconColor(color)} accessible={false} />;
}
