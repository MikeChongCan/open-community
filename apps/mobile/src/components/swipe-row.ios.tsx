import { useCallback, useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View, type ViewProps } from "react-native";
import { Swipeable } from "react-native-gesture-handler";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import type { SwipeAction, SwipeRowAccessibility, SwipeRowProps } from "./swipe-row";

export type { SwipeAction, SwipeRowAccessibility, SwipeRowProps } from "./swipe-row";

const ACTION_WIDTH = 74;
const PRESS_GUARD_MS = 200;
let openRow: Swipeable | null = null;

function RowContent({ children, accessibility, shouldPreventPress, onLayout }: Pick<SwipeRowProps, "children"> & { accessibility: SwipeRowAccessibility; shouldPreventPress: () => boolean; onLayout: ViewProps["onLayout"] }) {
  return (
    <View onLayout={onLayout} accessible={typeof children === "function" ? false : !!accessibility.accessibilityActions?.length} {...(typeof children === "function" ? {} : accessibility)}>
      {typeof children === "function" ? children(accessibility, shouldPreventPress) : children}
    </View>
  );
}

/** Mail-style actions; render children with accessibility props for the existing row pressable. */
export function SwipeRow({ leading = [], trailing = [], children }: SwipeRowProps) {
  const ref = useRef<Swipeable>(null);
  const width = useRef(0);
  const offset = useRef(0);
  const startOffset = useRef(0);
  const swiping = useRef(false);
  const closing = useRef(false);
  const pressGuardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const beginSwipe = () => {
    if (pressGuardTimer.current) clearTimeout(pressGuardTimer.current);
    swiping.current = true;
  };
  const endSwipe = () => {
    if (pressGuardTimer.current) clearTimeout(pressGuardTimer.current);
    // RN may dispatch a Pressable/Link press after the native pan has ended.
    pressGuardTimer.current = setTimeout(() => { swiping.current = false; }, PRESS_GUARD_MS);
  };
  const shouldPreventPress = () => {
    if (swiping.current) return true;
    if (offset.current !== 0 || closing.current) {
      ref.current?.close();
      return true;
    }
    return false;
  };
  const actions = [...leading, ...trailing];
  const run = useCallback((action: SwipeAction, fullSwipe = false) => {
    ref.current?.close();
    if (fullSwipe) haptics.light();
    else haptics.selection();
    action.onPress();
  }, []);
  const claimRow = () => {
    if (openRow && openRow !== ref.current) openRow.close();
    openRow = ref.current;
  };
  useEffect(() => {
    const row = ref.current;
    return () => {
      if (pressGuardTimer.current) clearTimeout(pressGuardTimer.current);
      if (openRow === row) openRow = null;
    };
  }, []);
  useEffect(() => {
    if ((!leading.length && offset.current > 0) || (!trailing.length && offset.current < 0)) ref.current?.close();
  }, [leading.length, trailing.length]);
  const accessibility: SwipeRowAccessibility = {
    accessibilityActions: actions.map((action, index) => ({ name: `swipe-${index}`, label: action.label })),
    onAccessibilityAction: ({ nativeEvent }) => {
      const action = actions.find((_, index) => nativeEvent.actionName === `swipe-${index}`);
      if (action) run(action);
    },
  };
  const renderActions = (items: readonly SwipeAction[]) => (
    <View style={{ flexDirection: "row" }}>
      {items.map((action, index) => (
        <Pressable
          key={`${action.label}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={() => run(action)}
          style={({ pressed }) => [styles.action, { backgroundColor: action.color, opacity: pressed ? 0.7 : 1 }]}
        >
          <Symbol name={action.icon} size={24} color="#FFFFFF" />
          <Text style={styles.label}>{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <Swipeable
      ref={ref}
      activeOffsetX={[-10, 10]}
      failOffsetY={[-10, 10]}
      cancelsTouchesInView
      friction={1}
      overshootLeft={leading.length > 0}
      overshootRight={false}
      overshootFriction={1}
      leftThreshold={ACTION_WIDTH / 2}
      rightThreshold={ACTION_WIDTH / 2}
      enableTrackpadTwoFingerGesture
      containerStyle={{ backgroundColor: leading[0]?.color ?? trailing[0]?.color }}
      // Keep zero-width panels measured when actions disappear after a mutation.
      // The pan stays enabled in both directions, including sides with no actions.
      renderLeftActions={() => renderActions(leading)}
      renderRightActions={() => renderActions(trailing)}
      onActivated={() => { beginSwipe(); startOffset.current = offset.current; claimRow(); }}
      onEnded={({ nativeEvent }) => {
        endSwipe();
        const distance = nativeEvent.translationX;
        if (leading[0] && width.current > 0 && typeof distance === "number" && startOffset.current + distance > Math.max(ACTION_WIDTH * 2, width.current * 0.6)) {
          run(leading[0], true);
        }
      }}
      onCancelled={endSwipe}
      onFailed={() => { if (swiping.current) endSwipe(); }}
      onSwipeableWillOpen={(direction) => {
        closing.current = false;
        claimRow();
        offset.current = direction === "left" ? leading.length * ACTION_WIDTH : -trailing.length * ACTION_WIDTH;
      }}
      onSwipeableWillClose={() => {
        if (offset.current !== 0) {
          closing.current = true;
          beginSwipe();
          endSwipe();
        }
        offset.current = 0;
      }}
      onSwipeableClose={() => {
        closing.current = false;
        if (openRow === ref.current && offset.current === 0) openRow = null;
      }}
    >
      <RowContent accessibility={accessibility} shouldPreventPress={shouldPreventPress} onLayout={({ nativeEvent }) => { width.current = nativeEvent.layout.width; }}>
        {children}
      </RowContent>
    </Swipeable>
  );
}

const styles = StyleSheet.create({
  action: { width: ACTION_WIDTH, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { color: "#FFFFFF", fontSize: 13, fontWeight: "600" },
});
