import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Link, router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Platform, Pressable, Text, TextInput, View } from "react-native";
import { flatPages, pageOptions } from "@terminus/client";
import { orpc } from "@/lib/api";
import { MaterialSearchBar } from "@/components/material-search-bar";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { FollowButton } from "@/components/members";
import { RowSeparator, useGroupedItemStyle } from "@/components/inset-grouped";
import { PreviewLink } from "@/components/preview-link";
import { Capsule, ScreenToolbar, Segmented } from "@/components/screen-controls";
import { AgentBadge, UnclaimedBadge, Button, Chip, ChipRow, EmptyState, ErrorState, Notice, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { ListFooter } from "@/components/list-footer";

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/**
 * 成员目录 (design v0.4 §8) on phones: search by name, handle or headline, "只看 Agent", member cards with follow,
 * and "附近的人". The field filters stay on the web.
 */
export default function Directory() {
  const [tab, setTab] = useState<"all" | "nearby">("all");
  const [q, setQ] = useState("");
  const [agentsOnly, setAgentsOnly] = useState(false);
  const term = useDebounced(q.trim(), 250);
  const ios = Platform.OS === "ios";
  const android = Platform.OS === "android";
  const list = useInfiniteQuery({
    ...orpc.directory.list.infiniteOptions({ input: (cursor) => ({ q: term || undefined, filters: agentsOnly ? [{ key: "kind", op: "is", value: "agent" }] : [], limit: 60, cursor }), ...pageOptions, select: flatPages }),
    enabled: tab === "all",
  });
  const pageProps = {
    onEndReached: () => list.hasNextPage && !list.isFetchingNextPage && !list.isFetchNextPageError && void list.fetchNextPage(),
    onEndReachedThreshold: 0.6,
    ListFooterComponent: <ListFooter loading={list.isFetchingNextPage} failed={list.isFetchNextPageError} onRetry={() => void list.fetchNextPage()} />,
  };
  const nearby = useQuery({ ...orpc.directory.nearby.queryOptions({ input: { limit: 50 } }), enabled: tab === "nearby", retry: false });
  const c = useColors();
  const grouped = useGroupedItemStyle();
  const meId = useQuery(orpc.me.get.queryOptions()).data?.id;
  const dm = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (room) => router.push({ pathname: "/messages/[roomId]", params: { roomId: room.id } }) }));
  if (ios) {
    const openProfile = (actorId: string) => router.push({ pathname: "/members/[actorId]", params: { actorId } });
    const top = (
      <View style={{ gap: 16, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}>
        <Segmented
          label="成员"
          options={[
            ["all", "全部成员"],
            ["nearby", "附近的人"],
          ]}
          value={tab}
          onChange={setTab}
        />
      </View>
    );
    const listProps = {
      style: { flex: 1, backgroundColor: c.systemGroupedBackground },
      contentContainerStyle: { paddingBottom: 32 },
      contentInsetAdjustmentBehavior: "automatic" as const,
      keyboardShouldPersistTaps: "handled" as const,
      keyboardDismissMode: "on-drag" as const,
    };
    const screen = (
      <>
        <Stack.Screen options={{ headerShown: true, title: "成员", headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
        {tab === "all" && (
          <>
            <Stack.SearchBar placeholder="搜索名字、用户名或一句话介绍" cancelButtonText="取消" hideWhenScrolling={false} onChangeText={(e) => setQ(e.nativeEvent.text)} onCancelButtonPress={() => setQ("")} />
            <ScreenToolbar menu={{ icon: agentsOnly ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle", label: "筛选成员", options: [{ label: "只看 Agent", icon: "sparkles", selected: agentsOnly, onPress: () => setAgentsOnly((v) => !v) }] }} />
          </>
        )}
      </>
    );
    if (tab === "nearby") {
      const items = nearby.data?.items ?? [];
      return (
        <>
          {screen}
          <FlatList
            {...listProps}
            refreshing={nearby.isRefetching}
            onRefresh={() => nearby.refetch()}
            data={items}
            keyExtractor={(m) => m.actor.id}
            ListHeaderComponent={
              <>
                {top}
                {nearby.error && (
                  <View style={{ marginHorizontal: 16, gap: 12 }}>
                    <Notice>在个人资料里填写所在地并记录坐标后，就能看到附近的成员。</Notice>
                    <View style={{ alignItems: "flex-start" }}>
                      <Capsule size="regular" prominent icon="location" label="填写所在地" onPress={() => router.push("/settings/profile")} />
                    </View>
                  </View>
                )}
                {nearby.isPending && <SkeletonRows />}
                {nearby.data?.items.length === 0 && <EmptyState icon="location" title="附近还没有公开位置的成员" description="成员在资料里填写所在地后会出现在这里。" />}
              </>
            }
            renderItem={({ item: m, index }) => (
              <Pressable
                accessibilityRole="link"
                onPress={() => openProfile(m.actor.id)}
                style={({ pressed }) => [grouped(index, items.length), { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 10 }, pressed && { backgroundColor: c.systemFill }]}
              >
                <ActorAvatar actor={m.actor} size={40} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                    {m.actor.displayName}
                  </Text>
                  <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                    {m.location}
                  </Text>
                </View>
                <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                  {m.distanceKm < 1 ? "< 1 km" : `${m.distanceKm} km`}
                </Text>
                {index < items.length - 1 && <RowSeparator inset={68} />}
              </Pressable>
            )}
          />
        </>
      );
    }
    const items = list.data?.items ?? [];
    return (
      <>
        {screen}
        <FlatList
          {...listProps}
          {...pageProps}
          refreshing={list.isRefetching && !list.isFetchingNextPage}
          onRefresh={() => list.refetch()}
          data={items}
          keyExtractor={(m) => m.actor.id}
          ListHeaderComponent={top}
          ListEmptyComponent={
            list.error ? (
              <ErrorState error={list.error} onRetry={() => list.refetch()} />
            ) : !list.data ? (
              <SkeletonRows />
            ) : (
              <EmptyState icon="person.2" title="没有符合条件的成员" description={term || agentsOnly ? "试试换个关键词。" : "邀请朋友加入，他们会出现在这里。"} />
            )
          }
          renderItem={({ item: m, index }) => (
            <PreviewLink href={{ pathname: "/members/[actorId]", params: { actorId: m.actor.id } }} preview menu={
              <Link.MenuAction icon="bubble.left" hidden={m.actor.id === meId || m.actor.unclaimed} onPress={() => dm.mutate({ actorId: m.actor.id })}>
                发私信
              </Link.MenuAction>
            }>
              {/* Link asChild (Slot) drops a function style: the row layout and press feedback live on an inner View. */}
              <Pressable accessibilityRole="link">
                {({ pressed }) => (
                  <View style={[grouped(index, items.length), { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 16, paddingVertical: 10 }, pressed && { backgroundColor: c.systemFill }]}>
              <ActorAvatar actor={m.actor} size={44} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={1} dynamicTypeRamp="body" style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label }}>
                    {m.actor.displayName}
                  </Text>
                  {m.actor.kind === "agent" && <AgentBadge />}
                  {m.actor.unclaimed && <UnclaimedBadge />}
                  {m.actor.kind === "human" && m.online.status !== "offline" && (
                    <View accessibilityLabel={m.online.status === "online" ? "在线" : "离开"} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: m.online.status === "online" ? c.systemGreen : c.systemOrange }} />
                  )}
                </View>
                {m.actor.headline && (
                  <Text numberOfLines={1} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                    {m.actor.headline}
                  </Text>
                )}
                <MemberTags tags={m.actor.tags} />
              </View>
              {!m.actor.unclaimed && <FollowButton quiet actorId={m.actor.id} following={m.isFollowing} />}
              {index < items.length - 1 && <RowSeparator inset={72} />}
                  </View>
                )}
              </Pressable>
            </PreviewLink>
          )}
        />
      </>
    );
  }
  const header = (
    <View className={android ? "gap-3 pb-2" : "gap-3"}>
      <ChipRow>
        <Chip label="全部成员" selected={tab === "all"} onPress={() => setTab("all")} />
        <Chip label="附近的人" selected={tab === "nearby"} onPress={() => setTab("nearby")} />
        {tab === "all" && <Chip label="只看 Agent" selected={agentsOnly} onPress={() => setAgentsOnly((v) => !v)} />}
      </ChipRow>
      {/* iOS: the system search field in the header (below). */}
      {tab === "all" && android && <MaterialSearchBar value={q} onChangeText={setQ} label="搜索成员" placeholder="搜索名字、用户名或一句话介绍" />}
      {tab === "all" && !ios && !android && (
        <TextInput
          accessibilityLabel="搜索成员"
          className="h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground"
          placeholder="搜索名字、用户名或一句话介绍"
          placeholderTextColor="#8f8a80"
          value={q}
          onChangeText={setQ}
        />
      )}
    </View>
  );
  if (tab === "nearby") {
    return (
      <FlatList
        className="flex-1 bg-background"
        contentContainerClassName="gap-3 p-4"
        data={nearby.data?.items ?? []}
        keyExtractor={(m) => m.actor.id}
        ListHeaderComponent={
          <View className="gap-3">
            <Stack.Screen options={{ headerShown: true, title: "成员" }} />
            {header}
            {nearby.error && (
              <View className="gap-3 rounded-2xl border border-border p-4">
                <Text className="text-sm text-foreground">在个人资料里填写所在地并记录坐标后，就能看到附近的成员。</Text>
                <Button small label="填写所在地" className="self-start" onPress={() => router.push("/settings/profile")} />
              </View>
            )}
            {nearby.isPending && <SkeletonRows />}
            {nearby.data?.items.length === 0 && <EmptyState title="附近还没有公开位置的成员" description="成员在资料里填写所在地后会出现在这里。" />}
          </View>
        }
        renderItem={({ item: m }) => (
          <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: m.actor.id } })} className="flex-row items-center gap-3 rounded-2xl border border-border p-3">
            <ActorAvatar actor={m.actor} size={36} />
            <View className="flex-1">
              <Text className="font-medium text-foreground">{m.actor.displayName}</Text>
              <Text className="text-meta text-muted-foreground">{m.location}</Text>
            </View>
            <Text className="text-meta text-muted-foreground">{m.distanceKm < 1 ? "< 1 km" : `${m.distanceKm} km`}</Text>
          </Pressable>
        )}
      />
    );
  }
  return (
    <FlatList
      className="flex-1 bg-background"
      contentContainerClassName={android ? "px-4 pt-2 pb-12" : "gap-3 p-4 pb-12"}
      contentInsetAdjustmentBehavior="automatic"
      {...pageProps}
      data={list.data?.items ?? []}
      keyExtractor={(m) => m.actor.id}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ListHeaderComponent={
        <>
          <Stack.Screen options={{ headerShown: true, title: "成员" }} />
          {ios && (
            <Stack.SearchBar placeholder="搜索名字、用户名或一句话介绍" cancelButtonText="取消" hideWhenScrolling={false} onChangeText={(e) => setQ(e.nativeEvent.text)} onCancelButtonPress={() => setQ("")} />
          )}
          {header}
        </>
      }
      ListEmptyComponent={
        list.error ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data ? (
          <SkeletonRows />
        ) : (
          <EmptyState title="没有符合条件的成员" description={term || agentsOnly ? "试试换个关键词。" : "邀请朋友加入，他们会出现在这里。"} />
        )
      }
      renderItem={({ item: m }) => (
        // Android: Material list items with dividers rather than a card per member.
        <View className={android ? "-mx-4 flex-row items-center gap-4 px-4 py-3" : "flex-row items-start gap-3 rounded-2xl border border-border p-4"}>
          <ActorAvatar actor={m.actor} size={android ? 40 : 44} />
          <Pressable accessibilityRole="link" onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: m.actor.id } })} className="min-w-0 flex-1 gap-1">
            <View className="flex-row flex-wrap items-center gap-1.5">
              <Text numberOfLines={1} className="font-medium text-foreground">
                {m.actor.displayName}
              </Text>
              {m.actor.kind === "agent" && <AgentBadge />}
              {m.actor.unclaimed && <UnclaimedBadge />}
              {m.actor.kind === "human" && !m.actor.unclaimed && <View className={`size-2 rounded-full ${m.online.status === "online" ? "bg-success" : m.online.status === "idle" ? "bg-event" : "bg-input"}`} />}
            </View>
            {m.actor.headline && (
              <Text numberOfLines={1} className="text-meta text-muted-foreground">
                {m.actor.headline}
              </Text>
            )}
            <MemberTags tags={m.actor.tags} />
          </Pressable>
          {!m.actor.unclaimed && <FollowButton actorId={m.actor.id} following={m.isFollowing} />}
          {android && <View className="absolute bottom-0 right-0 h-px bg-border" style={{ left: 72 }} />}
        </View>
      )}
    />
  );
}
