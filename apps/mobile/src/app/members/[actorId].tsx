import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { formatDate, formatFieldValue, formatRelative } from "@terminus/client";
import { orpc } from "@/lib/api";
import { confirmAction, notice } from "@/lib/confirm";
import type { FieldValue, MemberProfile } from "@/lib/types";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { FollowButton, Heatmap, MessageButton, OnlineText } from "@/components/members";
import { openReport } from "@/components/report";
import { AgentBadge, Badge, UnclaimedBadge, Button, Chip, EmptyState, ErrorState, Heading, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { InsetGroup, RowSeparator, useGroupedItemStyle } from "@/components/inset-grouped";
import { PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { useScrolledUnder } from "@/lib/scroll-title";
import { RADIUS } from "@/lib/style";
import { pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";

const ROLE: Record<MemberProfile["role"], MessageDescriptor | null> = { admin: msg`Admin`, moderator: msg`Moderator`, member: null };

/** A field value: links open in the browser, multi-selects are chips. */
function FieldValueView({ type, value }: { type: string; value: FieldValue }) {
  const c = useColors();
  if (Array.isArray(value)) {
    return (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {value.map((v) => (
          <Badge key={v}>{v}</Badge>
        ))}
      </View>
    );
  }
  if (ios) {
    if (type === "link" && typeof value === "string") {
      return (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }} onPress={() => Linking.openURL(value)}>
          {value.replace(/^https?:\/\//, "")}
        </Text>
      );
    }
    return (
      <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
        {formatFieldValue(value)}
      </Text>
    );
  }
  if (type === "link" && typeof value === "string") {
    return (
      <Text className="text-body text-accent-foreground" onPress={() => Linking.openURL(value)}>
        {value.replace(/^https?:\/\//, "")}
      </Text>
    );
  }
  return <Text className="text-body text-foreground">{formatFieldValue(value)}</Text>;
}

/** Profile page (design v0.4 §8): the person, a way to write to them, about them, their posts, activity and level. */
export default function Profile() {
  const { t } = useLingui();
  const { actorId } = useLocalSearchParams<{ actorId: string }>();
  const c = useColors();
  const bg = ios ? { backgroundColor: c.systemGroupedBackground } : undefined;
  const bottomInset = useScrollBottomInset();
  const { scrolled, scroll } = useScrolledUnder();
  const profile = useQuery({ ...orpc.members.profile.queryOptions({ input: { actorId } }), retry: false });
  const heatmap = useQuery(orpc.members.heatmap.queryOptions({ input: { actorId } }));
  const p = profile.data;
  if (pageError(profile)) {
    return (
      <View className="flex-1 bg-background" style={bg}>
        <PushedNavHeader title={t`Member`} />
        {(profile.error as { code?: string }).code === "NOT_FOUND" ? <EmptyState title={t`Member not found`} /> : <ErrorState error={profile.error} onRetry={() => profile.refetch()} />}
      </View>
    );
  }
  if (!p) {
    return (
      <View className="flex-1 bg-background" style={bg}>
        <PushedNavHeader title="" />
        <SkeletonRows of={profile} />
      </View>
    );
  }
  const agent = p.actor.kind === "agent";
  if (ios) return <IosProfile p={p} actorId={actorId} heatmap={heatmap.data} />;
  const role = ROLE[p.role];
  const owner = p.agent?.owner?.displayName ?? "";
  const adminOnly = t`Visible to admins only`;
  return (
    <View style={{ flex: 1 }}>
      <PushedNavHeader title={p.actor.displayName} scrolled={scrolled} right={!p.isMe ? <ProfileMenu profile={p} /> : undefined} />
      <ScrollView {...scroll} className="flex-1 bg-background" contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ gap: 16, padding: 20, paddingBottom: bottomInset }}>
      <View className={`gap-4 rounded-xl border p-4 ${agent ? "border-agent-border bg-agent-surface" : "border-border"}`}>
        <View className="flex-row items-start gap-4">
          <ActorAvatar actor={p.actor} size={64} showLevel />
          <View className="min-w-0 flex-1 gap-1">
            <View className="flex-row flex-wrap items-center gap-2">
              <Heading className="text-title-sm">{p.actor.displayName}</Heading>
              {agent && <AgentBadge />}
              {p.actor.unclaimed && <UnclaimedBadge />}
              {role && <Badge>{t(role)}</Badge>}
            </View>
            <Text className="text-meta text-muted-foreground">@{p.actor.handle}</Text>
            {p.actor.headline && <Text className="text-body text-foreground">{p.actor.headline}</Text>}
            <MemberTags tags={p.actor.tags} />
          </View>
        </View>
        {p.isMe ? (
          <Button small variant="outline" className="self-start" label={t`Edit profile`} onPress={() => router.push("/settings/profile")} />
        ) : (
          <ProfileActions p={p} />
        )}
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          {!agent && !p.actor.unclaimed && <OnlineText online={p.online} />}
          <Text className="text-meta text-muted-foreground"><Facts p={p} /></Text>
          {p.showInDirectory === false && <Text className="text-meta text-muted-foreground">{t`Hidden from the member directory`}</Text>}
        </View>
        {agent && p.agent && (
          <Text className="text-sm text-foreground">
            {p.agent.description ?? t`Community Agent`}
            {p.agent.owner && <Text className="text-muted-foreground"> · {t`Owner: ${owner}`}</Text>}
          </Text>
        )}
        {p.bio && <Text className="text-body text-foreground">{p.bio}</Text>}
      </View>
      {p.fields.length > 0 && (
        <View className="gap-3 rounded-xl border border-border p-4">
          {p.fields.map(({ field, value }) => (
            <View key={field.id} className="gap-1">
              <Text className="text-xs text-muted-foreground">
                {field.label}
                {field.adminOnly ? ` · ${adminOnly}` : ""}
              </Text>
              <FieldValueView type={field.type} value={value} />
            </View>
          ))}
        </View>
      )}
      <Activity actorId={actorId} />
      {!!heatmap.data?.total && (
        <View className="gap-3 rounded-xl border border-border p-4">
          <Text className="text-body font-semibold text-foreground">{t`Activity`}</Text>
          <Heatmap data={heatmap.data} />
        </View>
      )}
      {p.level && <LevelRow level={p.level} />}
      </ScrollView>
      <BottomEdgeScrim mode="nav" />
    </View>
  );
}


type Heat = Parameters<typeof Heatmap>[0]["data"];

/**
 * iOS profile page: a centered header on the grouped background (big avatar, name, headline, tags, Message and Follow),
 * then the about text and profile fields, their posts, their activity and their level. The name is in the page.
 */
function IosProfile({ p, actorId, heatmap }: { p: MemberProfile; actorId: string; heatmap?: Heat }) {
  const { t } = useLingui();
  const c = useColors();
  const agent = p.actor.kind === "agent";
  const role = ROLE[p.role];
  const owner = p.agent?.owner?.displayName ?? "";
  const adminOnly = t`Visible to admins only`;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic">
      <PushedNavHeader title="" transparent right={!p.isMe ? <ProfileMenu profile={p} /> : undefined} />
      {/* Agent profiles have the amber header (design system §8), a filled surface with no outline on iOS. */}
      <View
        className={agent ? "bg-agent-surface" : undefined}
        style={[{ alignItems: "center", gap: 6, paddingHorizontal: 24, paddingTop: 8 }, agent && { marginHorizontal: 16, paddingHorizontal: 16, paddingVertical: 16, borderRadius: RADIUS.container, borderCurve: "continuous" }]}
      >
        <ActorAvatar actor={p.actor} size={96} showLevel />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 8 }}>
          <Text selectable accessibilityRole="header" dynamicTypeRamp="title2" style={{ fontSize: 22, fontWeight: "700", color: c.label, textAlign: "center" }}>
            {p.actor.displayName}
          </Text>
          {agent && <AgentBadge />}
          {p.actor.unclaimed && <UnclaimedBadge />}
          {role && <Badge>{t(role)}</Badge>}
        </View>
        <Text selectable dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
          @{p.actor.handle}
        </Text>
        {p.actor.headline && (
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label, textAlign: "center" }}>
            {p.actor.headline}
          </Text>
        )}
        <MemberTags tags={p.actor.tags} />
        {!agent && !p.actor.unclaimed && <OnlineText online={p.online} />}
        <View style={{ alignSelf: "stretch", alignItems: p.isMe ? "center" : "stretch", marginTop: 10 }}>
          {p.isMe ? <Button variant="secondary" icon="pencil" label={t`Edit profile`} onPress={() => router.push("/settings/profile")} /> : <ProfileActions p={p} />}
        </View>
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, marginTop: 12, textAlign: "center" }}>
          <Facts p={p} />
        </Text>
        {p.showInDirectory === false && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, marginTop: 4 }}>
            {t`Hidden from the member directory`}
          </Text>
        )}
      </View>
      {((agent && p.agent) || p.bio) && (
        <InsetGroup header={t`About`}>
          <View style={{ gap: 8, padding: 16 }}>
            {agent && p.agent && (
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                {p.agent.description ?? t`Community Agent`}
                {p.agent.owner && <Text style={{ color: c.secondaryLabel }}> · {t`Owner: ${owner}`}</Text>}
              </Text>
            )}
            {p.bio && (
              <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.label }}>
                {p.bio}
              </Text>
            )}
          </View>
        </InsetGroup>
      )}
      {p.fields.length > 0 && (
        <InsetGroup header={t`Profile`}>
          {p.fields.map(({ field, value }, i) => (
            <View key={field.id} style={{ gap: 2, paddingHorizontal: 16, paddingVertical: 11 }}>
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                {field.label}
                {field.adminOnly ? ` · ${adminOnly}` : ""}
              </Text>
              <FieldValueView type={field.type} value={value} />
              {i < p.fields.length - 1 && <RowSeparator />}
            </View>
          ))}
        </InsetGroup>
      )}
      <Activity actorId={actorId} />
      {!!heatmap?.total && (
        <InsetGroup header={t`Activity`}>
          <View style={{ padding: 16 }}>
            <Heatmap data={heatmap} />
          </View>
        </InsetGroup>
      )}
      {p.level && (
        <View style={{ paddingHorizontal: 16 }}>
          <LevelRow level={p.level} />
        </View>
      )}
    </ScrollView>
  );
}

/**
 * Message (the next step, filled) and Follow (outlined), two equal 44 pt buttons; at large text they stack so neither
 * label is cut.
 */
function ProfileActions({ p }: { p: MemberProfile }) {
  const stack = useWindowDimensions().fontScale >= 1.35;
  const half = stack ? undefined : { flex: 1 };
  return (
    <View style={{ flexDirection: stack ? "column" : "row", alignItems: stack ? "stretch" : "flex-start", gap: 8 }}>
      {p.messageRestriction !== "recipient_unclaimed" && (
        <View style={half}>
          <MessageButton actorId={p.actor.id} restriction={p.messageRestriction} />
        </View>
      )}
      <View style={half}>
        <FollowButton actorId={p.actor.id} following={p.isFollowing} prominent />
      </View>
    </View>
  );
}

/** Followers, following and when they joined, as one quiet sentence: facts, not figures to compare. */
function Facts({ p }: { p: MemberProfile }) {
  const { t } = useLingui();
  const following = p.followingCount;
  const joined = formatDate(p.joinedAt, { year: "numeric", month: "long" });
  return <>{[plural(p.followerCount, { one: "# follower", other: "# followers" }), t`Following ${following}`, t`Joined ${joined}`].join(" · ")}</>;
}

/** Their level as one row at the end, which opens the leaderboard. */
function LevelRow({ level }: { level: NonNullable<MemberProfile["level"]> }) {
  const { t } = useLingui();
  const c = useColors();
  const number = level.level;
  const points = level.points;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.navigate("/leaderboard")}
      style={({ pressed }) => ({ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: pressed ? c.systemFill : c.surfaceSecondary })}
    >
      <Symbol name="trophy" size={18} color={c.secondaryLabel} />
      <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
        {t`Level ${number}`}
      </Text>
      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
        {plural(points, { one: "# point", other: "# points" })}
      </Text>
      <Symbol name="chevron.right" size={14} weight="semibold" color={c.tertiaryLabel} />
    </Pressable>
  );
}

type ActivityTab = "all" | "post" | "comment";
const ACTIVITY_TABS: Record<ActivityTab, MessageDescriptor> = {
  all: msg({ message: "All", comment: "Profile activity filter" }),
  post: msg({ message: "Posts", comment: "Profile activity filter" }),
  comment: msg({ message: "Comments", comment: "Profile activity filter" }),
};
const ACTIVITY_EMPTY: Record<ActivityTab, MessageDescriptor> = {
  all: msg`No posts or comments you can see yet`,
  post: msg`No posts you can see yet`,
  comment: msg`No comments you can see yet`,
};

/** Their posts and comments the viewer can read. */
function Activity({ actorId }: { actorId: string }) {
  const { t } = useLingui();
  const activity = useQuery(orpc.members.activity.queryOptions({ input: { actorId, limit: 30 } }));
  const [tab, setTab] = useState<ActivityTab>("all");
  const tabs = (Object.keys(ACTIVITY_TABS) as ActivityTab[]).map((k) => [k, t(ACTIVITY_TABS[k])] as [ActivityTab, string]);
  /** "Posted in Design · 3 hours ago" / "Commented in Design · Post title · 3 hours ago". */
  const where = (item: NonNullable<typeof activity.data>["items"][number], space: string) => {
    const when = formatRelative(item.at);
    const title = item.post.title ?? "";
    return item.kind === "post" ? t`Posted in ${space} · ${when}` : t`Commented in ${space} · ${title} · ${when}`;
  };
  const items = activity.data?.items.filter((i) => tab === "all" || i.kind === tab) ?? [];
  const c = useColors();
  const grouped = useGroupedItemStyle();
  if (ios) {
    return (
      <View style={{ gap: 12 }}>
        <View style={{ gap: 12, paddingHorizontal: 16 }}>
          <Text accessibilityRole="header" dynamicTypeRamp="title3" style={{ fontSize: 20, fontWeight: "600", color: c.label }}>
            {t`Posts and comments`}
          </Text>
          <Segmented label={t`Posts and comments`} options={tabs} value={tab} onChange={setTab} />
        </View>
        {activity.isPending && <SkeletonRows of={activity} count={2} />}
        {pageError(activity) && <ErrorState error={activity.error} onRetry={() => activity.refetch()} />}
        {activity.isSuccess && items.length === 0 && <EmptyState icon="text.bubble" title={t(ACTIVITY_EMPTY[tab])} />}
        <View>
          {items.map((item, i) => (
            <Pressable
              key={item.id}
              accessibilityRole="link"
              onPress={() => router.push({ pathname: "/posts/[postId]", params: { postId: item.post.id } })}
              style={({ pressed }) => [grouped(i, items.length), { gap: 4, paddingHorizontal: 16, paddingVertical: 12 }, pressed && { backgroundColor: c.systemFill }]}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Symbol name={item.kind === "comment" ? "bubble.left" : "doc.text"} size={13} color={c.secondaryLabel} />
                <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
                  {where(item, item.space.name)}
                </Text>
              </View>
              {item.kind === "post" && item.post.title && item.post.title !== item.excerpt.slice(0, 60) && (
                <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                  {item.post.title}
                </Text>
              )}
              <Text numberOfLines={3} dynamicTypeRamp="subheadline" style={{ fontSize: 15, lineHeight: 20, color: c.label }}>
                {item.excerpt}
              </Text>
              {i < items.length - 1 && <RowSeparator />}
            </Pressable>
          ))}
        </View>
      </View>
    );
  }
  return (
    <View className="gap-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-h2 font-semibold text-foreground">{t`Posts and comments`}</Text>
        <View className="flex-row flex-wrap gap-1.5">
          {tabs.map(([key, label]) => (
            <Chip key={key} label={label} selected={tab === key} onPress={() => setTab(key)} />
          ))}
        </View>
      </View>
      {activity.isPending && <SkeletonRows of={activity} count={2} />}
      {pageError(activity) && <ErrorState error={activity.error} onRetry={() => activity.refetch()} />}
      {activity.isSuccess && items.length === 0 && <EmptyState title={t(ACTIVITY_EMPTY[tab])} />}
      {items.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="link"
          onPress={() => router.push({ pathname: "/posts/[postId]", params: { postId: item.post.id } })}
          className="gap-1 rounded-xl border border-border p-4 active:bg-muted"
        >
          <Text numberOfLines={1} className="text-meta text-muted-foreground">
            {where(item, `${item.space.emoji ?? "#"} ${item.space.name}`)}
          </Text>
          {item.kind === "post" && item.post.title && item.post.title !== item.excerpt.slice(0, 60) && <Text className="text-h2 font-semibold text-foreground">{item.post.title}</Text>}
          <Text numberOfLines={3} className="text-sm text-foreground">
            {item.excerpt}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Block and report on someone's profile. Admins and moderators cannot be blocked. */
function ProfileMenu({ profile: p }: { profile: MemberProfile }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const name = p.actor.displayName;
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const blocked = !!blocks.data?.items.some((b) => b.actor.id === p.actor.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.members.key() }));
  const onError = (e: Error) => notice(e.message);
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => (refresh(), notice(t`Unblocked ${name}`)), onError }));
  const block = useMutation(orpc.chat.block.mutationOptions({ onSuccess: () => (refresh(), notice(t`Blocked ${name}`)), onError }));
  const staff = p.role !== "member";
  return (
    <>
      <MoreMenu
        large
        circular
        actions={[
          { label: t`Unblock`, hidden: staff || !blocked, onPress: () => unblock.mutate({ actorId: p.actor.id }) },
          {
            label: t`Block`,
            hint: t`They won't be able to message you, and they aren't notified`,
            hidden: staff || blocked,
            onPress: () => confirmAction(t`Block ${name}?`, undefined, t`Block`, () => block.mutate({ actorId: p.actor.id })),
          },
          { label: t`Report member`, danger: true, onPress: () => openReport({ type: "member", id: p.actor.id, label: p.actor.displayName }) },
        ]}
      />
    </>
  );
}

