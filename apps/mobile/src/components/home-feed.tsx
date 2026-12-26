import { plural } from "@lingui/core/macro";
import { MenuChip } from "@/components/menu-chip";
import { useHubScroll, useNameRowHidden } from "@/components/hub";
import { PostFab } from "@/components/post-fab";
import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { FlatList, type FlatListInstance, View } from "react-native";
import { FEED_SORTS as SORTS, useFirstPostMoment, type FeedSort, type HomeFeedProps } from "@/lib/home-feed";
import { usePushPermission } from "@/lib/push";
import { shareLink } from "@/lib/share";
import { HomeTop } from "@/components/home-next";
import { Hairline, useScrollBottomInset } from "@/components/community-hub";
import { ListFooter } from "@/components/list-footer";
import { useCanPost } from "@/components/posting-hooks";
import { PostCard } from "@/components/post-card";
import { useColors } from "@/lib/colors";
import { Button, EmptyState, FormSheet, ListState } from "@/components/ui";
/** Key moment 2 (design v0.4): right after the first post, who can see it and that we will say when someone replies. */
function FirstPostMoment() {
  const { t } = useLingui();
  const { first, close } = useFirstPostMoment();
  const push = usePushPermission();
  if (!first) return null;
  const spaceName = first.spaceName;
  return (
    <FormSheet
      open
      onClose={close}
      title={first.pendingReview ? t`Your first post was submitted` : t`Your first post is live`}
      description={
        first.pendingReview
          ? t`Once a moderator has reviewed it, members of ${spaceName} can see it. We'll tell you as soon as someone replies.`
          : plural(first.audience, {
              one: `# member of ${spaceName} can see it now. We'll tell you as soon as someone replies.`,
              other: `# members of ${spaceName} can see it now. We'll tell you as soon as someone replies.`,
            })
      }
    >
      <View className="flex-row flex-wrap justify-end gap-2">
        {push.status === "undetermined" ? (
          // The one moment to ask: we have just said we will tell them.
          <>
            <Button variant="ghost" label={t`Not now`} onPress={close} />
            <Button label={t`Tell me when someone replies`} onPress={() => void push.enable().finally(close)} />
          </>
        ) : (
          <>
            <Button variant="outline" label={t`Share with friends`} onPress={() => shareLink(`/posts/${first.postId}`)} />
            <Button
              label={t`View post`}
              onPress={() => {
                close();
                router.push({ pathname: "/posts/[postId]", params: { postId: first.postId } });
              }}
            />
          </>
        )}
      </View>
    </FormSheet>
  );
}

/** Home: flat edge-to-edge feed under the community large title and destination pill row. */
export function HomeFeed({ sort, setSort, saved, setSaved, feed, paging, spaceName }: HomeFeedProps) {
  const canPost = useCanPost();
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true, fab: true });
  const { ref, scroll } = useHubScroll<FlatListInstance>();
  const scrolled = useNameRowHidden("index");
  const shown: FeedSort | "saved" = saved ? "saved" : sort;
  const sorts = [...(Object.keys(SORTS) as FeedSort[]).map((value) => [value, SORTS[value]] as const), ["saved", t`Saved`] as const];
  const show = (value: FeedSort | "saved") => {
    setSaved(value === "saved");
    if (value !== "saved") setSort(value);
  };
  return (
    <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
      <FlatList
        ref={ref}
        {...scroll}
        contentInsetAdjustmentBehavior="automatic"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: bottomInset }}
        data={feed.data?.items ?? []}
        keyExtractor={(post) => post.id}
        onEndReached={paging.onEndReached}
        onEndReachedThreshold={paging.onEndReachedThreshold}
        refreshing={paging.refreshing}
        onRefresh={paging.onRefresh}
        ItemSeparatorComponent={() => <Hairline />}
        ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
        ListHeaderComponent={
          <View style={{ backgroundColor: c.systemBackground }}>
            <HomeTop saved={saved} sort={<MenuChip title={t`Sort feed`} options={sorts} value={shown} onChange={show} />} />
            {!saved && (
              <View style={{ paddingHorizontal: 20, gap: 12 }}>
                <FirstPostMoment />
              </View>
            )}
          </View>
        }
        ListEmptyComponent={
          <ListState
            posts
            query={feed}
            empty={
              saved ? (
                <EmptyState title={t`Nothing saved yet`} description={t`Choose Save in the More menu of a post, and it will show up here.`} action={{ label: t`Back to feed`, onPress: () => setSaved(false) }} />
              ) : (
                <EmptyState title={t`No posts in your feed yet`} description={t`Join spaces you're interested in, or write the first post. Everyone's activity will show up here.`} action={canPost ? { label: t`Write the first post`, onPress: () => router.push("/compose") } : undefined} />
              )
            }
          />
        }
        renderItem={({ item: post }) => <PostCard post={post} spaceName={spaceName(post.spaceId)} variant="feed" />}
      />
      <PostFab compact={scrolled} />
    </View>
  );
}
