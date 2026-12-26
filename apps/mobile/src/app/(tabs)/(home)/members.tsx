import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, router } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, Text, TextInput, useWindowDimensions, View, type FlatListInstance } from "react-native";
import { flatPages, formatNumber, onlineLabel, pageOptions } from "@terminus/client";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { MIN_TARGET, useScrollBottomInset } from "@/components/community-hub";
import { ListFooter } from "@/components/list-footer";
import { FollowButton, presenceColor } from "@/components/members";
import { PreviewLink } from "@/components/preview-link";
import { Symbol } from "@/components/symbol";
import { useHubScroll } from "@/components/hub";
import { MenuChip } from "@/components/menu-chip";
import { AgentBadge, Button, EmptyState, ErrorState, Notice, SkeletonRows, UnclaimedBadge } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { joinedMonth } from "@/lib/short-relative";
import { RADIUS } from "@/lib/style";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setV(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return v;
}

/**
 * Members directory inside the Home hub:
 * - Same community title + destination pills (Members selected).
 * - 44/48 pt search field ("Search members") above filter pills (All / Nearby), 12 pt before list.
 * - Flat rows: 20 pt insets, 48 pt avatar (no level badge), 12 pt gap, 17 pt semibold wrapping name,
 *   15 pt 2-line headline, trailing Follow capsule (moves below text at accessibility text sizes).
 */
type Shown = "all" | "nearby" | "agent";

export default function Members() {
  const { t } = useLingui();
  const c = useColors();
  const { fontScale } = useWindowDimensions();
  const stackFollow = fontScale >= 1.35;
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { ref, scroll } = useHubScroll<FlatListInstance>();
  const [tab, setTab] = useState<"all" | "nearby">("all");
  const [q, setQ] = useState("");
  const [agentsOnly, setAgentsOnly] = useState(false);
  const term = useDebounced(q.trim(), 250);
  const joinedText = (at: Date) => {
    const joined = joinedMonth(at);
    return t`Joined ${joined}`;
  };
  const list = useInfiniteQuery({
    ...orpc.directory.list.infiniteOptions({
      input: (cursor) => ({ q: term || undefined, filters: agentsOnly ? [{ key: "kind", op: "is", value: "agent" }] : [], limit: 60, cursor }),
      ...pageOptions,
      select: flatPages,
    }),
    enabled: tab === "all",
  });
  const nearby = useQuery({ ...orpc.directory.nearby.queryOptions({ input: { limit: 50 } }), enabled: tab === "nearby", retry: false });
  const meId = useQuery(orpc.me.get.queryOptions()).data?.id;
  const dm = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (room) => router.push({ pathname: "/messages/[roomId]", params: { roomId: room.id } }) }));

  const distance = (km: number) => (km < 1 ? "< 1 km" : `${formatNumber(km)} km`);
  const locationHint = t`Add your location in your profile and save its coordinates to see members near you.`;
  const noMatches = t`No matching members`;
  const noMatchesHint = term || agentsOnly ? t`Try a different search.` : t`Invite friends to join and they'll show up here.`;
  const nobodyNearby = t`No members near you have shared their location yet`;
  const nobodyNearbyHint = t`Members show up here once they add their location to their profile.`;

  const shown: Shown = tab === "nearby" ? "nearby" : agentsOnly ? "agent" : "all";
  const hubHeader = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: android ? 16 : 20, paddingVertical: 8, backgroundColor: c.systemBackground }}>
      <MenuChip
        title={t`Show members`}
        options={[
          ["all", t({ message: "All", context: "member filter" })],
          ["nearby", t`Nearby`],
          ["agent", t`Agents only`],
        ]}
        value={shown}
        onChange={(next: Shown) => {
          setTab(next === "nearby" ? "nearby" : "all");
          setAgentsOnly(next === "agent");
        }}
      />
      {tab === "all" && (
        <View
          style={{
            flexGrow: 1,
            flexBasis: 180,
            minHeight: MIN_TARGET,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingLeft: 14,
            paddingRight: q ? 2 : 14,
            borderRadius: RADIUS.full,
            borderCurve: "continuous",
            backgroundColor: c.surfaceSecondary,
          }}
        >
          <Symbol name="magnifyingglass" size={16} color={c.secondaryLabel} />
          <TextInput
            accessibilityLabel={t`Search members`}
            value={q}
            onChangeText={setQ}
            placeholder={t`Search members`}
            placeholderTextColor={c.secondaryLabel}
            returnKeyType="search"
            autoCorrect={false}
            allowFontScaling
            style={{ flex: 1, minHeight: MIN_TARGET, paddingVertical: 10, fontSize: ios ? 17 : 16, color: c.label }}
          />
          {q ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t`Clear`} onPress={() => setQ("")} style={{ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
              <Symbol name="xmark.circle.fill" size={16} color={c.secondaryLabel} />
            </Pressable>
          ) : null}
        </View>
      )}
    </View>
  );

  if (tab === "nearby") {
    const items = nearby.data?.items ?? [];
    return (
      <FlatList
        ref={ref}
        {...scroll}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        refreshing={nearby.isRefetching}
        onRefresh={() => nearby.refetch()}
        data={items}
        keyExtractor={(m) => m.actor.id}
        ListHeaderComponent={
          <View>
            {hubHeader}
            {nearby.error && (
              <View style={{ paddingHorizontal: 20, gap: 12 }}>
                <Notice>{locationHint}</Notice>
                <View style={{ alignItems: "flex-start" }}>
                  <Button label={t`Add your location`} icon="location" onPress={() => router.push("/settings/profile")} />
                </View>
              </View>
            )}
            {nearby.isPending && (
              <View style={{ paddingHorizontal: 20 }}>
                <SkeletonRows of={nearby} />
              </View>
            )}
            {nearby.data?.items.length === 0 && <EmptyState icon="location" title={nobodyNearby} description={nobodyNearbyHint} />}
          </View>
        }
        renderItem={({ item: m }) => (
          <Pressable
            accessibilityRole="link"
            onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: m.actor.id } })}
            android_ripple={android ? { color: `${c.label as string}12` } : undefined}
            style={({ pressed }) => ({
              minHeight: ios ? 74 : 72,
              flexDirection: "row",
              alignItems: "center",
              gap: android ? 16 : 12,
              paddingHorizontal: 20,
              paddingVertical: 12,
              backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground,
            })}
          >
            <ActorAvatar actor={m.actor} size={ios ? 52 : 40} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} ellipsizeMode="tail" allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={{ fontSize: android ? 16 : 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
                {m.actor.displayName}
              </Text>
              <Text numberOfLines={ios ? 2 : 1} ellipsizeMode="tail" allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: ios ? 15 : 14, lineHeight: ios ? 20 : 19, color: c.secondaryLabel }}>
                {m.location}
              </Text>
            </View>
            <Text allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
              {distance(m.distanceKm)}
            </Text>
          </Pressable>
        )}
      />
    );
  }

  const items = list.data?.items ?? [];
  return (
    <FlatList
      ref={ref}
      {...scroll}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      style={{ flex: 1, backgroundColor: c.systemBackground }}
      contentContainerStyle={{ paddingBottom: bottomInset }}
      onEndReached={() => list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError && void list.fetchNextPage()}
      onEndReachedThreshold={0.6}
      refreshing={list.isRefetching && !list.isFetchingNextPage}
      onRefresh={() => list.refetch()}
      data={items}
      keyExtractor={(m) => m.actor.id}
      ListHeaderComponent={hubHeader}
      ListFooterComponent={<ListFooter loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onRetry={() => void list.fetchNextPage()} />}
      ListEmptyComponent={
        pageError(list) ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <View style={{ paddingHorizontal: 20 }}>
            <SkeletonRows of={list} />
          </View>
        ) : (
          <EmptyState icon="person.2" title={noMatches} description={noMatchesHint} />
        )
      }
      renderItem={({ item: m }) => {
        const here = m.actor.kind === "human" && !m.actor.unclaimed && m.online.status === "online";
        const openProfile = () => router.push({ pathname: "/members/[actorId]", params: { actorId: m.actor.id } });
        const rowBody = (pressed = false) => (
          <View
            style={{
              minHeight: ios ? 74 : 72,
              justifyContent: "center",
              paddingHorizontal: 20,
              paddingVertical: 12,
              gap: stackFollow ? 10 : 0,
              backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: android ? 16 : 12 }}>
              <ActorAvatar actor={m.actor} size={ios ? 52 : 40} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: "row", flexWrap: stackFollow ? "wrap" : "nowrap", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={stackFollow ? 2 : 1} ellipsizeMode="tail" allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={{ flexShrink: 1, fontSize: android ? 16 : 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
                    {m.actor.displayName}
                  </Text>
                  {m.actor.kind === "agent" && <AgentBadge />}
                  {m.actor.unclaimed && <UnclaimedBadge />}
                </View>
                {/* Who is here is said in words, not by a bare dot. */}
                <View style={{ flexDirection: "row", gap: 6 }}>
                  {/* A View, so screen readers say the word and not the name of the dot. It sits on the first line. */}
                  {here && <View style={{ width: 8, height: 8, borderRadius: 4, marginTop: ((ios ? 20 : 19) * fontScale - 8) / 2, backgroundColor: presenceColor(c, m.online.status) }} />}
                  <Text numberOfLines={stackFollow ? 4 : ios ? 2 : 1} ellipsizeMode="tail" allowFontScaling dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ flex: 1, fontSize: ios ? 15 : 14, lineHeight: ios ? 20 : 19, color: c.secondaryLabel }}>
                    {[here ? onlineLabel(m.online) : null, m.actor.headline || joinedText(m.joinedAt)].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                {!ios && <MemberTags tags={m.actor.tags} />}
              </View>
              {!stackFollow && !m.actor.unclaimed && <FollowButton actorId={m.actor.id} following={m.isFollowing} />}
            </View>
            {stackFollow && !m.actor.unclaimed && (
              <View style={{ paddingLeft: android ? 56 : 64 }}>
                <FollowButton actorId={m.actor.id} following={m.isFollowing} />
              </View>
            )}
          </View>
        );

        if (ios) {
          return (
            <PreviewLink
              href={{ pathname: "/members/[actorId]", params: { actorId: m.actor.id } }}
              preview
              menu={
                <Link.MenuAction icon="bubble.left" hidden={m.actor.id === meId || m.actor.unclaimed} onPress={() => dm.mutate({ actorId: m.actor.id })}>
                  {t`Send a message`}
                </Link.MenuAction>
              }
            >
              <Pressable accessibilityRole="link">{({ pressed }) => rowBody(pressed)}</Pressable>
            </PreviewLink>
          );
        }

        return (
          <View style={{ backgroundColor: c.systemBackground }}>
            <Pressable
              accessibilityRole="link"
              onPress={openProfile}
              android_ripple={android ? { color: `${c.label as string}12` } : undefined}
            >
              {({ pressed }) => rowBody(pressed)}
            </Pressable>
          </View>
        );
      }}
    />
  );
}
