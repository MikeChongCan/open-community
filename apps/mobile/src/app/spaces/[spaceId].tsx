import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, Pressable, Text, useWindowDimensions, View } from "react-native";
import { avatarFill, flatPages, formatDate, formatList, pageOptions, POST_SORTS } from "@terminus/client";
import { joinSentences } from "@terminus/i18n";
import { client, orpc } from "@/lib/api";
import { commerce, useSpaceOffers } from "@/lib/commerce";
import { useColors } from "@/lib/colors";
import { notice } from "@/lib/confirm";
import { usePagedList } from "@/lib/paging";
import { haptics } from "@/lib/haptics";
import { shareLink } from "@/lib/share";
import type { SpaceDetail } from "@/lib/types";
import { PRESSED_OPACITY } from "@/lib/style";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { AndroidActionPill, Hairline, HeaderCircleButton, MIN_TARGET, PillRow, PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { MenuChip } from "@/components/menu-chip";
import { MoreMenu } from "@/components/more-menu";
import { Fab } from "@/components/fab";
import { PostFab } from "@/components/post-fab";
import { EventsList, type EventTab } from "@/components/events";
import { ListFooter } from "@/components/list-footer";
import { PostCard } from "@/components/post-card";
import { Capsule } from "@/components/screen-controls";
import { Chip, EmptyState, ErrorState, Field, FormSheet, ListState, RestrictedAction, SkeletonRows } from "@/components/ui";
import { pageError } from "@/lib/screen-state";
const ios = process.env.EXPO_OS === "ios";
type Sort = SpaceDetail["postSettings"]["defaultSort"];
const SORTS: Sort[] = ["latest", "popular", "activity", "likes", "oldest"];
const day = (d: Date) => formatDate(d, { month: "long", day: "numeric" });

/**
 * A space (design v0.4): description and members, then by type: a post feed with topics and sorts, the chat
 * (opens the conversation), or its events. Private spaces show the lock screen with "Ask to join"; spaces the member
 * can read but has not joined say so above a "Join space" button.
 */
export default function Space() {
  const { t } = useLingui();
  const c = useColors();
  const large = useWindowDimensions().fontScale >= 1.6;
  const { spaceId } = useLocalSearchParams<{ spaceId: string }>();
  const queryClient = useQueryClient();
  const [scrolled, setScrolled] = useState(false);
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
  }, [spaceId, s?.canView, queryClient]);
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
  const canCreateEvent = !!(canView && s?.type === "events" && s.canPost && s.isMember);
  const bottomInset = useScrollBottomInset({ fab: true });

  if (pageError(space)) {
    const err = space.error;
    const code = err && typeof err === "object" && "code" in err ? err.code : undefined;
    return (
      <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
        <PushedNavHeader title={t`Space`} />
        {code === "NOT_FOUND" || code === "FORBIDDEN" ? <EmptyState icon="questionmark.folder" title={t`Space not found`} description={t`It may have been deleted, or you don't have permission to see it.`} /> : <ErrorState error={space.error} onRetry={() => space.refetch()} />}
      </View>
    );
  }
  if (!s) {
    return (
      <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
        <PushedNavHeader title="" />
        <View style={{ paddingHorizontal: 20 }}>
          <SkeletonRows of={space} />
        </View>
      </View>
    );
  }
  if (s.type === "course") return <Redirect href={{ pathname: "/courses/[courseId]", params: { courseId: s.id } }} />;
  const canChooseSort = s.postSettings.membersCanChooseSort || s.canModerate;
  const currentSort = posts.data?.sort ?? sort ?? s.postSettings.defaultSort;
  const canWritePost = s.canPost && s.isMember && isPostSpace;
  const compose = () => router.push({ pathname: "/compose", params: { spaceId } });
  const memberLine = [
    plural(s.memberCount, { one: "# member", other: "# members" }),
    s.visibility === "private" ? t`Private space` : s.visibility === "secret" ? t`Secret space` : "",
    s.isMember ? t({ message: "Joined", context: "space membership status" }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const notJoined = {
    title: t`You haven't joined this space yet`,
    reason: s.type === "chat" ? t`Join to see the chat and send messages.` : t`Have a look around. Join to post and comment.`,
    blocked: s.type === "chat" ? t`Send messages` : t({ message: "Post", context: "verb" }),
    action: { label: t`Join space`, onPress: () => join.mutate({ spaceId }), disabled: join.isPending },
  };
  const requiredLevel = s.levelLock?.requiredLevel ?? 0;
  const myLevel = s.levelLock?.level ?? 0;
  const levelLocked = {
    title: t`Posting unlocks at level ${requiredLevel}`,
    reason: t`You're at level ${myLevel}. Likes on your posts and comments help you level up. You can still read posts and comments here.`,
    blocked: t({ message: "Post", context: "verb" }),
    action: { label: t`See how to level up`, onPress: () => router.navigate("/leaderboard") },
  };
  const announcement = t`This is an announcement space. Only admins and moderators post here, but you can comment on posts.`;
  const noPosts = t`No posts here yet`;
  const noPostsHint = canWritePost || (s.canPost && s.isMember) ? t`Write the first one and get the conversation started.` : t`New posts will show up here.`;

  const topicItems = topics.data?.items ?? [];
  const hasTopics = canView && isPostSpace && topicItems.length > 0;
  const hasSort = canView && isPostSpace && canChooseSort;
  const spaceSubtitle = s.description ? `${memberLine} · ${s.description}` : memberLine;
  const chipTopPad = Math.max(0, 12 - Math.floor((MIN_TARGET - 32) / 2));
  const chipBottomPad = Math.max(0, 16 - Math.floor((MIN_TARGET - 32) / 2));

  const spaceHeader = (
    <View style={{ backgroundColor: c.systemBackground, paddingTop: hasTopics || hasSort ? chipTopPad : 12 }}>
      {/* What the space is for, under its name; a tap shows all of it. */}
      <Pressable
        accessibilityRole={s.description ? "button" : "text"}
        disabled={!s.description}
        onPress={() => notice(s.description!)}
        style={({ pressed }) => ({ paddingHorizontal: 20, paddingBottom: 12, gap: 2, opacity: pressed ? PRESSED_OPACITY : 1 })}
      >
        {!!s.description && (
          <Text numberOfLines={large ? 6 : 2} allowFontScaling style={{ fontSize: 15, lineHeight: 20, color: c.label }}>
            {s.description}
          </Text>
        )}
        <Text allowFontScaling style={{ fontSize: 13, color: c.secondaryLabel }}>
          {plural(s.memberCount, { one: "# member", other: "# members" })}
        </Text>
      </Pressable>
      {(s.lock || (s.canView && !s.isMember) || (s.levelLock && s.isMember && (isPostSpace || s.type === "events")) || (s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock)) && (
        <View style={{ gap: 12, paddingHorizontal: 20, paddingBottom: 12 }}>
          {s.lock && <LockScreen space={s} />}
          {s.canView && !s.isMember && <RestrictedAction {...notJoined} />}
          {s.levelLock && s.isMember && (isPostSpace || s.type === "events") && <RestrictedAction {...levelLocked} />}
          {s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock && (
            <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, color: c.secondaryLabel }}>
              {announcement}
            </Text>
          )}
        </View>
      )}
      {/* Single filter row starting 12 pt below the nav bar: "Latest ⌄" menu chip first, then outlined topic chips, 16 pt before the list. */}
      {(hasTopics || hasSort) && (
        <View style={{ paddingBottom: chipBottomPad }}>
          <PillRow>
            {hasSort && (
              <MenuChip
                title={t`Sort`}
                options={SORTS.map((v) => [v, POST_SORTS[v]] as const)}
                value={currentSort}
                onChange={setSort}
              />
            )}
            {hasTopics && (
              <>
                <Chip label={t({ message: "All", comment: "All topics" })} selected={!topicId} onPress={() => setTopicId(undefined)} />
                {topicItems.map((topic) => (
                  <Chip key={topic.id} label={topic.name} selected={topicId === topic.id} onPress={() => setTopicId(topic.id)} />
                ))}
              </>
            )}
          </PillRow>
        </View>
      )}
      {canView && s.type === "events" && (
        <EventsList spaceId={s.id} tab={eventTab} onTab={setEventTab} />
      )}
      {canView && s.type === "chat" && s.isMember && (
        <View style={{ paddingHorizontal: 20 }}>
          <SkeletonRows of={room} count={2} />
        </View>
      )}
    </View>
  );

  const spaceMenu = (
    <MoreMenu
      large
      circular
      actions={[
        {
          label: memberLine,
          hint: s.description ?? undefined,
          icon: "info.circle",
          onPress: () => notice(spaceSubtitle),
        },
        { label: t`Share`, icon: "square.and.arrow.up", onPress: () => void shareLink(`/spaces/${s.id}`, s.name) },
        { label: t`Join space`, icon: "person.badge.plus", hidden: !s.canView || s.isMember, onPress: () => join.mutate({ spaceId }) },
        { label: t`Community rules`, icon: "checkmark.shield", onPress: () => router.push("/rules") },
      ]}
    />
  );

  const createAction = canWritePost ? (
    <HeaderCircleButton prominent icon="plus" iconSize={process.env.EXPO_OS === "android" ? 24 : 20} weight="semibold" label={t`Write a post`} onPress={compose} />
  ) : canCreateEvent ? (
    <HeaderCircleButton prominent icon="plus" iconSize={process.env.EXPO_OS === "android" ? 24 : 20} weight="semibold" label={t`New event`} onPress={() => router.push({ pathname: "/events/new", params: { spaceId } })} />
  ) : null;

  // iOS: "+" (the next step here) sits beside ••• in the bar, so nothing floats over the posts. Android's main action
  // is the floating button; the web has no such button, so "+" stays in its pill.
  const rightAction = ios ? (
    <>
      {createAction}
      {spaceMenu}
    </>
  ) : process.env.EXPO_OS === "web" ? (
    <AndroidActionPill first={createAction} second={spaceMenu} />
  ) : (
    spaceMenu
  );

  return (
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
      <PushedNavHeader title={s.name} titleDotColor={avatarFill(s.name)} centerTitle right={rightAction} scrolled={scrolled} />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 24)}
        scrollEventThrottle={32}
        data={canView && isPostSpace ? (posts.data?.items ?? []) : []}
        keyExtractor={(p) => p.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={space.isRefetching || paging.refreshing}
        onRefresh={() => (space.refetch(), paging.onRefresh())}
        ItemSeparatorComponent={() => <Hairline />}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ListHeaderComponent={spaceHeader}
        ListEmptyComponent={
          canView && isPostSpace ? (
            <ListState
              posts
              query={posts}
              empty={
                <EmptyState
                  icon="text.bubble"
                  title={noPosts}
                  description={noPostsHint}
                  action={canWritePost ? { label: t`Write a post`, onPress: compose } : undefined}
                />
              }
            />
          ) : undefined
        }
        renderItem={({ item }) => <PostCard post={item} variant="space" />}
      />
      {canWritePost ? (
        <PostFab compact={scrolled} spaceId={spaceId} />
      ) : canCreateEvent ? (
        <Fab icon="calendar.badge.plus" label={scrolled ? undefined : t`New event`} accessibilityLabel={t`New event`} onPress={() => router.push({ pathname: "/events/new", params: { spaceId } })} />
      ) : null}
      <BottomEdgeScrim mode="nav" />
    </View>
  );
}

/**
 * Lock screen of a private space for non-members: groups that open it (commerce-stripe, when installed), then one way
 * forward — ask to join (or the request's state), or contact an admin when the space takes no requests.
 */
function LockScreen({ space }: { space: SpaceDetail }) {
  return (
    <>
      <SpaceOffers spaceId={space.id} />
      <JoinRequest space={space} />
    </>
  );
}

/**
 * Listed groups that open this space: a free one can be joined here (not a purchase); paid ones are only named, with
 * a neutral note (App Store 3.1.1/3.1.3: no price, buy button or link).
 */
function SpaceOffers({ spaceId }: { spaceId: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const offers = useSpaceOffers(spaceId, true).filter((g) => !g.access.member);
  const join = useMutation({
    mutationFn: (accessGroupId: string) => commerce.joinGroup({ accessGroupId }),
    onSuccess: () => {
      haptics.success();
      return queryClient.invalidateQueries();
    },
    onError: (e) => notice(e.message),
  });
  const free = offers.find((g) => g.mode === "free");
  const paid = offers.filter((g) => g.mode !== "free" && g.purchasable);
  if (free) {
    const group = free.name;
    const title = t`Join ${group} for free`;
    const reason = free.subtitle ?? t`Members of ${group} can open this space. Joining is free and opens it right away.`;
    const label = t({ message: "Join free", comment: "Button: join a free access group, which opens its spaces" });
    if (ios) {
      return (
        <RestrictedAction title={title} reason={reason}>
          <Capsule prominent label={label} disabled={join.isPending} onPress={() => join.mutate(free.accessGroupId)} />
        </RestrictedAction>
      );
    }
    return <RestrictedAction title={title} reason={reason} action={{ label, onPress: () => join.mutate(free.accessGroupId), disabled: join.isPending }} />;
  }
  if (!paid.length) return null;
  const groups = formatList(paid.map((g) => g.name));
  return <RestrictedAction title={t`Part of ${groups}`} reason={t`This space is part of ${groups}. It can be activated on the web.`} />;
}

/** Asking to join a private space (or the request's state), or contacting an admin when it takes no requests. */
function JoinRequest({ space }: { space: SpaceDetail }) {
  const { t, i18n } = useLingui();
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
  const admins = lock.contacts.map((c) => c.displayName).join(t({ message: ", ", context: "list separator", comment: "Between items of a list, e.g. the options picked in a multi-select field" })) || t`an admin`;
  const name = space.name;
  const isPrivate = t`${name} is a private space`;
  const joinReason = t`Join to see the discussion. The admins will see why you want to join.`;
  const messagePlaceholder = t`A message for the admins (optional)`;
  if (lock.joinMode === "contact_admin") {
    return <RestrictedAction title={isPrivate} reason={t`This space doesn't take requests. Ask ${admins} to add you.`} blocked={t`View content`} />;
  }
  if (request?.status === "pending") {
    const asked = day(request.createdAt);
    return (
      <RestrictedAction
        title={t`Request sent`}
        reason={t`You asked to join on ${asked}. You'll get a notification once ${admins} has handled it.`}
        blocked={t`Request pending`}
        action={{ label: t`Withdraw request`, onPress: () => withdraw.mutate({ spaceId: space.id }), disabled: withdraw.isPending }}
      />
    );
  }
  const waitUntil = request?.status === "rejected" ? request.reapplyAfter : null;
  if (request?.status === "rejected" && (!waitUntil || waitUntil > new Date())) {
    const note = request.reviewNote;
    const after = waitUntil ? day(waitUntil) : null;
    return (
      <RestrictedAction
        title={t`Your last request wasn't approved`}
        reason={joinSentences(i18n.locale, [note ? t`Note from the admin: ${note}` : "", after ? t`You can ask again after ${after}.` : t`You can't ask again.`])}
        blocked={t`Ask to join`}
      />
    );
  }
  if (ios) {
    return (
      <>
        <RestrictedAction title={isPrivate} reason={joinReason}>
          <Capsule prominent label={t`Ask to join`} onPress={() => { ask.reset(); setApplying(true); }} />
        </RestrictedAction>
        <FormSheet
          open={applying}
          title={t`Ask to join`}
          submit={{ label: t`Send`, disabled: ask.isPending, onPress: () => ask.mutate({ spaceId: space.id, message: message || undefined }) }}
          onClose={() => setApplying(false)}
        >
          <Field label={t`Why you want to join (optional)`} multiline maxLength={1000} placeholder={messagePlaceholder} value={message} onChangeText={setMessage} error={ask.error?.message} />
        </FormSheet>
      </>
    );
  }
  return (
    <RestrictedAction
      title={isPrivate}
      reason={joinReason}
      blocked={t`View content`}
      action={{ label: t`Ask to join`, onPress: () => ask.mutate({ spaceId: space.id, message: message || undefined }), disabled: ask.isPending }}
    >
      <Field multiline maxLength={1000} placeholder={messagePlaceholder} value={message} onChangeText={setMessage} className="min-h-16" />
      {ask.error && <Text className="text-sm text-destructive">{ask.error.message}</Text>}
    </RestrictedAction>
  );
}
