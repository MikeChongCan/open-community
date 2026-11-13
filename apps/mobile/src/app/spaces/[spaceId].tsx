import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { Fab } from "@/components/fab";
import { flatPages, levelUnlockText, pageOptions, POST_SORTS } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { notice } from "@/lib/confirm";
import { usePagedList } from "@/lib/paging";
import { haptics } from "@/lib/haptics";
import type { SpaceDetail } from "@/lib/types";
import { EventsList, type EventTab } from "@/components/events";
import { ListFooter } from "@/components/list-footer";
import { PostCard } from "@/components/post-card";
import { Capsule } from "@/components/screen-controls";
import { Button, Chip, ChipRow, EmptyState, ErrorState, Field, FormSheet, Heading, ListState, RestrictedAction, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";
type Sort = SpaceDetail["postSettings"]["defaultSort"];
const SORTS: Sort[] = ["latest", "popular", "activity", "likes", "oldest"];
const day = (d: Date) => d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });

/**
 * A space (design v0.4): description and members, then by type: a post feed with topics and sorts, the chat
 * (opens the conversation), or its events. Private spaces show the lock screen with "申请加入"; spaces the member
 * can read but has not joined say so above a "加入空间" button.
 */
export default function Space() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const { spaceId } = useLocalSearchParams<{ spaceId: string }>();
  const queryClient = useQueryClient();
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId } }), retry: false });
  const s = space.data;
  const canView = !!s?.canView;
  // Being in a space marks it read; the list's counts and the switcher's dots catch up.
  useEffect(() => {
    if (!s?.canView) return;
    client.spaces
      .markRead({ spaceId })
      .then(() => Promise.all([queryClient.invalidateQueries({ queryKey: orpc.spaces.list.key() }), queryClient.invalidateQueries({ queryKey: orpc.me.communities.key() })]))
      .catch(() => {});
  }, [spaceId, s?.canView]);
  const isPostSpace = s?.type === "posts" || s?.type === "images";
  const [sort, setSort] = useState<Sort | undefined>();
  const [topicId, setTopicId] = useState<string | undefined>();
  const [eventTab, setEventTab] = useState<EventTab>("upcoming");
  const postsOptions = orpc.posts.list.infiniteOptions({ input: (cursor) => ({ spaceId, limit: 20, sort, topicId, cursor }), ...pageOptions, select: flatPages });
  const posts = useInfiniteQuery({ ...postsOptions, enabled: canView && isPostSpace });
  const paging = usePagedList(posts, postsOptions.queryKey);
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId } }), enabled: canView && isPostSpace });
  const join = useMutation(
    orpc.spaces.join.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries();
      },
      onError: (e) => notice(e.message),
    }),
  );
  // A chat space is its conversation.
  const room = useQuery({ ...orpc.chat.spaceRoom.queryOptions({ input: { spaceId } }), enabled: canView && s?.type === "chat" && s.isMember });
  useEffect(() => {
    if (room.data) router.replace({ pathname: "/messages/[roomId]", params: { roomId: room.data.id } });
  }, [room.data]);

  if (space.isError) {
    const code = (space.error as { code?: string }).code;
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "空间" }} />
        {code === "NOT_FOUND" || code === "FORBIDDEN" ? <EmptyState icon="questionmark.folder" title="找不到这个空间" description="它可能已被删除，或者你没有权限查看。" /> : <ErrorState error={space.error} onRetry={() => space.refetch()} />}
      </View>
    );
  }
  if (!s) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "" }} />
        <SkeletonRows />
      </View>
    );
  }
  if (s.type === "course") return <Redirect href={{ pathname: "/courses/[courseId]", params: { courseId: s.id } }} />;
  const canChooseSort = s.postSettings.membersCanChooseSort || s.canModerate;
  const currentSort = posts.data?.sort ?? sort ?? s.postSettings.defaultSort;
  const canWritePost = s.canPost && s.isMember && isPostSpace;
  const compose = () => router.push({ pathname: "/compose", params: { spaceId } });

  if (ios) {
    const header = (
      <View style={{ gap: 16, paddingTop: 8, paddingBottom: 16 }}>
        <View style={{ gap: 4, paddingHorizontal: 20 }}>
          {s.description && (
            <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 23, color: c.label }}>
              {s.description}
            </Text>
          )}
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {s.memberCount} 位成员{s.visibility === "private" ? " · 私密空间" : s.visibility === "secret" ? " · 秘密空间" : ""}
            {s.isMember ? " · 已加入" : ""}
          </Text>
        </View>
        {(s.lock || (s.canView && !s.isMember) || (s.levelLock && s.isMember && (isPostSpace || s.type === "events")) || (s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock)) && (
          <View style={{ gap: 12, paddingHorizontal: 16 }}>
            {s.lock && <LockScreen space={s} />}
            {s.canView && !s.isMember && (
              <RestrictedAction
                title="你还没有加入这个空间"
                reason={s.type === "chat" ? "加入后才能看到聊天和发消息。" : "可以先看看，加入后才能发帖和评论。"}
                blocked={s.type === "chat" ? "发消息" : "发帖"}
                action={{ label: "加入空间", onPress: () => join.mutate({ spaceId }), disabled: join.isPending }}
              />
            )}
            {s.levelLock && s.isMember && (isPostSpace || s.type === "events") && (
              <RestrictedAction
                title={`${levelUnlockText(s.levelLock.requiredLevel)}发帖`}
                reason={`你现在是第 ${s.levelLock.level} 级。成员给你的帖子和评论点赞可以升级；在这里可以先看帖和评论。`}
                blocked="发帖"
                action={{ label: "看看怎么升级", onPress: () => router.push("/leaderboard") }}
              />
            )}
            {s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock && (
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>
                这是公告空间，只有管理员和版主发帖，你可以在帖子下评论。
              </Text>
            )}
          </View>
        )}
        {canView && isPostSpace && topicId && (
          <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 20, fontSize: 13, color: c.secondaryLabel }}>
            正在看：{topics.data?.items.find((t) => t.id === topicId)?.name ?? "所选话题"}
          </Text>
        )}
        {canView && s.type === "events" && <EventsList spaceId={s.id} tab={eventTab} onTab={setEventTab} />}
        {canView && s.type === "chat" && s.isMember && <SkeletonRows count={2} />}
      </View>
    );
    return (
      <>
        <FlatList
          contentInsetAdjustmentBehavior="automatic"
          style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
          contentContainerStyle={{ paddingBottom: 32 }}
          data={canView && isPostSpace ? (posts.data?.items ?? []) : []}
          keyExtractor={(p) => p.id}
          onEndReached={paging.onEndReached}
          onEndReachedThreshold={paging.onEndReachedThreshold}
          refreshing={space.isRefetching || paging.refreshing}
          onRefresh={() => (space.refetch(), paging.onRefresh())}
          ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
          ItemSeparatorComponent={() => <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
          ListHeaderComponent={header}
          ListEmptyComponent={
            canView && isPostSpace ? (
              <ListState
                query={posts}
                empty={
                  <EmptyState
                    icon="text.bubble"
                    title="这里还没有帖子"
                    description={canWritePost ? "写下第一篇，大家的讨论从这里开始。" : "有新帖子时会出现在这里。"}
                    action={canWritePost ? { label: "写帖子", onPress: compose } : undefined}
                  />
                }
              />
            ) : null
          }
          renderItem={({ item }) => <PostCard post={item} />}
        />
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: s.name }} />
        <Stack.Toolbar placement="right">
          {canView && isPostSpace && (canChooseSort || !!topics.data?.items.length) && (
            <Stack.Toolbar.Menu
              icon={topicId || currentSort !== s.postSettings.defaultSort ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle"}
              accessibilityLabel="筛选与排序"
              title="筛选与排序"
              tintColor={c.tint}
            >
              {!!topics.data?.items.length && (
                <Stack.Toolbar.Menu inline title="话题">
                  <Stack.Toolbar.MenuAction isOn={!topicId} onPress={() => { haptics.selection(); setTopicId(undefined); }}>
                    全部
                  </Stack.Toolbar.MenuAction>
                  {topics.data.items.map((t) => (
                    <Stack.Toolbar.MenuAction key={t.id} isOn={topicId === t.id} onPress={() => { haptics.selection(); setTopicId(t.id); }}>
                      {t.name}
                    </Stack.Toolbar.MenuAction>
                  ))}
                </Stack.Toolbar.Menu>
              )}
              {canChooseSort && (
                <Stack.Toolbar.Menu inline title="排序">
                  {SORTS.map((v) => (
                    <Stack.Toolbar.MenuAction key={v} isOn={currentSort === v} onPress={() => { haptics.selection(); setSort(v); }}>
                      {POST_SORTS[v]}
                    </Stack.Toolbar.MenuAction>
                  ))}
                </Stack.Toolbar.Menu>
              )}
            </Stack.Toolbar.Menu>
          )}
          {canWritePost && <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="写帖子" tintColor={c.tint} onPress={() => { haptics.selection(); compose(); }} />}
          {canView && s.type === "events" && s.canPost && s.isMember && (
            <Stack.Toolbar.Button icon="plus" accessibilityLabel="新建活动" tintColor={c.tint} onPress={() => { haptics.selection(); router.push({ pathname: "/events/new", params: { spaceId } }); }} />
          )}
        </Stack.Toolbar>
      </>
    );
  }

  const header = (
    <View className="gap-4">
      <View className="gap-1">
        <Heading>
          {s.emoji ? `${s.emoji} ` : ""}
          {s.name}
        </Heading>
        {s.description && <Text className="text-sm text-muted-foreground">{s.description}</Text>}
        <Text className="text-meta text-muted-foreground">
          {s.memberCount} 位成员{s.visibility === "private" ? " · 私密空间" : s.visibility === "secret" ? " · 秘密空间" : ""}
          {s.isMember ? " · 已加入" : ""}
        </Text>
      </View>
      {s.lock && <LockScreen space={s} />}
      {s.canView && !s.isMember && (
        <RestrictedAction
          title="你还没有加入这个空间"
          reason={s.type === "chat" ? "加入后才能看到聊天和发消息。" : "可以先看看，加入后才能发帖和评论。"}
          blocked={s.type === "chat" ? "发消息" : "发帖"}
          action={{ label: "加入空间", onPress: () => join.mutate({ spaceId }), disabled: join.isPending }}
        />
      )}
      {s.canPost && s.isMember && isPostSpace && process.env.EXPO_OS !== "android" && (
        <Button label="写帖子" icon="square.and.pencil" variant="outline" onPress={compose} />
      )}
      {s.levelLock && s.isMember && (isPostSpace || s.type === "events") && (
        <RestrictedAction
          title={`${levelUnlockText(s.levelLock.requiredLevel)}发帖`}
          reason={`你现在是第 ${s.levelLock.level} 级。成员给你的帖子和评论点赞可以升级；在这里可以先看帖和评论。`}
          blocked="发帖"
          action={{ label: "看看怎么升级", onPress: () => router.push("/leaderboard") }}
        />
      )}
      {s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock && <Text className="text-sm text-muted-foreground">这是公告空间，只有管理员和版主发帖，你可以在帖子下评论。</Text>}
      {canView && isPostSpace && !!topics.data?.items.length && (
        <ChipRow>
          <Chip label="全部" selected={!topicId} onPress={() => setTopicId(undefined)} />
          {topics.data.items.map((t) => (
            <Chip key={t.id} label={t.name} selected={topicId === t.id} onPress={() => setTopicId(t.id)} />
          ))}
        </ChipRow>
      )}
      {canView && isPostSpace && canChooseSort && (
        <ChipRow>
          {SORTS.map((v) => (
            <Chip key={v} label={POST_SORTS[v]} selected={currentSort === v} onPress={() => setSort(v)} />
          ))}
        </ChipRow>
      )}
      {canView && s.type === "events" && (
        <EventsList
          spaceId={s.id}
          tab={eventTab}
          onTab={setEventTab}
          header={s.canPost && s.isMember ? <Button variant="outline" icon="plus" label="新建活动" onPress={() => router.push({ pathname: "/events/new", params: { spaceId } })} /> : undefined}
        />
      )}
      {canView && s.type === "chat" && s.isMember && <SkeletonRows count={2} />}
    </View>
  );
  return (
    <>
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: s.name }} />
      <FlatList
        className="flex-1 bg-background"
        contentContainerClassName={process.env.EXPO_OS === "android" ? "gap-4 p-4 pb-24" : "gap-4 p-4 pb-12"}
        data={canView && isPostSpace ? (posts.data?.items ?? []) : []}
        keyExtractor={(p) => p.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={space.isRefetching || paging.refreshing}
        onRefresh={() => (space.refetch(), paging.onRefresh())}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ListHeaderComponent={header}
        ListEmptyComponent={
          canView && isPostSpace ? (
            <ListState
              query={posts}
              empty={<EmptyState title="这里还没有帖子" description={s.canPost && s.isMember ? "写下第一篇，大家的讨论从这里开始。" : "有新帖子时会出现在这里。"} />}
            />
          ) : null
        }
        renderItem={({ item }) => <PostCard post={item} />}
      />
      {/* Android: 写帖子 is the screen's floating action button. */}
      {s.canPost && s.isMember && isPostSpace && <Fab icon="square.and.pencil" label="写帖子" onPress={compose} />}
    </>
  );
}

/**
 * Lock screen of a private space for non-members: one way forward — ask to join (or the request's state), or
 * contact an admin when the space takes no requests.
 */
function LockScreen({ space }: { space: SpaceDetail }) {
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const [applying, setApplying] = useState(false);
  const invalidate = () => queryClient.invalidateQueries();
  const ask = useMutation(orpc.spaces.requestJoin.mutationOptions({
    onSuccess: () => {
      if (ios) {
        haptics.success();
        setApplying(false);
        setMessage("");
      }
      return invalidate();
    },
  }));
  const withdraw = useMutation(orpc.spaces.withdrawJoinRequest.mutationOptions({ onSuccess: invalidate }));
  const lock = space.lock!;
  const request = lock.request;
  const admins = lock.contacts.map((c) => c.displayName).join("、") || "管理员";
  if (lock.joinMode === "contact_admin") {
    return <RestrictedAction title={`${space.name}是私密空间`} reason={`这个空间不接受申请。请联系 ${admins} 把你加进来。`} blocked="查看内容" />;
  }
  if (request?.status === "pending") {
    return (
      <RestrictedAction
        title="申请已提交"
        reason={`你在 ${day(request.createdAt)} 申请了加入，${admins} 处理后结果会发到通知。`}
        blocked="申请中"
        action={{ label: "撤回申请", onPress: () => withdraw.mutate({ spaceId: space.id }), disabled: withdraw.isPending }}
      />
    );
  }
  const waitUntil = request?.status === "rejected" ? request.reapplyAfter : null;
  if (request?.status === "rejected" && (!waitUntil || waitUntil > new Date())) {
    return (
      <RestrictedAction
        title="上次申请未通过"
        reason={`${request.reviewNote ? `管理员说明：${request.reviewNote}。` : ""}${waitUntil ? `${day(waitUntil)} 之后可以再次申请。` : "不能再次申请。"}`}
        blocked="申请加入"
      />
    );
  }
  if (ios) {
    return (
      <>
        <RestrictedAction title={`${space.name}是私密空间`} reason="加入后才能看到讨论。管理员会看到你的申请理由。">
          <Capsule prominent label="申请加入" onPress={() => { ask.reset(); setApplying(true); }} />
        </RestrictedAction>
        <FormSheet
          open={applying}
          title="申请加入"
          submit={{ label: "发送", disabled: ask.isPending, onPress: () => ask.mutate({ spaceId: space.id, message: message || undefined }) }}
          onClose={() => setApplying(false)}
        >
          <Field label="申请理由（可选）" multiline maxLength={1000} placeholder="想对管理员说的话（可选）" value={message} onChangeText={setMessage} error={ask.error?.message} />
        </FormSheet>
      </>
    );
  }
  return (
    <RestrictedAction
      title={`${space.name}是私密空间`}
      reason="加入后才能看到讨论。管理员会看到你的申请理由。"
      blocked="查看内容"
      action={{ label: "申请加入", onPress: () => ask.mutate({ spaceId: space.id, message: message || undefined }), disabled: ask.isPending }}
    >
      <Field multiline maxLength={1000} placeholder="想对管理员说的话（可选）" value={message} onChangeText={setMessage} className="min-h-16" />
      {ask.error && <Text className="text-sm text-destructive">{ask.error.message}</Text>}
    </RestrictedAction>
  );
}
