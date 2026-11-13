import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { formatFieldValue, formatRelative } from "@terminus/client";
import { orpc } from "@/lib/api";
import { confirmAction, notice } from "@/lib/confirm";
import type { FieldValue, MemberProfile } from "@/lib/types";
import { ActorAvatar, MemberTags } from "@/components/actor";
import { FollowButton, Heatmap, LevelProgress, MessageButton, OnlineText } from "@/components/members";
import { openReport } from "@/components/report";
import { AgentBadge, UnclaimedBadge, Button, Chip, EmptyState, ErrorState, Heading, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { InsetGroup, RowSeparator, useGroupedItemStyle } from "@/components/inset-grouped";
import { Capsule, Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

const ROLE = { admin: "管理员", moderator: "版主", member: null } as const;

/** A field value: links open in the browser, multi-selects are chips. */
function FieldValueView({ type, value }: { type: string; value: FieldValue }) {
  const c = useColors();
  if (ios) {
    if (type === "link" && typeof value === "string") {
      return (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }} onPress={() => Linking.openURL(value)}>
          {value.replace(/^https?:\/\//, "")}
        </Text>
      );
    }
    if (Array.isArray(value)) {
      return (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {value.map((v) => (
            <View key={v} style={{ borderRadius: 8, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.label }}>
                {v}
              </Text>
            </View>
          ))}
        </View>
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
  if (Array.isArray(value)) {
    return (
      <View className="flex-row flex-wrap gap-1">
        {value.map((v) => (
          <Text key={v} className="rounded-full border border-input px-2 py-0.5 text-xs text-foreground">
            {v}
          </Text>
        ))}
      </View>
    );
  }
  return <Text className="text-body text-foreground">{formatFieldValue(value)}</Text>;
}

/** 资料页 (design v0.4 §8): avatar, tags, follow and message, level, fields, activity heatmap and posts. */
export default function Profile() {
  const { actorId } = useLocalSearchParams<{ actorId: string }>();
  const c = useColors();
  const bg = ios ? { backgroundColor: c.systemGroupedBackground } : undefined;
  const profile = useQuery({ ...orpc.members.profile.queryOptions({ input: { actorId } }), retry: false });
  const heatmap = useQuery(orpc.members.heatmap.queryOptions({ input: { actorId } }));
  const p = profile.data;
  if (profile.error) {
    return (
      <View className="flex-1 bg-background" style={bg}>
        <Stack.Screen options={{ headerShown: true, title: "成员" }} />
        {(profile.error as { code?: string }).code === "NOT_FOUND" ? <EmptyState title="找不到这位成员" /> : <ErrorState error={profile.error} onRetry={() => profile.refetch()} />}
      </View>
    );
  }
  if (!p) {
    return (
      <View className="flex-1 bg-background" style={bg}>
        <Stack.Screen options={{ headerShown: true, title: "" }} />
        <SkeletonRows />
      </View>
    );
  }
  const agent = p.actor.kind === "agent";
  if (ios) return <IosProfile p={p} actorId={actorId} heatmap={heatmap.data} />;
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-4 p-4 pb-12">
      <Stack.Screen options={{ headerShown: true, title: p.actor.displayName, headerRight: () => (!p.isMe ? <ProfileMenu profile={p} /> : null) }} />
      <View className={`gap-4 rounded-2xl border p-4 ${agent ? "border-agent-border bg-agent-surface" : "border-border"}`}>
        <View className="flex-row items-start gap-4">
          <ActorAvatar actor={p.actor} size={64} />
          <View className="min-w-0 flex-1 gap-1">
            <View className="flex-row flex-wrap items-center gap-2">
              <Heading className="text-title-sm">{p.actor.displayName}</Heading>
              {agent && (
                <View className="rounded-sm border border-agent-border bg-agent-surface px-1.5">
                  <Text className="text-xs font-medium text-agent">Agent</Text>
                </View>
              )}
              {p.actor.unclaimed && <UnclaimedBadge />}
              {ROLE[p.role] && <Text className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{ROLE[p.role]}</Text>}
            </View>
            <Text className="text-meta text-muted-foreground">@{p.actor.handle}</Text>
            {p.actor.headline && <Text className="text-body text-foreground">{p.actor.headline}</Text>}
            <MemberTags tags={p.actor.tags} />
          </View>
        </View>
        {p.isMe ? (
          <Button small variant="outline" className="self-start" label="编辑资料" onPress={() => router.push("/settings/profile")} />
        ) : (
          <View className="flex-row flex-wrap items-start gap-2">
            <FollowButton actorId={p.actor.id} following={p.isFollowing} />
            <MessageButton actorId={p.actor.id} restriction={p.messageRestriction} />
          </View>
        )}
        <View className="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          {!agent && !p.actor.unclaimed && <OnlineText online={p.online} />}
          <Text className="text-meta text-muted-foreground">{p.joinedAt.toLocaleDateString("zh-CN", { year: "numeric", month: "long" })} 加入</Text>
          <Text className="text-meta text-muted-foreground">
            {p.followerCount} 关注者 · 关注了 {p.followingCount} 人
          </Text>
          {p.showInDirectory === false && <Text className="text-meta text-muted-foreground">不在成员目录中显示</Text>}
        </View>
        {p.level && (
          <Pressable accessibilityRole="link" onPress={() => router.push("/leaderboard")}>
            <LevelProgress level={p.level.level} points={p.level.points} />
          </Pressable>
        )}
        {agent && p.agent && (
          <Text className="text-sm text-foreground">
            {p.agent.description ?? "社区 Agent"}
            {p.agent.owner && <Text className="text-muted-foreground"> · 负责人 {p.agent.owner.displayName}</Text>}
          </Text>
        )}
        {p.bio && <Text className="text-body text-foreground">{p.bio}</Text>}
      </View>
      {p.fields.length > 0 && (
        <View className="gap-3 rounded-2xl border border-border p-4">
          {p.fields.map(({ field, value }) => (
            <View key={field.id} className="gap-1">
              <Text className="text-xs text-muted-foreground">
                {field.label}
                {field.adminOnly ? " · 仅管理员可见" : ""}
              </Text>
              <FieldValueView type={field.type} value={value} />
            </View>
          ))}
        </View>
      )}
      {heatmap.data && (
        <View className="gap-3 rounded-2xl border border-border p-4">
          <Text className="text-body font-semibold text-foreground">活跃度</Text>
          <Heatmap data={heatmap.data} />
        </View>
      )}
      <Activity actorId={actorId} />
    </ScrollView>
  );
}


type Heat = Parameters<typeof Heatmap>[0]["data"];

/** A number over its label, as in the profile headers of the system apps. */
function Stat({ value, label }: { value: string | number; label: string }) {
  const c = useColors();
  return (
    <View style={{ alignItems: "center", minWidth: 72 }}>
      <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
        {value}
      </Text>
      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
        {label}
      </Text>
    </View>
  );
}

/**
 * iOS 资料页: a centered header on the grouped background (big avatar, name, @handle, capsules, counts), then inset
 * groups for the level, the about text, profile fields, activity and posts. The name is in the page, not the bar.
 */
function IosProfile({ p, actorId, heatmap }: { p: MemberProfile; actorId: string; heatmap?: Heat }) {
  const c = useColors();
  const agent = p.actor.kind === "agent";
  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ headerShown: true, title: "", headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerRight: () => (!p.isMe ? <ProfileMenu profile={p} /> : null) }} />
      <View style={{ alignItems: "center", gap: 6, paddingHorizontal: 24, paddingTop: 8 }}>
        <ActorAvatar actor={p.actor} size={96} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 8 }}>
          <Text selectable accessibilityRole="header" dynamicTypeRamp="title2" style={{ fontSize: 22, fontWeight: "700", color: c.label, textAlign: "center" }}>
            {p.actor.displayName}
          </Text>
          {agent && <AgentBadge />}
          {p.actor.unclaimed && <UnclaimedBadge />}
          {ROLE[p.role] && (
            <View style={{ borderRadius: 5, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, paddingHorizontal: 5 }}>
              <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, fontWeight: "500", color: c.secondaryLabel }}>
                {ROLE[p.role]}
              </Text>
            </View>
          )}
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
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "flex-start", gap: 10, marginTop: 10 }}>
          {p.isMe ? (
            <CapsuleEdit />
          ) : (
            <>
              <FollowButton actorId={p.actor.id} following={p.isFollowing} />
              <MessageButton actorId={p.actor.id} restriction={p.messageRestriction} />
            </>
          )}
        </View>
        <View style={{ flexDirection: "row", justifyContent: "center", gap: 8, marginTop: 12 }}>
          <Stat value={p.followerCount} label="关注者" />
          <Stat value={p.followingCount} label="关注了" />
          <Stat value={p.joinedAt.toLocaleDateString("zh-CN", { year: "numeric", month: "numeric" })} label="加入" />
        </View>
        {p.showInDirectory === false && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, marginTop: 4 }}>
            不在成员目录中显示
          </Text>
        )}
      </View>
      {p.level && (
        <InsetGroup header="等级">
          <Pressable accessibilityRole="link" onPress={() => router.push("/leaderboard")} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, padding: 16, backgroundColor: pressed ? c.systemFill : undefined })}>
            <View style={{ flex: 1 }}>
              <LevelProgress level={p.level.level} points={p.level.points} />
            </View>
            <Symbol name="chevron.right" size={14} weight="semibold" color={c.tertiaryLabel} />
          </Pressable>
        </InsetGroup>
      )}
      {((agent && p.agent) || p.bio) && (
        <InsetGroup header="简介">
          <View style={{ gap: 8, padding: 16 }}>
            {agent && p.agent && (
              <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                {p.agent.description ?? "社区 Agent"}
                {p.agent.owner && <Text style={{ color: c.secondaryLabel }}> · 负责人 {p.agent.owner.displayName}</Text>}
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
        <InsetGroup header="资料">
          {p.fields.map(({ field, value }, i) => (
            <View key={field.id} style={{ gap: 2, paddingHorizontal: 16, paddingVertical: 11 }}>
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                {field.label}
                {field.adminOnly ? " · 仅管理员可见" : ""}
              </Text>
              <FieldValueView type={field.type} value={value} />
              {i < p.fields.length - 1 && <RowSeparator />}
            </View>
          ))}
        </InsetGroup>
      )}
      {heatmap && (
        <InsetGroup header="活跃度">
          <View style={{ padding: 16 }}>
            <Heatmap data={heatmap} />
          </View>
        </InsetGroup>
      )}
      <Activity actorId={actorId} />
    </ScrollView>
  );
}

/** 编辑资料 on my own profile: the grey capsule. */
function CapsuleEdit() {
  return <Capsule small icon="pencil" label="编辑资料" onPress={() => router.push("/settings/profile")} />;
}

const ACTIVITY_TABS = { all: "全部", post: "帖子", comment: "评论" } as const;

/** Their posts and comments the viewer can read. */
function Activity({ actorId }: { actorId: string }) {
  const activity = useQuery(orpc.members.activity.queryOptions({ input: { actorId, limit: 30 } }));
  const [tab, setTab] = useState<keyof typeof ACTIVITY_TABS>("all");
  const items = activity.data?.items.filter((i) => tab === "all" || i.kind === tab) ?? [];
  const c = useColors();
  const grouped = useGroupedItemStyle();
  if (ios) {
    return (
      <View style={{ gap: 12 }}>
        <View style={{ gap: 12, paddingHorizontal: 16 }}>
          <Text accessibilityRole="header" dynamicTypeRamp="title3" style={{ fontSize: 20, fontWeight: "600", color: c.label }}>
            动态
          </Text>
          <Segmented label="动态" options={Object.entries(ACTIVITY_TABS) as [keyof typeof ACTIVITY_TABS, string][]} value={tab} onChange={setTab} />
        </View>
        {activity.isPending && <SkeletonRows count={2} />}
        {activity.error && <ErrorState error={activity.error} onRetry={() => activity.refetch()} />}
        {activity.isSuccess && items.length === 0 && <EmptyState icon="text.bubble" title={`还没有你能看到的${tab === "all" ? "帖子或评论" : ACTIVITY_TABS[tab]}`} />}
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
                  {item.kind === "post" ? "发布于" : "评论了"} {item.space.name}
                  {item.kind === "comment" ? ` · ${item.post.title}` : ""} · {formatRelative(item.at)}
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
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-h2 font-semibold text-foreground">动态</Text>
        <View className="flex-row gap-1.5">
          {(Object.keys(ACTIVITY_TABS) as (keyof typeof ACTIVITY_TABS)[]).map((t) => (
            <Chip key={t} label={ACTIVITY_TABS[t]} selected={tab === t} onPress={() => setTab(t)} />
          ))}
        </View>
      </View>
      {activity.isPending && <SkeletonRows count={2} />}
      {activity.error && <ErrorState error={activity.error} onRetry={() => activity.refetch()} />}
      {activity.isSuccess && items.length === 0 && <EmptyState title={`还没有你能看到的${tab === "all" ? "帖子或评论" : ACTIVITY_TABS[tab]}`} />}
      {items.map((item) => (
        <Pressable
          key={item.id}
          accessibilityRole="link"
          onPress={() => router.push({ pathname: "/posts/[postId]", params: { postId: item.post.id } })}
          className="gap-1 rounded-2xl border border-border p-4 active:bg-muted"
        >
          <Text numberOfLines={1} className="text-meta text-muted-foreground">
            {item.kind === "post" ? "发布于" : "评论了"} {item.space.emoji ?? "#"} {item.space.name}
            {item.kind === "comment" ? ` · ${item.post.title}` : ""} · {formatRelative(item.at)}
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

/** 屏蔽 and 举报 on someone's profile. Admins and moderators cannot be blocked. */
function ProfileMenu({ profile: p }: { profile: MemberProfile }) {
  const queryClient = useQueryClient();
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const blocked = !!blocks.data?.items.some((b) => b.actor.id === p.actor.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.members.key() }));
  const onError = (e: Error) => notice(e.message);
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => (refresh(), notice(`已取消屏蔽 ${p.actor.displayName}`)), onError }));
  const block = useMutation(orpc.chat.block.mutationOptions({ onSuccess: () => (refresh(), notice(`已屏蔽 ${p.actor.displayName}`)), onError }));
  const staff = p.role !== "member";
  return (
    <>
      <MoreMenu
        large
        actions={[
          { label: "取消屏蔽", hidden: staff || !blocked, onPress: () => unblock.mutate({ actorId: p.actor.id }) },
          {
            label: "屏蔽",
            hint: "对方不能再私信你，也不会收到提示",
            hidden: staff || blocked,
            onPress: () => confirmAction(`屏蔽 ${p.actor.displayName}？`, undefined, "屏蔽", () => block.mutate({ actorId: p.actor.id })),
          },
          { label: "举报成员", danger: true, onPress: () => openReport({ type: "member", id: p.actor.id, label: p.actor.displayName }) },
        ]}
      />
    </>
  );
}

