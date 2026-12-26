import { router, type Href } from "expo-router";
import type { ReactNode } from "react";
import { Pressable } from "react-native";
import { pictureHref } from "@/lib/files";
import { RIPPLE } from "@/lib/style";

/** Opens the picture it wraps full screen (a post's cover on its own page; in a feed the card opens the post). */
export function PictureLink({ src, label, children }: { src: string; label: string; children: ReactNode }) {
  return (
    <Pressable android_ripple={RIPPLE} accessibilityRole="imagebutton" accessibilityLabel={label} onPress={() => router.push(pictureHref([{ src, alt: label }], src) as Href)}>
      {children}
    </Pressable>
  );
}
