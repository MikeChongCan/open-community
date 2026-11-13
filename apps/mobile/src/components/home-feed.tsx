import { useHostableEvents } from "@/lib/live-hosting";
import { router, type Href } from "expo-router";
import { FlatList, Linking, Pressable, Text, View } from "react-native";
import { FEED_SORTS as SORTS, stepHref, useFirstPostMoment, useGetStarted, useMissingProfileFields, type HomeFeedProps } from "@/lib/home-feed";
import { shareLink } from "@/lib/share";
import { ActorAvatar } from "@/components/actor";
import { CommunityHeader } from "@/components/community-header";
import { ListFooter } from "@/components/list-footer";
import { PostCard } from "@/components/post-card";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { Button, Chip, ChipRow, EmptyState, FormSheet, ListState } from "@/components/ui";
import { Fab } from "@/components/fab";

/** The Get Started checklist (design v0.4 "继续（1/3）"): progress, the steps when opened, and a close button. */
function GetStarted({ communityName, memberName }: { communityName?: string; memberName?: string }) {
  const c = useColors();
  const { checklist, open, setOpen, update, next } = useGetStarted();
  if (!checklist?.visible) return null;
  const total = checklist.items.length;
  return (
    <View accessibilityLabel="新人引导" className="gap-3 rounded-2xl border border-accent bg-accent/40 p-4">
      <View className="flex-row items-start justify-between gap-2">
        <View className="flex-1 gap-1">
          <Text className="text-h2 font-semibold text-foreground">
            欢迎加入{communityName ?? "社区"}
            {memberName ? `，${memberName}` : ""}
          </Text>
          <Text className="text-sm text-muted-foreground">
            完成 {total} 步，认识大家：{checklist.items.map((i) => i.title).join("、")}。
          </Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭新人引导" hitSlop={12} onPress={() => update.mutate({ checklistDismissed: true })} className="size-9 items-center justify-center">
          <Symbol name="xmark" size={18} color={c.secondaryLabel} />
        </Pressable>
      </View>
      <View className="h-1.5 rounded-full bg-accent">
        <View className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.round((checklist.doneCount / Math.max(1, total)) * 100)}%` }} />
      </View>
      {open &&
        checklist.items.map((step) => {
          const href = stepHref(step);
          return (
            <View key={step.id} className={`flex-row items-center gap-3 rounded-xl bg-background px-3 py-3 ${step.id === next?.id ? "border border-primary/40" : ""}`}>
              <Symbol name={step.done ? "checkmark.circle.fill" : "circle"} size={18} color={step.done ? c.systemGreen : c.secondaryLabel} />
              <View className="flex-1">
                  <Text className={step.done ? "text-muted-foreground line-through" : "font-medium text-foreground"}>{step.title}</Text>
                  {step.description && !step.done && <Text className="text-sm text-muted-foreground">{step.description}</Text>}
                </View>
                {step.kind === "custom" ? (
                  <View className="items-end gap-1">
                    {step.url && !step.done && (
                      <Text className="text-sm font-medium text-accent-foreground" onPress={() => (step.url!.startsWith("/") ? router.push(step.url as Href) : Linking.openURL(step.url!))}>
                        打开
                      </Text>
                    )}
                    <Text className="text-sm text-muted-foreground" onPress={() => update.mutate({ item: { id: step.id, done: !step.done } })}>
                      {step.done ? "标为未完成" : "标为完成"}
                    </Text>
                  </View>
                ) : (
                  !step.done &&
                  (href ? (
                    <Text className="text-sm font-medium text-accent-foreground" onPress={() => router.push(href)}>
                      去完成
                    </Text>
                  ) : (
                    <Text className="text-sm text-muted-foreground">在帖子下评论</Text>
                  ))
                )}
              </View>
            );
          })}
        <Button label={open ? "收起" : `继续（${checklist.doneCount}/${total}）`} className="self-start" onPress={() => setOpen((v) => !v)} />
    </View>
  );
}

/** Key moment 2 (design v0.4): right after the first post, who can see it and that we will say when someone replies. */
function FirstPostMoment() {
  const { first, close } = useFirstPostMoment();
  if (!first) return null;
  return (
    <FormSheet
      open
      onClose={close}
      title={first.pendingReview ? "你的第一篇帖子已提交" : "你的第一篇帖子发出去了"}
      description={
        first.pendingReview
          ? `版主看过之后，${first.spaceName}的成员就能看到它。有人回复时，我们第一时间告诉你。`
          : `${first.spaceName}的 ${first.audience.toLocaleString("zh-CN")} 位成员现在能看到它。有人回复时，我们第一时间告诉你。`
      }
    >
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button variant="outline" label="分享给朋友" onPress={() => shareLink(`/posts/${first.postId}`)} />
        <Button
          label="看看帖子"
          onPress={() => {
            close();
            router.push({ pathname: "/posts/[postId]", params: { postId: first.postId } });
          }}
        />
      </View>
    </FormSheet>
  );
}

/** Required profile fields the member has not filled in yet (e.g. a field added after they joined). */
function CompleteProfile() {
  const missing = useMissingProfileFields();
  if (missing.length === 0) return null;
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-sidebar p-4">
      <Text className="flex-1 text-sm text-foreground">完善资料，让大家更了解你：还差 {missing.map((f) => f.field.label).join("、")}</Text>
      <Button small label="去填写" onPress={() => router.push("/settings/profile")} />
    </View>
  );
}

/** 首页: the feed (最新 / 热门 / 最新活动, or 仅看收藏的帖子), the Get Started card and "写点什么". New members see the welcome page once. */
export function HomeFeed({ sort, setSort, saved, setSaved, feed, paging, me, about, spaceName }: HomeFeedProps) {
  const canGoLive = useHostableEvents().items.length > 0;
  return (
    <View className="flex-1">
    <FlatList
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-background"
      // Android: room under the last post for the floating 发帖 button.
      contentContainerClassName={process.env.EXPO_OS === "android" ? "gap-4 p-4 pb-24" : "gap-4 p-4 pb-12"}
      data={feed.data?.items ?? []}
      keyExtractor={(post) => post.id}
      onEndReached={paging.onEndReached}
      onEndReachedThreshold={paging.onEndReachedThreshold}
      refreshing={paging.refreshing}
      onRefresh={paging.onRefresh}
      ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
      ListHeaderComponent={
        <View className="gap-4">
          <CommunityHeader />
          <ChipRow>
            {(Object.keys(SORTS) as (keyof typeof SORTS)[]).map((v) => (
              <Chip key={v} label={SORTS[v]} selected={!saved && sort === v} onPress={() => (setSaved(false), setSort(v))} />
            ))}
            <Chip icon="bookmark" label="已收藏" onPress={() => router.push("/saved")} />
            <Chip icon="book" label="课程" onPress={() => router.push("/courses")} />
            <Chip icon="calendar" label="活动" onPress={() => router.push("/events")} />
            <Chip icon="person.2" label="成员" onPress={() => router.push("/members")} />
            {canGoLive && <Chip icon="dot.radiowaves.left.and.right" label="开始直播" onPress={() => router.push("/events/live")} />}
          </ChipRow>
          {!saved && (
            <>
              <GetStarted communityName={about.data?.name} memberName={me.data?.displayName} />
              <FirstPostMoment />
              <CompleteProfile />
              {me.data && (
                <Pressable accessibilityRole="button" onPress={() => router.push("/compose")} className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
                  <ActorAvatar actor={me.data} size={32} showLevel={false} />
                  <Text className="text-body text-muted-foreground">写点什么，和大家分享…</Text>
                </Pressable>
              )}
            </>
          )}
        </View>
      }
      ListEmptyComponent={
        <ListState
          query={feed}
          empty={
            saved ? (
              <EmptyState title="还没有收藏" description="在帖子下点收藏，或在「更多」菜单里选「收藏」，之后都在这里。" action={{ label: "回到动态", onPress: () => setSaved(false) }} />
            ) : (
              <EmptyState title="动态里还没有帖子" description="加入感兴趣的空间，或者发第一篇帖子，大家的动态都会出现在这里。" action={{ label: "发第一篇帖子", onPress: () => router.push("/compose") }} />
            )
          }
        />
      }
      renderItem={({ item: post }) => <PostCard post={post} spaceName={spaceName(post.spaceId)} />}
    />
    {me.data && <Fab icon="square.and.pencil" label="发帖" onPress={() => router.push("/compose")} />}
    </View>
  );
}
