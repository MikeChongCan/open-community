import { useRef, useState } from "react";
import { Animated, View } from "react-native";
import { GestureDetector, usePanGesture, usePinchGesture, useSimultaneousGestures } from "react-native-gesture-handler";
import { Image } from "expo-image";
import { fileSource } from "@/lib/api";
import type { Picture } from "@/lib/files";
import { bounded, fitted, pinched, type Zoom } from "@/lib/zoom";

/** How much larger than the page a zoomed picture is decoded. */
const DETAIL = 2;

/** One picture of the full-screen viewer: fitted, pinch to 4x, drag while zoomed (Android's scroll view has no zoom). */
export function PicturePage({ picture, width, height, label, onZoom }: { picture: Picture; width: number; height: number; label: string; onZoom: (zoomed: boolean) => void }) {
  const [values] = useState(() => ({ scale: new Animated.Value(1), x: new Animated.Value(0), y: new Animated.Value(0) }));
  const now = useRef<Zoom>({ scale: 1, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const page = { width, height };
  const size = fitted(page, ratio);
  const detail = zoomed ? DETAIL : 1;

  const place = (zoom: Zoom) => {
    now.current = zoom;
    values.scale.setValue(zoom.scale);
    values.x.setValue(zoom.x);
    values.y.setValue(zoom.y);
    const next = zoom.scale > 1.01;
    if (next !== zoomed) {
      setZoomed(next);
      onZoom(next);
    }
  };

  const pinch = usePinchGesture({
    runOnJS: true,
    onUpdate: (e) => place(pinched(now.current, e.scaleChange, { x: e.focalX, y: e.focalY }, page, size)),
  });
  const pan = usePanGesture({
    runOnJS: true,
    enabled: zoomed,
    onUpdate: (e) => place(bounded({ scale: now.current.scale, x: now.current.x + e.changeX, y: now.current.y + e.changeY }, page, size)),
  });
  const gesture = useSimultaneousGestures(pinch, pan);

  return (
    <GestureDetector gesture={gesture}>
      <View style={{ width, height, overflow: "hidden" }} collapsable={false}>
        <Animated.View style={{ width, height, transform: [{ translateX: values.x }, { translateY: values.y }, { scale: values.scale }] }}>
          {/* expo-image decodes to the view's size, within Android's bitmap limit: once zoomed the view is laid out larger
              and scaled back, so text in a screenshot becomes readable. Never turn that downscaling off (large photos crash). */}
          <Image
            accessible
            accessibilityLabel={label}
            source={fileSource(picture.src)}
            style={{ position: "absolute", width: width * detail, height: height * detail, left: (width * (1 - detail)) / 2, top: (height * (1 - detail)) / 2, transform: [{ scale: 1 / detail }] }}
            contentFit="contain"
            onLoad={(e) => setRatio(e.source.width / e.source.height)}
          />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}
