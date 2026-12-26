import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef, useState } from "react";
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/**
 * A name shown large on the page moves into the navigation bar only once it has scrolled away, so it is never written
 * twice. Put `onTitleLayout` on a direct child of the scroll content and `scroll` on the scroll view.
 */
export function useScrollTitle(title: string) {
  const header = useHeaderHeight();
  // iOS lays the content under the bar and starts the offset that much above zero.
  const inset = process.env.EXPO_OS === "ios" ? header : 0;
  const bottom = useRef(Number.POSITIVE_INFINITY);
  const [past, setPast] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  return {
    title: past ? title : "",
    /** Content is under the bar (Material 3 tints it then). */
    scrolled,
    onTitleLayout: (e: LayoutChangeEvent) => {
      bottom.current = e.nativeEvent.layout.y + e.nativeEvent.layout.height;
    },
    scroll: {
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const y = e.nativeEvent.contentOffset.y + inset;
        setPast(y > bottom.current);
        setScrolled(y > 0);
      },
      scrollEventThrottle: 32,
    },
  };
}

/** Whether a screen's content has scrolled under its bar. Spread `scroll` on the scroll view. */
export function useScrolledUnder() {
  const [scrolled, setScrolled] = useState(false);
  return {
    scrolled,
    scroll: { onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => setScrolled(e.nativeEvent.contentOffset.y > 0), scrollEventThrottle: 32 },
  };
}
