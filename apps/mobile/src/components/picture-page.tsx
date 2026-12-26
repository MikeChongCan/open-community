import { ScrollView } from "react-native";
import { Image } from "@/components/photo";
import { fileSource } from "@/lib/api";
import type { Picture } from "@/lib/files";

/** One picture of the full-screen viewer: fitted, pinch to 4x (the system scroll view's own zoom). */
export function PicturePage({ picture, width, height, label }: { picture: Picture; width: number; height: number; label: string; onZoom: (zoomed: boolean) => void }) {
  return (
    <ScrollView
      style={{ width, height }}
      maximumZoomScale={4}
      minimumZoomScale={1}
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
    >
      <Image accessible accessibilityLabel={label} source={fileSource(picture.src)} style={{ width, height }} resizeMode="contain" />
    </ScrollView>
  );
}
