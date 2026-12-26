import { msg } from "@lingui/core/macro";
import { useHubScroll, useNameRowHidden } from "@/components/hub";
import { PostFab } from "@/components/post-fab";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Pressable, RefreshControl, ScrollView, type ScrollViewInstance, Text, useWindowDimensions, View } from "react-native";
import { Hairline, useScrollBottomInset } from "@/components/community-hub";
import { EmojiTile } from "@/components/inset-grouped";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, IconTile, ListState } from "@/components/ui";
import { UnreadBadge, UnreadCount } from "@/components/unread";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { SpaceSummary } from "@/lib/types";

const ios = process.env.EXPO_OS === "ios";
const TYPE_LABELS = {
  posts: msg({ message: "Posts", context: "space type" }),
  chat: msg({ message: "Chat", context: "space type" }),
  events: msg({ message: "Events", context: "space type" }),
  course: msg({ message: "Course", context: "space type" }),
  images: msg({ message: "Images", context: "space type" }),
} as const;
type SpaceType = keyof typeof TYPE_LABELS;

const TYPE_ICONS: Record<SpaceType, [string, "systemBlue" | "systemGreen" | "systemRed" | "systemOrange" | "systemPurple"]> = {
  posts: ["text.bubble.fill", "systemBlue"],
  chat: ["bubble.left.and.bubble.right.fill", "systemGreen"],
  events: ["calendar", "systemRed"],
  course: ["book.fill", "systemOrange"],
  images: ["photo.fill", "systemPurple"],
};

function SpaceTile({ space }: { space: Pick<SpaceSummary, "emoji" | "type"> }) {
  const c = useColors();
  if (space.emoji) return <EmojiTile emoji={space.emoji} size={36} />;
  const [icon, color] = TYPE_ICONS[space.type as SpaceType] ?? ["number", "systemBlue"];
  return <IconTile icon={icon} color={c[color]} size={36} />;
}

/** Spaces destination inside the Home hub: flat rows with 20 pt side insets and hairlines. */
export default function Spaces() {
  const { t } = useLingui();
  const c = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const bottomInset = useScrollBottomInset({ tabBar: true, fab: true });
  const { ref, scroll } = useHubScroll<ScrollViewInstance>();
  const scrolled = useNameRowHidden("spaces");
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const { refetch } = sidebar;
  useFocusEffect(useCallback(() => void refetch(), [refetch]));
  const join = useMutation(
    orpc.spaces.join.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries();
      },
      onError: (e) => notice(e.message),
    }),
  );
  const groups = [...(sidebar.data?.groups ?? []), { id: null, name: t`Other spaces` }];
  const open = (s: { id: string; type: string }) =>
    s.type === "course" ? router.push({ pathname: "/courses/[courseId]", params: { courseId: s.id } }) : router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: s.id } });
  const typeLabel = (type: string) => {
    const label = TYPE_LABELS[type as SpaceType];
    return label ? t(label) : "";
  };

  /** Join it, or ask to: at large text this sits under the description. */
  const action = (s: SpaceSummary) =>
    s.visibility === "open" ? (
      <Button small variant="primary" label={t({ message: "Join", context: "verb" })} disabled={join.isPending} onPress={() => join.mutate({ spaceId: s.id })} />
    ) : (
      <Button small variant="outline" label={t`Request to join`} onPress={() => open(s)} />
    );
  return (
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
    <ScrollView
      ref={ref}
      {...scroll}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={<RefreshControl refreshing={sidebar.isRefetching} onRefresh={() => void refetch()} />}
      style={{ flex: 1, backgroundColor: c.systemBackground }}
      contentContainerStyle={{ paddingBottom: bottomInset }}
    >
      <ListState
        query={sidebar}
        empty={
          sidebar.data?.spaces.length === 0 ? (
            <EmptyState icon="square.grid.2x2" title={t`No spaces yet`} description={t`Spaces appear here once an admin creates them.`} />
          ) : undefined
        }
      >
        <View style={{ gap: 20 }}>
          {groups.map((group) => {
            const spaces = sidebar.data?.spaces.filter((s) => s.groupId === group.id) ?? [];
            if (spaces.length === 0) return null;
            return (
              <View key={group.id ?? "none"}>
                <Text
                  accessibilityRole="header"
                  allowFontScaling
                  dynamicTypeRamp={ios ? "footnote" : undefined}
                  style={{ paddingHorizontal: 20, paddingBottom: 8, fontSize: 13, fontWeight: "600", color: c.secondaryLabel }}
                >
                  {group.name}
                </Text>
                {spaces.map((s, i) => (
                  <View key={s.id}>
                    {i > 0 && <Hairline />}
                    <Pressable
                      accessibilityRole="link"
                      onPress={() => open(s)}
                      android_ripple={process.env.EXPO_OS === "android" ? { color: `${c.label as string}12` } : undefined}
                      style={({ pressed }) => ({
                        minHeight: 64,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        paddingHorizontal: 20,
                        paddingVertical: 12,
                        backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground,
                      })}
                    >
                      <SpaceTile space={s} />
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text
                            allowFontScaling
                            dynamicTypeRamp={ios ? "body" : undefined}
                            style={{ flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: s.unreadCount > 0 ? "600" : "400", color: s.unreadCount === 0 && s.isMember ? c.secondaryLabel : c.label }}
                          >
                            {s.name}
                          </Text>
                          {s.visibility !== "open" && <Symbol name="lock.fill" size={13} color={c.secondaryLabel} />}
                        </View>
                        <Text
                          numberOfLines={2}
                          allowFontScaling
                          dynamicTypeRamp={ios ? "subheadline" : undefined}
                          style={{ fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}
                        >
                          {typeLabel(s.type)}
                          {s.description ? ` · ${s.description}` : ""}
                        </Text>
                        {large && !s.isMember && s.unreadCount === 0 && <View style={{ alignSelf: "flex-start", marginTop: 8 }}>{action(s)}</View>}
                      </View>
                      {s.unreadCount > 0 ? (
                        // A filled pill is for messages; new posts are a bare number.
                        s.type === "chat" ? <UnreadBadge count={s.unreadCount} /> : <UnreadCount count={s.unreadCount} />
                      ) : s.isMember ? (
                        <View accessible accessibilityLabel={t`Joined`} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          {/* At large text the word would take the name's room: the chevron is enough. */}
                          {!large && (
                            <Text allowFontScaling style={{ fontSize: ios ? 15 : 14, color: c.secondaryLabel }}>
                              <Trans>Joined</Trans>
                            </Text>
                          )}
                          <Symbol name="chevron.right" size={14} weight="semibold" color={c.secondaryLabel} />
                        </View>
                      ) : large ? null : (
                        action(s)
                      )}
                    </Pressable>
                  </View>
                ))}
              </View>
            );
          })}
        </View>
      </ListState>
      <Hairline />
      {/* The rules belong to the spaces, after the last of them. */}
      <Pressable
        accessibilityRole="link"
        onPress={() => router.push("/rules")}
        android_ripple={process.env.EXPO_OS === "android" ? { color: `${c.label as string}12` } : undefined}
        style={({ pressed }) => ({ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground })}
      >
        <View style={{ width: 36, alignItems: "center" }}>
          <Symbol name="checkmark.shield" size={22} color={c.secondaryLabel} />
        </View>
        <Text allowFontScaling style={{ flex: 1, fontSize: 17, color: c.label }}>
          {t`Community rules`}
        </Text>
        <Symbol name="chevron.right" size={14} weight="semibold" color={c.secondaryLabel} />
      </Pressable>
    </ScrollView>
    <PostFab compact={scrolled} />
    </View>
  );
}
