import { plural } from "@lingui/core/macro";
import { MenuChip } from "@/components/menu-chip";
import { useHubScroll } from "@/components/hub";
import { PostSkeletons } from "@/components/ui";
import { useLingui } from "@lingui/react/macro";
import { Button as NativeButton } from "@expo/ui/swift-ui";
import { buttonBorderShape, buttonStyle, controlSize, disabled as buttonDisabled, fixedSize, labelStyle } from "@expo/ui/swift-ui/modifiers";
import { router } from "expo-router";
import type { ComponentProps } from "react";
import { FlatList, type FlatListInstance, Text, View } from "react-native";
import { Hairline, useScrollBottomInset } from "@/components/community-hub";
import { NativeFormSheet } from "@/components/native-sheets";
import { useCanPost } from "@/components/posting-hooks";
import { PostCard } from "@/components/post-card";
import { Symbol } from "@/components/symbol";
import { ListFooter } from "@/components/list-footer";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { FEED_SORTS, useFirstPostMoment, type FeedSort, type HomeFeedProps } from "@/lib/home-feed";
import { usePushPermission } from "@/lib/push";
import { shareLink } from "@/lib/share";
import { HomeTop } from "@/components/home-next";
import { InlineHost } from "@/components/inline-host";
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
    <InlineHost matchContents seedColor={prominent ? colors.tint : colors.label}>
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
    </InlineHost>
  );
}


function FirstPostMoment() {
  const colors = useColors();
  const { t } = useLingui();
  const { first, close, seen } = useFirstPostMoment();
  const push = usePushPermission();
  if (!first || !NativeFormSheet) return null;
  const spaceName = first.spaceName;
  return (
    <NativeFormSheet open onClose={close}>
      <View style={{ padding: 24, gap: 16, backgroundColor: colors.systemBackground }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <Text selectable dynamicTypeRamp="title2" style={{ flex: 1, fontSize: 22, fontWeight: "600", color: colors.label }}>
            {first.pendingReview ? t`Your first post was submitted` : t`Your first post is live`}
          </Text>
          <FeedButton label={t`Close`} systemImage="xmark" iconOnly disabled={seen.isPending} onPress={close} />
        </View>
        <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, color: colors.secondaryLabel }}>
          {first.pendingReview
            ? t`Once a moderator has reviewed it, members of ${spaceName} can see it. We'll tell you as soon as someone replies.`
            : plural(first.audience, {
                one: `# member of ${spaceName} can see it now. We'll tell you as soon as someone replies.`,
                other: `# members of ${spaceName} can see it now. We'll tell you as soon as someone replies.`,
              })}
        </Text>
        {seen.error && <Text selectable style={{ fontSize: 15, color: colors.destructive }}>{seen.error.message}</Text>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          {push.status === "undetermined" ? (
            // The one moment to ask: we have just said we will tell them.
            <>
              <FeedButton label={t`Not now`} disabled={seen.isPending} onPress={close} />
              <FeedButton label={t`Tell me when someone replies`} prominent onPress={() => void push.enable().finally(close)} />
            </>
          ) : (
            <>
              <FeedButton label={t`Share with friends`} systemImage="square.and.arrow.up" onPress={() => shareLink(`/posts/${first.postId}`)} />
              <FeedButton label={t`View post`} prominent disabled={seen.isPending} onPress={() => { close(); router.push({ pathname: "/posts/[postId]", params: { postId: first.postId } }); }} />
            </>
          )}
        </View>
      </View>
    </NativeFormSheet>
  );
}

function FeedEmpty({ feed, saved, setSaved }: HomeFeedProps) {
  const colors = useColors();
  const { t } = useLingui();
  const canPost = useCanPost();
  if (feed.isPending) return <PostSkeletons of={feed} />;
  return (
    <View style={{ paddingHorizontal: 24, paddingVertical: 48, alignItems: "center", gap: 12 }}>
      <Symbol name={feed.error ? "exclamationmark.triangle" : saved ? "bookmark" : "text.bubble"} size={40} color={colors.tertiaryLabel} />
      <Text selectable dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", textAlign: "center", color: colors.label }}>
        {feed.error ? t`Couldn't load this` : saved ? t`Nothing saved yet` : t`No posts in your feed yet`}
      </Text>
      <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, textAlign: "center", color: colors.secondaryLabel }}>
        {feed.error ? feed.error.message : saved
          ? t`Choose Save under a post or in the More menu, and it will show up here.`
          : t`Join spaces you're interested in, or write the first post. Everyone's activity will show up here.`}
      </Text>
      {(feed.error || saved || canPost) && <FeedButton
        label={feed.error ? t`Try again` : saved ? t`Back to feed` : t`Write the first post`}
        prominent
        onPress={() => { if (feed.error) void feed.refetch(); else if (saved) setSaved(false); else router.push("/compose"); }}
      />}
    </View>
  );
}

export function HomeFeed(props: HomeFeedProps) {
  const { sort, setSort, saved, setSaved, feed, paging, spaceName } = props;
  const colors = useColors();
  const { t } = useLingui();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { ref, scroll } = useHubScroll<FlatListInstance>();
  const shown: FeedSort | "saved" = saved ? "saved" : sort;
  const sorts = [...(Object.keys(FEED_SORTS) as FeedSort[]).map((value) => [value, FEED_SORTS[value]] as const), ["saved", t`Saved`] as const];
  const show = (value: FeedSort | "saved") => {
    setSaved(value === "saved");
    if (value !== "saved") setSort(value);
  };
  return (
    <FlatList
      ref={ref}
      {...scroll}
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: colors.systemBackground }}
      contentContainerStyle={{ paddingBottom: bottomInset }}
      data={feed.data?.items ?? []}
      keyExtractor={(post) => post.id}
      onEndReached={paging.onEndReached}
      onEndReachedThreshold={paging.onEndReachedThreshold}
      refreshing={paging.refreshing}
      onRefresh={paging.onRefresh}
      ListFooterComponent={<ListFooter loading={paging.loadingMore} failed={paging.loadMoreFailed} onRetry={paging.retryLoadMore} />}
      ItemSeparatorComponent={() => <Hairline />}
      ListHeaderComponent={
        <View style={{ backgroundColor: colors.systemBackground }}>
          <HomeTop saved={saved} sort={<MenuChip title={t`Sort feed`} options={sorts} value={shown} onChange={show} />} />
          {!saved && (
            <View style={{ paddingHorizontal: 20 }}>
              <FirstPostMoment />
            </View>
          )}
        </View>
      }
      ListEmptyComponent={<FeedEmpty {...props} />}
      renderItem={({ item: post }) => <PostCard post={post} spaceName={spaceName(post.spaceId)} variant="feed" />}
    />
  );
}
