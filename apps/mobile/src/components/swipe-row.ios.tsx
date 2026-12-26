import { useEffect, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, View, type ViewProps } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { Symbol } from "@/components/symbol";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY } from "@/lib/style";
import type { SwipeAction, SwipeRowAccessibility, SwipeRowProps } from "./swipe-row";

export type { SwipeAction, SwipeRowAccessibility, SwipeRowProps } from "./swipe-row";

const ACTION_WIDTH = 74;
const PRESS_GUARD_MS = 200;
// How far release velocity carries the row when deciding where it settles.
const DRAG_TOSS = 0.05;
let openRow: SwipeController | null = null;

/** One row's swipe state, kept outside React state: the pan gesture drives it from native callbacks. */
class SwipeController {
  readonly translateX = new Animated.Value(0);
  private width = 0;
  /** Resting position: 0 closed, > 0 leading actions open, < 0 trailing actions open. */
  offset = 0;
  private startOffset = 0;
  private swiping = false;
  private closing = false;
  private pressGuardTimer: ReturnType<typeof setTimeout> | null = null;

  private beginSwipe() {
    if (this.pressGuardTimer) clearTimeout(this.pressGuardTimer);
    this.swiping = true;
  }

  endSwipe() {
    if (this.pressGuardTimer) clearTimeout(this.pressGuardTimer);
    // RN may dispatch a Pressable/Link press after the native pan has ended.
    this.pressGuardTimer = setTimeout(() => { this.swiping = false; }, PRESS_GUARD_MS);
  }

  private claim() {
    if (openRow && openRow !== this) openRow.close();
    openRow = this;
  }

  activate() {
    this.beginSwipe();
    this.translateX.stopAnimation();
    this.startOffset = this.offset;
    this.claim();
  }

  /** Follows the finger; the leading side may overshoot (a full swipe runs its first action), the trailing side stops at its actions. */
  drag(translationX: number, leadingWidth: number, trailingWidth: number) {
    const x = this.startOffset + translationX;
    this.translateX.setValue(Math.min(Math.max(x, -trailingWidth), leadingWidth > 0 ? Number.MAX_SAFE_INTEGER : 0));
  }

  setWidth(width: number) {
    this.width = width;
  }

  /** Settles the released row open or closed, or returns "full" when the release should run the first leading action. */
  release(translationX: number, velocityX: number, canceled: boolean, leadingWidth: number, trailingWidth: number, fullSwipeAllowed: boolean) {
    this.endSwipe();
    const position = this.startOffset + translationX;
    if (!canceled && fullSwipeAllowed && this.width > 0 && position > Math.max(ACTION_WIDTH * 2, this.width * 0.6)) return "full";
    const projected = canceled ? this.startOffset : position + velocityX * DRAG_TOSS;
    const threshold = ACTION_WIDTH / 2;
    if (leadingWidth > 0 && projected > (this.startOffset > 0 ? leadingWidth - threshold : threshold)) this.settle(leadingWidth);
    else if (trailingWidth > 0 && projected < (this.startOffset < 0 ? threshold - trailingWidth : -threshold)) this.settle(-trailingWidth);
    else this.settle(0);
    return "settled";
  }

  finalize(canceled: boolean) {
    if (canceled && this.swiping) this.endSwipe();
  }

  private settle(target: number) {
    if (target !== 0) {
      this.closing = false;
      this.claim();
    } else if (this.offset !== 0) {
      this.closing = true;
      this.beginSwipe();
      this.endSwipe();
    }
    this.offset = target;
    Animated.spring(this.translateX, { toValue: target, useNativeDriver: true, overshootClamping: true, speed: 18, bounciness: 0 }).start(() => {
      if (target !== 0 || this.offset !== 0) return;
      this.closing = false;
      if (openRow === this) openRow = null;
    });
  }

  close() {
    this.settle(0);
  }

  /** True when a press on the row should be ignored: mid-swipe, or the tap closes an open row. */
  shouldPreventPress() {
    if (this.swiping) return true;
    if (this.offset !== 0 || this.closing) {
      this.close();
      return true;
    }
    return false;
  }

  dispose() {
    if (this.pressGuardTimer) clearTimeout(this.pressGuardTimer);
    if (openRow === this) openRow = null;
  }
}

function RowContent({ children, accessibility, shouldPreventPress, onLayout }: Pick<SwipeRowProps, "children"> & { accessibility: SwipeRowAccessibility; shouldPreventPress: () => boolean; onLayout: ViewProps["onLayout"] }) {
  return (
    <View onLayout={onLayout} accessible={typeof children === "function" ? false : !!accessibility.accessibilityActions?.length} {...(typeof children === "function" ? {} : accessibility)}>
      {typeof children === "function" ? children(accessibility, shouldPreventPress) : children}
    </View>
  );
}

/** Mail-style actions; render children with accessibility props for the existing row pressable. */
export function SwipeRow({ leading = [], trailing = [], children }: SwipeRowProps) {
  const [row] = useState(() => new SwipeController());
  const leadingWidth = leading.length * ACTION_WIDTH;
  const trailingWidth = trailing.length * ACTION_WIDTH;
  const actions = [...leading, ...trailing];
  const run = (action: SwipeAction, fullSwipe = false) => {
    row.close();
    if (fullSwipe) haptics.light();
    else haptics.selection();
    action.onPress();
  };
  useEffect(() => () => row.dispose(), [row]);
  useEffect(() => {
    if ((!leading.length && row.offset > 0) || (!trailing.length && row.offset < 0)) row.close();
  }, [leading.length, trailing.length, row]);
  const pan = usePanGesture({
    runOnJS: true,
    activeOffsetX: [-10, 10],
    failOffsetY: [-10, 10],
    cancelsTouchesInView: true,
    enableTrackpadTwoFingerGesture: true,
    onActivate: () => row.activate(),
    onUpdate: (e) => row.drag(e.translationX, leadingWidth, trailingWidth),
    onDeactivate: (e) => {
      if (row.release(e.translationX, e.velocityX, e.canceled, leadingWidth, trailingWidth, !!leading[0]) === "full") run(leading[0]!, true);
    },
    onFinalize: (e) => row.finalize(e.canceled),
  });
  const accessibility: SwipeRowAccessibility = {
    accessibilityActions: actions.map((action, index) => ({ name: `swipe-${index}`, label: action.label })),
    onAccessibilityAction: ({ nativeEvent }) => {
      const action = actions.find((_, index) => nativeEvent.actionName === `swipe-${index}`);
      if (action) run(action);
    },
  };
  const renderActions = (items: readonly SwipeAction[], side: "left" | "right") => (
    <View style={[styles.panel, side === "left" ? { left: 0 } : { right: 0 }]}>
      {items.map((action, index) => (
        <Pressable
          key={`${action.label}-${index}`}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={() => run(action)}
          style={({ pressed }) => [styles.action, { backgroundColor: action.color, opacity: pressed ? PRESSED_OPACITY : 1 }]}
        >
          <Symbol name={action.icon} size={24} color="#FFFFFF" />
          <Text style={styles.label}>{action.label}</Text>
        </Pressable>
      ))}
    </View>
  );
  return (
    <View style={[styles.container, { backgroundColor: leading[0]?.color ?? trailing[0]?.color }]}>
      {renderActions(leading, "left")}
      {renderActions(trailing, "right")}
      <GestureDetector gesture={pan}>
        <Animated.View style={{ transform: [{ translateX: row.translateX }] }}>
          <RowContent accessibility={accessibility} shouldPreventPress={() => row.shouldPreventPress()} onLayout={({ nativeEvent }) => row.setWidth(nativeEvent.layout.width)}>
            {children}
          </RowContent>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { overflow: "hidden" },
  panel: { position: "absolute", top: 0, bottom: 0, flexDirection: "row" },
  action: { width: ACTION_WIDTH, alignItems: "center", justifyContent: "center", gap: 4 },
  label: { color: "#FFFFFF", fontSize: 13, fontWeight: "600" },
});
