import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ActorAvatar } from "@/components/actor";
import { MoreMenu } from "@/components/more-menu";
import { Symbol } from "@/components/symbol";
import { ActionSheet, Chip, type SheetAction } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader, useHeaderButtonSurface, useNavColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { useHostableEvents } from "@/lib/live-hosting";
import { useM3 } from "@/lib/theme";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

/** Minimum touch-target dimension: 44 pt on iOS, 48 dp on Android. */
export const MIN_TARGET = android ? 48 : 44;

export type CommunityDestination = "feed" | "spaces" | "courses" | "events" | "members" | "leaderboard";

/** Full-width 0.5 pt separator inset 20 pt on both sides (#E5E5EA light / #2C2C2E dark). */
export function Hairline({ inset = 20, style }: { inset?: number; style?: ViewStyle }) {
  const c = useColors();
  return <View style={[{ height: 0.5, marginHorizontal: inset, backgroundColor: c.hairline }, style]} />;
}

/**
 * Bottom padding for scroll containers so the last content clears:
 * - iOS floating tab bar: bar height + 16 pt (plus safe area);
 * - Android edge-to-edge: navigationBars inset + 16 dp (plus clearance above the 24 dp nav scrim).
 */
export function useScrollBottomInset(opts: { tabBar?: boolean; fab?: boolean; extra?: number } = {}) {
  const insets = useSafeAreaInsets();
  const { tabBar = false, fab = false, extra = 0 } = opts;
  if (ios) {
    return (tabBar ? Math.max(insets.bottom, 16) + 84 : Math.max(insets.bottom, 16) + 16) + extra;
  }
  if (android) {
    return (tabBar ? 16 : insets.bottom + 24) + (fab ? 72 : 0) + extra;
  }
  return 24 + extra;
}

/**
 * Hub section pill (Feed, Spaces, Courses, Events, Members, Leaderboard): where you are is the brand's tint with
 * accent text (Android: the accent container, which is the same pair), the others are bare. Filter chips stay
 * neutral. 34 pt visible, 44 pt (iOS) / 48 dp (Android) hit, 15 pt, 14 pt horizontal padding.
 */
export function Pill({
  label,
  selected = false,
  onPress,
  disabled = false,
  accessibilityLabel,
}: {
  label: string;
  selected?: boolean;
  onPress: () => void;
  disabled?: boolean;
  accessibilityLabel?: string;
}) {
  const c = useColors();
  const hitV = Math.ceil((MIN_TARGET - (android ? 36 : 34)) / 2);
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      hitSlop={{ top: hitV, bottom: hitV, left: 4, right: 4 }}
      android_ripple={{ color: `${c.label as string}1F`, foreground: true }}
      style={({ pressed }) => ({
        borderRadius: RADIUS.full,
        overflow: "hidden",
        minHeight: MIN_TARGET,
        minWidth: MIN_TARGET,
        justifyContent: "center",
        flexShrink: 0,
        opacity: disabled ? 0.4 : pressed && !android ? PRESSED_OPACITY : 1,
      })}
    >
      <View
        style={{
          minHeight: android ? 36 : 34,
          paddingHorizontal: android ? 16 : 14,
          paddingVertical: 6,
          borderRadius: RADIUS.full,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: selected ? c.hereBg : "transparent",
        }}
      >
        <Text
          numberOfLines={1}
          allowFontScaling
          dynamicTypeRamp={ios ? "subheadline" : undefined}
          style={{
            fontSize: 15,
            lineHeight: 20,
            fontWeight: selected ? "600" : "500",
            color: selected ? c.hereFg : c.secondaryLabel,
          }}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/** Horizontally scrolling chip/pill row with 20 pt (16 dp Android) side insets and 8 pt gap. */
export function PillRow({ children, contentInset }: { children: ReactNode; contentInset?: number }) {
  const inset = contentInset ?? (android ? 16 : 20);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: inset, gap: 8, alignItems: "center" }}
      style={{ flexGrow: 0 }}
    >
      {children}
    </ScrollView>
  );
}

/** Single-row full-capsule sub-filter chips, 16 pt before the list. */
export function FilterPills<T extends string>({
  options,
  value,
  onChange,
  bottomSpacing = 16,
}: {
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (next: T) => void;
  /** Visible spacing between the chip edge and the list below (default 16 pt). */
  bottomSpacing?: number;
}) {
  const invisibleHalf = Math.floor((MIN_TARGET - 32) / 2);
  const padBottom = Math.max(0, bottomSpacing - invisibleHalf);
  return (
    <View style={{ paddingBottom: padBottom }}>
      <PillRow>
        {options.map(([key, text]) => (
          <Chip key={key} label={text} selected={value === key} onPress={() => onChange(key)} />
        ))}
      </PillRow>
    </View>
  );
}

/**
 * Header action button:
 * - iOS/web: 44 pt unified circular button (white + 0.5 pt #D1D1D6 + soft shadow in light; #1C1C1E in dark).
 * - Android: standard 48 dp Material 3 icon button with state-layer ripple (no iOS glass circle).
 */
export function HeaderCircleButton({
  icon,
  label,
  onPress,
  iconSize,
  weight = "semibold",
  disabled = false,
  tintColor,
  prominent = false,
}: {
  icon: string;
  label: string;
  onPress: () => void;
  iconSize?: number;
  weight?: "regular" | "medium" | "semibold" | "bold";
  disabled?: boolean;
  tintColor?: ReturnType<typeof useColors>["tint"];
  /** The screen's one next step: filled in the brand. */
  prominent?: boolean;
}) {
  const c = useColors();
  const surface = useHeaderButtonSurface();
  const m = useM3();

  if (android && m) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => {
          haptics.selection();
          onPress();
        }}
        android_ripple={prominent ? { color: `${m.onPrimary}33`, borderless: true, radius: 20, foreground: true } : { color: `${m.onSurface}1F`, borderless: true, radius: 22 }}
        style={({ pressed }) => ({
          width: 48,
          height: 48,
          alignItems: "center",
          justifyContent: "center",
          opacity: disabled ? 0.4 : 1,
        })}
      >
        {prominent && <View pointerEvents="none" style={{ position: "absolute", width: 40, height: 40, borderRadius: 20, backgroundColor: m.primary }} />}
        <Symbol name={icon} size={iconSize ?? 24} color={prominent ? m.onPrimary : (tintColor ?? m.onSurface)} />
      </Pressable>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      style={({ pressed }) => ({
        width: MIN_TARGET,
        height: MIN_TARGET,
        alignItems: "center",
        justifyContent: "center",
        opacity: disabled ? 0.4 : pressed ? PRESSED_OPACITY : 1,
      })}
    >
      <View
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: prominent ? c.tint : surface.backgroundColor,
          borderWidth: prominent ? 0 : surface.borderWidth,
          borderColor: surface.borderColor,
          boxShadow: surface.boxShadow,
        }}
      >
        <Symbol name={icon} size={iconSize ?? 18} weight={weight} color={prominent ? c.onPrimary : (tintColor ?? surface.glyphColor)} />
      </View>
    </Pressable>
  );
}

/**
 * Back button for Android and web (iOS keeps the system's):
 * - web: 44 pt circle (`chevron.left`).
 * - Android: the Material 3 `arrow_back` icon button, 24 dp in a 48 dp target, no background.
 */
export function HeaderBackButton({ onPress }: { onPress?: () => void }) {
  const { t } = useLingui();
  const m = useM3();
  if (android && m) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Back`}
        onPress={() => {
          haptics.selection();
          (onPress ?? (() => router.back()))();
        }}
        android_ripple={{ color: `${m.onSurface}1F`, borderless: true, radius: 20 }}
        style={{ width: 48, height: 48, marginLeft: -12, alignItems: "center", justifyContent: "center" }}
      >
        <Symbol name="arrow.left" size={24} color={m.onSurface} />
      </Pressable>
    );
  }
  return (
    <HeaderCircleButton
      icon="chevron.left"
      iconSize={18}
      weight="semibold"
      label={t`Back`}
      onPress={onPress ?? (() => router.back())}
    />
  );
}

/** The trailing actions of a pushed screen: plain 48 dp icon buttons side by side on Android, spaced round buttons elsewhere. */
export function AndroidActionPill({ first, second }: { first?: ReactNode; second?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: ios ? 8 : 0, marginRight: android ? -12 : 0 }}>
      {first}
      {second}
    </View>
  );
}

/** Android Material 3 64 dp Top App Bar for pushed screens (Space, Post, Event, Course, Member, Saved). */
function AndroidTopAppBar({
  title,
  centerTitle = false,
  right,
  transparent = false,
  scrolled = false,
}: {
  title: string;
  centerTitle?: boolean;
  right?: ReactNode;
  transparent?: boolean;
  scrolled?: boolean;
}) {
  const m = useM3()!;
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        // Material 3: the bar takes surfaceContainer while content is under it.
        backgroundColor: transparent ? "transparent" : scrolled ? m.surfaceContainer : m.surface,
        paddingTop: insets.top,
      }}
    >
      <View
        style={{
          height: 64,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
        }}
      >
        <View style={{ minWidth: 40, flexDirection: "row", alignItems: "center" }}>
          <HeaderBackButton />
        </View>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            paddingHorizontal: centerTitle ? 8 : 12,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: centerTitle ? "center" : "flex-start",
            gap: 8,
          }}
        >
          {/* Android pushed screens omit the space dot before the title. */}
          {title ? (
            <Text
              accessibilityRole="header"
              numberOfLines={1}
              ellipsizeMode="tail"
              allowFontScaling
              style={{
                flexShrink: 1,
                fontSize: 22,
                lineHeight: 28,
                fontWeight: "400",
                color: m.onSurface,
                textAlign: centerTitle ? "center" : "left",
              }}
            >
              {title}
            </Text>
          ) : null}
        </View>
        <View style={{ minWidth: centerTitle ? 40 : 0, flexDirection: "row", alignItems: "center", justifyContent: "flex-end" }}>
          {right}
        </View>
      </View>
    </View>
  );
}

/**
 * Pushed-screen navigation bar chrome:
 * - iOS: native Stack bar with the system back button, trailing 44 pt circular buttons (`hidesSharedBackground`),
 *   optional inline centred title with an 8 pt space-colour dot (`titleDotColor`), or optional `largeTitle`.
 * - Android: the 64 dp Material 3 small top app bar: title 22/28 regular, plain 48 dp icon buttons.
 */
export function PushedNavHeader({
  title,
  titleDotColor,
  right,
  transparent = false,
  largeTitle = false,
  centerTitle = false,
  scrolled = false,
}: {
  title: string;
  titleDotColor?: string;
  right?: ReactNode;
  transparent?: boolean;
  largeTitle?: boolean;
  centerTitle?: boolean;
  /** Android: content is under the bar. */
  scrolled?: boolean;
}) {
  const groupedHeader = useGroupedHeader();
  const nav = useNavColors();
  if (android) {
    return (
      <Stack.Screen
        options={{
          headerShown: true,
          headerTransparent: transparent,
          header: () => <AndroidTopAppBar title={title} centerTitle={centerTitle} right={right} transparent={transparent} scrolled={scrolled} />,
        }}
      />
    );
  }
  return (
    <>
      <Stack.Screen
        options={{
          ...(transparent ? { headerTransparent: true, headerStyle: { backgroundColor: "transparent" } } : groupedHeader),
          headerShown: true,
          title,
          ...(ios
            ? {
                headerTintColor: nav.label,
                headerTitleStyle: { fontWeight: "600", fontSize: 17, color: nav.label },
                headerLargeTitleStyle: { color: nav.label },
              }
            : {}),
          ...(ios && largeTitle && !titleDotColor ? { headerLargeTitleEnabled: true, headerLargeTitleShadowVisible: false } : {}),
          ...(ios && titleDotColor
            ? {
                headerLargeTitleEnabled: false,
                headerTitle: () => (
                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, maxWidth: 220 }}>
                    <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: titleDotColor, flexShrink: 0 }} />
                    <Text numberOfLines={1} allowFontScaling={false} style={{ fontSize: 17, fontWeight: "600", color: nav.label, flexShrink: 1 }}>
                      {title}
                    </Text>
                  </View>
                ),
              }
            : {}),
          ...(ios ? {} : { headerBackVisible: false, headerLeft: () => <HeaderBackButton />, ...(right ? { headerRight: () => right } : {}) }),
        }}
      />
      {ios && right && (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.View hidesSharedBackground>
            <View style={{ minWidth: 44, height: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}>
              {right}
            </View>
          </Stack.Toolbar.View>
        </Stack.Toolbar>
      )}
    </>
  );
}

/**
 * Your face in a header (44 pt iOS with a ring, 40 dp Android in a 48 dp target). A tap always opens Me; a long press
 * gives Saved and Ask AI (and Go live when you may), which Me also lists. On iOS that is the system's menu, anchored
 * to your face.
 */
export function HeaderAvatarButton() {
  const { t } = useLingui();
  const c = useColors();
  const me = useQuery(orpc.me.get.queryOptions());
  const canGoLive = useHostableEvents().items.length > 0;
  const [open, setOpen] = useState(false);
  const size = android ? 40 : 44;

  const actions: SheetAction[] = [
    { label: t`Saved`, icon: "bookmark", onPress: () => router.push("/saved") },
    { label: t`Ask AI`, icon: "sparkles", onPress: () => router.push("/assistant") },
    { label: t`Go live`, icon: "dot.radiowaves.left.and.right", hidden: !canGoLive, onPress: () => router.push("/events/live") },
  ];
  const openMe = () => {
    haptics.selection();
    router.push("/me");
  };
  const face = (
    <View
      accessibilityElementsHidden
      style={{ width: size, height: size, borderRadius: size / 2, borderWidth: ios ? 0.5 : 0, borderColor: ios ? c.separator : undefined, overflow: "hidden", alignItems: "center", justifyContent: "center" }}
    >
      {me.data ? <ActorAvatar actor={me.data} size={size} /> : <Symbol name="person.crop.circle" size={22} color={c.label} />}
    </View>
  );
  if (ios) return <MoreMenu label={t`Me`} actions={actions} trigger={face} onPrimaryAction={openMe} />;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t`Me`}
        // The same shortcuts for a screen reader, which has no long press to discover.
        accessibilityActions={actions.filter((a) => !a.hidden).map((a) => ({ name: a.label, label: a.label }))}
        onAccessibilityAction={(e) => actions.find((a) => a.label === e.nativeEvent.actionName)?.onPress()}
        onPress={openMe}
        onLongPress={() => {
          haptics.light();
          setOpen(true);
        }}
        android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 22 }}
        style={({ pressed }) => ({ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center", opacity: pressed && !android ? PRESSED_OPACITY : 1 })}
      >
        {face}
      </Pressable>
      <ActionSheet open={open} onClose={() => setOpen(false)} actions={actions} />
    </>
  );
}
