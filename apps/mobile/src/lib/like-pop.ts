import { useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing } from "react-native";
import { MOTION } from "@/lib/style";

/**
 * The like icon grows once when the member turns a like on: never on load, never when taking it back, and not at all
 * with Reduce Motion. `pop` goes in the press handler; `style` on an Animated.View around the icon.
 */
export function useLikePop() {
  const [scale] = useState(() => new Animated.Value(1));
  const running = useRef(false);
  const pop = () => {
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (reduce || running.current) return;
      running.current = true;
      const step = (toValue: number) => Animated.timing(scale, { toValue, duration: MOTION.base / 2, easing: Easing.bezier(...MOTION.curve), useNativeDriver: true });
      Animated.sequence([step(1.15), step(1)]).start(() => {
        running.current = false;
      });
    });
  };
  return { pop, style: { transform: [{ scale }] } };
}
