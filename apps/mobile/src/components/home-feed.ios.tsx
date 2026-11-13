import { Button as NativeButton, Host } from "@expo/ui/swift-ui";
import { buttonBorderShape, buttonStyle, controlSize, disabled as buttonDisabled, fixedSize, labelStyle } from "@expo/ui/swift-ui/modifiers";
import { useHostableEvents } from "@/lib/live-hosting";
import { router, Stack, type Href } from "expo-router";
import type { ComponentProps } from "react";
import { FlatList, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { CommunityHeader } from "@/components/community-header";
import { NativeFormSheet } from "@/components/native-sheets";
import { PostCard } from "@/components/post-card";
import { Symbol } from "@/components/symbol";
import { ListFooter } from "@/components/list-footer";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { FEED_SORTS, stepHref, useFirstPostMoment, useGetStarted, useMissingProfileFields, type FeedSort, type HomeFeedProps } from "@/lib/home-feed";
import { shareLink } from "@/lib/share";

function FeedButton({ label, onPress, systemImage, prominent = false, disabled = false, iconOnly = false }: {
  label: string;
  onPress: () => void;
  systemImage?: ComponentProps<typeof NativeButton>["systemImage"];
  prominent?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  const colors = useColors();
  return (
    <Host matchContents seedColor={colors.tint}>
      <NativeButton
        label={label}
        systemImage={systemImage}
        onPress={() => { haptics.selection(); onPress(); }}
        modifiers={[
          buttonStyle(prominent ? "borderedProminent" : "borderless"),
          buttonBorderShape("capsule"),
          controlSize("large"),
          buttonDisabled(disabled),
          labelStyle(iconOnly ? "iconOnly" : "titleAndIcon"),
          fixedSize(),
        ]}
      />
    </Host>
  );
}

function FeedFilters({ sort, setSort, saved, setSaved }: HomeFeedProps) {
  const colors = useColors();
  const canGoLive = useHostableEvents().items.length > 0;
  return (
    <Stack.Toolbar placement="left">
      <Stack.Toolbar.Menu
        icon="line.3.horizontal.decrease"
        accessibilityLabel={`筛选动态，${FEED_SORTS[sort]}`}
        title="筛选动态"
        tintColor={colors.tint}
      >
        <Stack.Toolbar.Menu inline title="排序">
          {(Object.keys(FEED_SORTS) as FeedSort[]).map((value) => (
            <Stack.Toolbar.MenuAction key={value} isOn={sort === value} onPress={() => { haptics.selection(); setSaved(false); setSort(value); }}>
              {FEED_SORTS[value]}
            </Stack.Toolbar.MenuAction>
          ))}
        </Stack.Toolbar.Menu>
        <Stack.Toolbar.MenuAction icon="bookmark" onPress={() => { haptics.selection(); router.push("/saved"); }}>
          已收藏
        </Stack.Toolbar.MenuAction>
        <Stack.Toolbar.Menu inline title="社区">
          <Stack.Toolbar.MenuAction icon="book" onPress={() => router.push("/courses")}>课程</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="calendar" onPress={() => router.push("/events")}>活动</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="person.2" onPress={() => router.push("/members")}>成员</Stack.Toolbar.MenuAction>
          <Stack.Toolbar.MenuAction icon="dot.radiowaves.left.and.right" hidden={!canGoLive} onPress={() => { haptics.selection(); router.push("/events/live"); }}>开始直播</Stack.Toolbar.MenuAction>
        </Stack.Toolbar.Menu>
      </Stack.Toolbar.Menu>
    </Stack.Toolbar>
  );
}

function GetStarted({ communityName, memberName }: { communityName?: string; memberName?: string }) {
  const colors = useColors();
  const { checklist, open, setOpen, update, next } = useGetStarted();
  if (!checklist?.visible) return null;
  const total = checklist.items.length;
  const progress = Math.round((checklist.doneCount / Math.max(1, total)) * 100);
  return (
    <View accessibilityLabel="新人引导" style={{ padding: 16, gap: 12, borderRadius: 20, borderCurve: "continuous", backgroundColor: colors.secondarySystemGroupedBackground }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text selectable dynamicTypeRamp="title2" style={{ fontSize: 22, fontWeight: "600", color: colors.label }}>
            欢迎加入{communityName ?? "社区"}{memberName ? `，${memberName}` : ""}
          </Text>
          <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel }}>
            完成 {total} 步，认识大家：{checklist.items.map((item) => item.title).join("、")}。
          </Text>
        </View>
        <FeedButton label="关闭新人引导" systemImage="xmark" iconOnly disabled={update.isPending} onPress={() => update.mutate({ checklistDismissed: true })} />
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel="新人引导进度"
        accessibilityValue={{ min: 0, max: total, now: checklist.doneCount, text: `已完成 ${checklist.doneCount}/${total}` }}
        style={{ height: 4, borderRadius: 2, backgroundColor: colors.systemFill, overflow: "hidden" }}
      >
        <View style={{ height: 4, width: `${progress}%`, backgroundColor: colors.tint }} />
      </View>
      {open && checklist.items.map((step) => {
        const href = stepHref(step);
        return (
          <View key={step.id} style={{ gap: 8, paddingVertical: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
              <Symbol name={step.done ? "checkmark.circle.fill" : "circle"} size={22} color={step.done || step.id === next?.id ? colors.tint : colors.tertiaryLabel} />
              <View style={{ flex: 1, gap: 4 }}>
                <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, fontWeight: "600", color: step.done ? colors.secondaryLabel : colors.label, textDecorationLine: step.done ? "line-through" : "none" }}>{step.title}</Text>
                {step.description && !step.done && <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel }}>{step.description}</Text>}
              </View>
            </View>
            <View style={{ paddingLeft: 34, flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {step.kind === "custom" ? (
                <>
                  {step.url && !step.done && <FeedButton label="打开" systemImage="arrow.up.right" onPress={() => step.url!.startsWith("/") ? router.push(step.url as Href) : void Linking.openURL(step.url!)} />}
                  <FeedButton
                    label={step.done ? "标为未完成" : "标为完成"}
                    disabled={update.isPending}
                    onPress={() => update.mutate({ item: { id: step.id, done: !step.done } }, { onSuccess: () => { if (!step.done) haptics.success(); } })}
                  />
                </>
              ) : !step.done && (href ? (
                <FeedButton label="去完成" onPress={() => router.push(href)} />
              ) : (
                <Text selectable dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel }}>在帖子下评论</Text>
              ))}
            </View>
          </View>
        );
      })}
      {update.error && <Text selectable style={{ color: colors.destructive, fontSize: 15 }}>{update.error.message}</Text>}
      <View style={{ alignItems: "flex-start" }}>
        <FeedButton label={open ? "收起" : `继续（${checklist.doneCount}/${total}）`} prominent onPress={() => setOpen((value) => !value)} />
      </View>
    </View>
  );
}

function FirstPostMoment() {
  const colors = useColors();
  const { first, close, seen } = useFirstPostMoment();
  if (!first || !NativeFormSheet) return null;
  return (
    <NativeFormSheet open onClose={close}>
      <View style={{ padding: 24, gap: 16, backgroundColor: colors.systemBackground }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text selectable dynamicTypeRamp="title2" style={{ flex: 1, fontSize: 22, fontWeight: "600", color: colors.label }}>
            {first.pendingReview ? "你的第一篇帖子已提交" : "你的第一篇帖子发出去了"}
          </Text>
          <FeedButton label="关闭" systemImage="xmark" iconOnly disabled={seen.isPending} onPress={close} />
        </View>
        <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.secondaryLabel }}>
          {first.pendingReview
            ? `版主看过之后，${first.spaceName}的成员就能看到它。有人回复时，我们第一时间告诉你。`
            : `${first.spaceName}的 ${first.audience.toLocaleString("zh-CN")} 位成员现在能看到它。有人回复时，我们第一时间告诉你。`}
        </Text>
        {seen.error && <Text selectable style={{ fontSize: 15, color: colors.destructive }}>{seen.error.message}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <FeedButton label="分享给朋友" systemImage="square.and.arrow.up" onPress={() => shareLink(`/posts/${first.postId}`)} />
          <FeedButton label="看看帖子" prominent disabled={seen.isPending} onPress={() => { close(); router.push({ pathname: "/posts/[postId]", params: { postId: first.postId } }); }} />
        </View>
      </View>
    </NativeFormSheet>
  );
}

function CompleteProfile() {
  const colors = useColors();
  const missing = useMissingProfileFields();
  if (!missing.length) return null;
  return (
    <View style={{ padding: 16, gap: 12, borderRadius: 20, borderCurve: "continuous", backgroundColor: colors.secondarySystemGroupedBackground }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Symbol name="person.crop.circle.badge.exclamationmark" size={24} color={colors.tint} />
        <Text selectable dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: colors.label }}>完善资料，让大家更了解你：还差 {missing.map((field) => field.field.label).join("、")}</Text>
      </View>
      <View style={{ alignItems: "flex-start" }}>
        <FeedButton label="去填写" prominent onPress={() => router.push("/settings/profile")} />
      </View>
    </View>
  );
}

function FeedEmpty({ feed, saved, setSaved }: HomeFeedProps) {
  const colors = useColors();
  if (feed.isPending) return (
    <View accessibilityLabel="加载中" style={{ padding: 16, gap: 24 }}>
      {[0, 1, 2, 3].map((row) => (
        <View key={row} style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
          <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: colors.systemFill }} />
          <View style={{ flex: 1, gap: 8 }}>
            <View style={{ width: "35%", height: 14, borderRadius: 4, backgroundColor: colors.systemFill }} />
            <View style={{ width: "75%", height: 14, borderRadius: 4, backgroundColor: colors.systemFill }} />
          </View>
        </View>
      ))}
    </View>
  );
  return (
    <View style={{ paddingHorizontal: 24, paddingVertical: 48, alignItems: "center", gap: 12 }}>
      <Symbol name={feed.error ? "exclamationmark.triangle" : saved ? "bookmark" : "text.bubble"} size={40} color={colors.tertiaryLabel} />
      <Text selectable dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", textAlign: "center", color: colors.label }}>
        {feed.error ? "没能加载出来" : saved ? "还没有收藏" : "动态里还没有帖子"}
      </Text>
      <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, textAlign: "center", color: colors.secondaryLabel }}>
        {feed.error ? feed.error.message : saved
          ? "在帖子下或更多菜单里选择「收藏」，之后都在这里。"
          : "加入感兴趣的空间，或者发第一篇帖子，大家的动态都会出现在这里。"}
      </Text>
      <FeedButton
        label={feed.error ? "重试" : saved ? "回到动态" : "发第一篇帖子"}
        prominent
        onPress={() => { if (feed.error) void feed.refetch(); else if (saved) setSaved(false); else router.push("/compose"); }}
      />
    </View>
  );
}

export function HomeFeed(props: HomeFeedProps) {
  const { saved, feed, paging, me, about, spaceName } = props;
  const colors = useColors();
  return (
    <>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: colors.systemBackground }}
        contentContainerStyle={{ paddingBottom: 24 }}
        data={feed.data?.items ?? []}
        keyExtractor={(post) => post.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={paging.refreshing}
        onRefresh={paging.onRefresh}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ItemSeparatorComponent={() => <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.separator }} />}
        ListHeaderComponent={
          <View style={{ padding: 16, gap: 12, backgroundColor: colors.systemGroupedBackground }}>
            <CommunityHeader />
            {!saved && (
              <>
                <GetStarted communityName={about.data?.name} memberName={me.data?.displayName} />
                <FirstPostMoment />
                <CompleteProfile />
                {me.data && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="写点什么，和大家分享"
                    onPress={() => { haptics.selection(); router.push("/compose"); }}
                    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 56, borderRadius: 999, backgroundColor: pressed ? colors.systemFill : colors.secondarySystemGroupedBackground })}
                  >
                    <ActorAvatar actor={me.data} size={32} showLevel={false} />
                    <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: colors.secondaryLabel }}>写点什么，和大家分享…</Text>
                    <Symbol name="square.and.pencil" size={20} color={colors.tint} />
                  </Pressable>
                )}
              </>
            )}
          </View>
        }
        ListEmptyComponent={<FeedEmpty {...props} />}
        renderItem={({ item: post }) => <PostCard post={post} spaceName={spaceName(post.spaceId)} />}
      />
      <Stack.Screen options={{ title: saved ? "收藏的帖子" : "首页" }} />
      <FeedFilters {...props} />
    </>
  );
}
