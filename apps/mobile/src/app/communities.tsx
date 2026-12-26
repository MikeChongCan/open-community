import { select } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { avatarFill, avatarInitials } from "@terminus/client";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Hairline, MIN_TARGET } from "@/components/community-hub";
import { Symbol } from "@/components/symbol";
import { ErrorState, SkeletonRows } from "@/components/ui";
import { fileSource, orpc } from "@/lib/api";
import { closeScreen } from "@/lib/close-screen";
import { useColors } from "@/lib/colors";
import { useJoinCommunity, useSwitchCommunity } from "@/lib/communities";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";
const LOGO = ios ? 44 : 40;

/**
 * Community switcher sheet:
 * - iOS: the system sheet's own material and corners,
 *   sized to its content (`fitToContents`, set on the route), no hairline divider, no visible ✕ (grabber + swipe +
 *   VoiceOver `accessibilityViewIsModal` / `onAccessibilityEscape` / Close action), 64 pt rows with 44 pt icon, name,
 *   the viewer's role and a checkmark on the current one.
 * - Android: Material 3 modal bottom sheet (drag handle, surfaceContainerLow) with the same structure.
 */
export default function Communities() {
  const { t } = useLingui();
  const c = useColors();
  const m = useM3();
  const insets = useSafeAreaInsets();
  const mine = useQuery(orpc.me.communities.queryOptions());
  const switching = useSwitchCommunity();
  const join = useJoinCommunity();
  const [text, setText] = useState("");
  const [joinOpen, setJoinOpen] = useState(false);
  const busy = switching.isPending || join.isPending;
  const canJoin = !!text.trim() && !busy;
  const items = mine.data?.items ?? [];

  const dismiss = () => {
    haptics.selection();
    closeScreen();
  };

  const rowsContent = items.map((community) => {
    const active = community.id === mine.data?.activeCommunityId;
    const role =
      community.status === "pending"
        ? t`Awaiting approval`
        : select(community.role, { admin: "Admin", moderator: "Moderator", other: "Member" });
    const label = [community.name, active ? t`Current` : null, role, community.hasUnread && !active ? t`New activity` : null]
      .filter(Boolean)
      .join(", ");
    const initials = avatarInitials(community.name);
    return (
      <Pressable
        key={community.id}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: active, disabled: busy || active }}
        disabled={busy || active}
        onPress={() => {
          haptics.selection();
          switching.mutate(community.id);
        }}
        android_ripple={android ? { color: `${c.label as string}12` } : undefined}
        style={({ pressed }) => ({
          minHeight: 64,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 20,
          paddingVertical: 10,
          backgroundColor: pressed ? c.sheetFieldBg : "transparent",
        })}
      >
        {community.logoUrl ? (
          <View accessibilityElementsHidden style={{ width: LOGO, height: LOGO, borderRadius: RADIUS.field, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.sheetFieldBg }}>
            <Image source={fileSource(community.logoUrl)} style={{ width: LOGO, height: LOGO }} resizeMode="cover" />
          </View>
        ) : (
          <View
            accessibilityElementsHidden
            style={{
              width: LOGO,
              height: LOGO,
              borderRadius: RADIUS.field,
              borderCurve: "continuous",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: avatarFill(community.name),
            }}
          >
            <Text allowFontScaling={false} style={{ fontSize: 16, fontWeight: "700", color: "#FFFFFF" }}>
              {initials}
            </Text>
          </View>
        )}
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text allowFontScaling dynamicTypeRamp={ios ? "headline" : undefined} style={{ fontSize: 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
            {community.name}
          </Text>
          <Text numberOfLines={1} allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
            {role}
          </Text>
        </View>
        {active ? (
          <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} />
        ) : null}
      </Pressable>
    );
  });

  const body = (
    <View
      style={{
        backgroundColor: ios ? "transparent" : c.sheetBg,
        paddingTop: android ? 12 : 22,
        paddingBottom: ios ? 24 : Math.max(insets.bottom, 16) + 8,
      }}
    >
      {android && (
        <View style={{ alignItems: "center", paddingBottom: 12 }}>
          <View style={{ width: 32, height: 4, borderRadius: 2, backgroundColor: `${(m?.onSurfaceVariant ?? "#8E8E93") as string}66` }} />
        </View>
      )}

      {/* Header: 22 pt bold "Communities"; iOS uses grabber + swipe + VoiceOver escape/action (no visible ✕). */}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingLeft: 20,
          paddingRight: ios ? 20 : 13,
          paddingBottom: ios ? 8 : 4,
        }}
      >
        <Text
          accessibilityRole="header"
          allowFontScaling
          dynamicTypeRamp={ios ? "title2" : undefined}
          style={{ fontSize: 22, lineHeight: 28, fontWeight: "700", color: c.label }}
        >
          {switching.isPending ? t`Switching…` : t`Communities`}
        </Text>
        {!ios && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`Close`}
            onPress={dismiss}
            android_ripple={android ? { color: `${c.label as string}1F`, borderless: true, radius: 22 } : undefined}
            style={({ pressed }) => ({
              width: MIN_TARGET,
              height: MIN_TARGET,
              alignItems: "center",
              justifyContent: "center",
              opacity: pressed ? PRESSED_OPACITY : 1,
            })}
          >
            <View
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: m?.surfaceContainerHigh ?? c.sheetFieldBg,
              }}
            >
              <Symbol name="xmark" size={14} weight="bold" color={c.secondaryLabel} />
            </View>
          </Pressable>
        )}
      </View>

      {/* Loading / error / flat 64 pt community rows */}
      {mine.isPending ? (
        <View style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
          <SkeletonRows of={mine} count={2} />
        </View>
      ) : pageError(mine) ? (
        <ErrorState error={mine.error} onRetry={() => mine.refetch()} />
      ) : ios && items.length > 5 ? (
        <ScrollView style={{ height: 320 }} keyboardShouldPersistTaps="handled">
          {rowsContent}
        </ScrollView>
      ) : (
        <View>{rowsContent}</View>
      )}

      {switching.error && (
        <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, color: c.destructive, paddingHorizontal: 20, paddingTop: 8 }}>
          {switching.error.message}
        </Text>
      )}

      {/* Collapsible 56 pt "Join a community" row (no hairline divider on iOS) */}
      {!ios && <Hairline style={{ marginTop: 8 }} />}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: joinOpen }}
        onPress={() => {
          haptics.selection();
          setJoinOpen((v) => !v);
        }}
        android_ripple={android ? { color: `${c.label as string}12` } : undefined}
        style={({ pressed }) => ({
          marginTop: ios ? 8 : 0,
          minHeight: 56,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 20,
          backgroundColor: pressed ? c.sheetFieldBg : "transparent",
        })}
      >
        <Symbol name="plus.circle" size={22} color={c.label} />
        <Text allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={{ flex: 1, fontSize: 17, lineHeight: 22, fontWeight: "500", color: c.label }}>
          <Trans>Join a community</Trans>
        </Text>
        <Symbol name={joinOpen ? "chevron.down" : "chevron.right"} size={14} weight="semibold" color={c.tertiaryLabel} />
      </Pressable>

      {joinOpen && (
        <View style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8, gap: 12 }}>
          <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel }}>
            {t`Enter an invite code or invite link, or a community's link or handle.`}
          </Text>
          <TextInput
            accessibilityLabel={t`Invite code or community link`}
            value={text}
            onChangeText={setText}
            autoFocus
            placeholder={t`Invite code or link`}
            placeholderTextColor={c.secondaryLabel}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            returnKeyType="go"
            allowFontScaling
            onSubmitEditing={() => canJoin && join.mutate(text)}
            style={{
              minHeight: MIN_TARGET,
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderRadius: RADIUS.container,
              borderCurve: "continuous",
              backgroundColor: c.sheetFieldBg,
              fontSize: 16,
              lineHeight: 22,
              color: c.label,
            }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !canJoin, busy: join.isPending }}
            disabled={!canJoin}
            onPress={() => {
              haptics.light();
              join.mutate(text);
            }}
            android_ripple={android && canJoin ? { color: `${c.onPrimary as string}22` } : undefined}
            style={({ pressed }) => ({
              minHeight: MIN_TARGET,
              borderRadius: RADIUS.container,
              borderCurve: "continuous",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 8,
              paddingHorizontal: 16,
              backgroundColor: canJoin ? c.tint : c.disabledFill,
              opacity: pressed && canJoin ? PRESSED_OPACITY : 1,
            })}
          >
            {join.isPending && <ActivityIndicator size="small" color={c.disabledText} />}
            <Text allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={{ fontSize: 16, fontWeight: "600", color: canJoin ? c.onPrimary : c.disabledText }}>
              {join.isPending ? <Trans>Joining…</Trans> : <Trans>Join this community</Trans>}
            </Text>
          </Pressable>
          {join.error && (
            <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, color: c.destructive }}>
              {join.error.message}
            </Text>
          )}
        </View>
      )}
    </View>
  );

  if (ios) {
    return (
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={() => {
          dismiss();
          return true;
        }}
        accessibilityActions={[{ name: "escape", label: t`Close` }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "escape") dismiss();
        }}
        // No flex and no background: the sheet takes the height of what is in it and draws its own material, so there is
        // no second surface with an edge above the home indicator.
      >
        {body}
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.sheetBg }}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
    >
      {body}
    </ScrollView>
  );
}
