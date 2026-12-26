import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, Image, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HeaderAvatarButton, HeaderCircleButton, Pill } from "@/components/community-hub";
import { NAME_ROW, useNameRowHidden } from "@/components/hub";
import { useCanPost } from "@/components/posting-hooks";
import { Symbol } from "@/components/symbol";
import { fileSource, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { eventSpaces } from "@/lib/posting";
import { PRESSED_OPACITY, RADIUS, RIPPLE } from "@/lib/style";
import { useM3 } from "@/lib/theme";

const android = process.env.EXPO_OS === "android";

/** Whether the person may create an event anywhere. */
export function useCanCreateEvent() {
  const me = useQuery(orpc.me.get.queryOptions());
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  return eventSpaces(spaces.data?.spaces, me.data).length > 0;
}

/**
 * The page's "+" (iOS and web): New event on Events, New post elsewhere, only when there is somewhere to put it.
 * Android uses a floating button on the page instead.
 */
function PrimaryButton({ page }: { page: string }) {
  const { t } = useLingui();
  const canPost = useCanPost();
  const canCreateEvent = useCanCreateEvent();
  if (android) return null;
  const events = page === "events";
  if (events ? !canCreateEvent : !canPost) return null;
  return <HeaderCircleButton prominent icon="plus" iconSize={19} weight="semibold" label={events ? t`New event` : t`New post`} onPress={() => router.push(events ? "/events/new" : "/compose")} />;
}

/** A bar of a fixed height, as the system's own: its title grows with the text size only as far as the row holds. */
const BAR_TEXT_SCALE = 1.35;

/**
 * The one header of the Home hub, drawn once above its six pages: a name row (logo, community, "+", your face) that
 * leaves as a page scrolls down, and the pills that stay. A tap on the selected pill scrolls its page to the top.
 */
export function HubHeader({ state, emitter, navigateToTab }: BottomTabBarProps) {
  const { t } = useLingui();
  const c = useColors();
  const m = useM3();
  const insets = useSafeAreaInsets();
  const about = useQuery(orpc.community.about.queryOptions());
  const name = about.data?.name ?? "";
  const logoUrl = about.data?.logoUrl;
  const page = state.routes[state.index]!.name;
  const hidden = useNameRowHidden(page);
  const [height] = useState(() => new Animated.Value(hidden ? 0 : NAME_ROW));
  useEffect(() => {
    Animated.timing(height, { toValue: hidden ? 0 : NAME_ROW, duration: 180, useNativeDriver: false }).start();
  }, [height, hidden]);

  const labels: Record<string, string> = { index: t`Feed`, spaces: t`Spaces`, courses: t`Courses`, events: t`Events`, members: t`Members`, leaderboard: t`Leaderboard` };

  const scrollRef = useRef<ScrollViewInstance>(null);
  const viewportWidth = useRef(0);
  const pillBoxes = useRef<Partial<Record<string, { x: number; width: number }>>>({});
  const showPill = useCallback((id: string) => {
    const box = pillBoxes.current[id];
    const viewport = viewportWidth.current;
    if (!box || !viewport) return;
    const right = box.x + box.width + 16;
    if (right > viewport) scrollRef.current?.scrollTo({ x: right - viewport, animated: false });
    else if (box.x < 20) scrollRef.current?.scrollTo({ x: 0, animated: false });
  }, []);
  useEffect(() => showPill(page), [page, showPill]);

  const surface = m ? m.surface : c.systemBackground;
  const ink = m ? m.onSurface : c.label;
  return (
    // Once the name row has left, a hairline says the page scrolls under the pills and is not cut off.
    <View style={{ backgroundColor: surface, paddingTop: insets.top, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: hidden ? c.separator : "transparent" }}>
      <Animated.View style={{ height, overflow: "hidden" }} accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}>
        <View style={{ height: NAME_ROW, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: android ? 16 : 20, paddingRight: android ? 12 : 20 }}>
          <Pressable android_ripple={RIPPLE} hitSlop={2}
            accessibilityRole="button"
            accessibilityLabel={name ? t`${name}, switch community` : t`Switch community`}
            onPress={() => {
              haptics.selection();
              router.push("/communities");
            }}
            style={({ pressed }) => ({ flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, opacity: pressed ? PRESSED_OPACITY : 1 })}
          >
            <View style={{ width: 32, height: 32, borderRadius: RADIUS.control, borderCurve: "continuous", overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
              {logoUrl ? (
                <Image source={fileSource(logoUrl)} style={{ width: 32, height: 32 }} resizeMode="cover" />
              ) : (
                <Text allowFontScaling={false} style={{ fontSize: 15, fontWeight: "700", color: c.onPrimary }}>
                  {(name || "C").slice(0, 1)}
                </Text>
              )}
            </View>
            <Text accessibilityRole="header" numberOfLines={1} maxFontSizeMultiplier={BAR_TEXT_SCALE} style={{ flexShrink: 1, fontSize: android ? 22 : 20, lineHeight: android ? 28 : 25, fontWeight: android ? "400" : "700", color: ink }}>
              {name}
            </Text>
            <Symbol name="chevron.down" size={12} weight="semibold" color={c.secondaryLabel} />
          </Pressable>
          <PrimaryButton page={page} />
          <HeaderAvatarButton />
        </View>
      </Animated.View>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        onLayout={(e) => {
          viewportWidth.current = e.nativeEvent.layout.width;
          showPill(page);
        }}
        contentContainerStyle={{ paddingHorizontal: android ? 16 : 20, gap: 8, alignItems: "center" }}
        style={{ flexGrow: 0 }}
      >
        {state.routes.map((route, index) => (
          <View
            key={route.key}
            onLayout={(e) => {
              pillBoxes.current[route.name] = { x: e.nativeEvent.layout.x, width: e.nativeEvent.layout.width };
              if (route.name === page) showPill(page);
            }}
          >
            <Pill
              label={labels[route.name] ?? route.name}
              selected={index === state.index}
              onPress={() => {
                // The page's scroll view listens for this and returns to the top when it is already in front.
                const event = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (index !== state.index && !event.defaultPrevented) navigateToTab(route.key);
              }}
            />
          </View>
        ))}
      </ScrollView>
    </View>
  );
}
