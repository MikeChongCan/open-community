import { useRoute, useScrollToTop } from "expo-router";
import { useRef, useSyncExternalStore } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { createHubStore } from "@/lib/hub";

/** The height of the hub's name row: logo, community name, "+" and your face. */
export const NAME_ROW = process.env.EXPO_OS === "android" ? 64 : 52;

export const hubStore = createHubStore(NAME_ROW);

export const useNameRowHidden = (page: string) => useSyncExternalStore(hubStore.subscribe, () => hubStore.hidden(page), () => false);

/**
 * For a hub page's scroll view or list: the header follows its scrolling, and a tap on the selected pill scrolls it to
 * the top. Each page stays mounted, so it keeps its own place.
 */
export function useHubScroll<T = any>() {
  const page = useRoute().name;
  const ref = useRef<T>(null);
  useScrollToTop(ref as any);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    hubStore.report(page, { y: contentOffset.y, contentHeight: contentSize.height, viewportHeight: layoutMeasurement.height });
  };
  return { ref, scroll: { onScroll, scrollEventThrottle: 32 } };
}
