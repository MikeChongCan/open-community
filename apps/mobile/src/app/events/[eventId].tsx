import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { orpc, webUrl } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { shareLink } from "@/lib/share";
import { ActorAvatar } from "@/components/actor";
import { FloatingBar, useFloatingBarInset } from "@/components/floating-bar";
import { Comments } from "@/components/comments";
import { EventCover, placeText } from "@/components/events";
import { eventTimeLines } from "@/lib/event-time";
import { addToCalendar } from "@/lib/calendar";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { RichText } from "@/components/rich-text";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, Heading, Notice, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { useSavedToggle } from "@/components/saved-hooks";
import { LiveEntry } from "@/components/live-entry";

const ios = process.env.EXPO_OS === "ios";

/** An event: time in my time zone, place, hosts, who is going, description, discussion, and the RSVP bar (design: 活动报名底栏). */
export default function EventDetail() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const barInset = useFloatingBarInset();
  const queryClient = useQueryClient();
  const event = useQuery({ ...orpc.events.get.queryOptions({ input: { eventId } }), retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.events.key() });
  const rsvp = useMutation(
    orpc.events.rsvp.mutationOptions({
      onSuccess: (_, v) => {
        if (v.status === "going") haptics.success();
        return refresh();
      },
      onError: (e) => (haptics.error(), notice(e.message)),
    }),
  );
  const cancel = useMutation(
    orpc.events.delete.mutationOptions({
      onSuccess: async () => {
        await refresh();
        notice("活动已取消，报名的人会收到通知");
        router.back();
      },
      onError: (e) => notice(e.message),
    }),
  );
  const me = useQuery(orpc.me.get.queryOptions());
  const e = event.data;
  const bookmark = useSavedToggle("event", eventId, !!e?.bookmarked);
  if (event.isError) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "活动" }} />
        <EmptyState icon="calendar.badge.exclamationmark" title="活动不存在或已取消" description="可能已被主持人取消，或者你没有查看它所在空间的权限。" action={{ label: "看看其他活动", onPress: () => router.replace("/events") }} />
      </View>
    );
  }
  if (!e) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "活动" }} />
        <SkeletonRows />
      </View>
    );
  }
  const times = eventTimeLines(e.startsAt, e.endsAt, me.data);
  const mine = e.viewer.rsvp;
  const gate = e.rsvpGate;
  const locationLast = e.ended && !e.recordingUrl;
  const placeLabel = e.location.type === "online" ? (e.location.urlHidden ? "线上（报名后可见链接）" : "线上") : placeText(e.location);
  const header = (
    <Stack.Screen
      options={{
        ...groupedHeader,
        headerShown: true,
        title: e.spaceName,
        headerRight: () => (
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Pressable accessibilityRole="button" accessibilityLabel={bookmark.saved ? "取消收藏" : "收藏"} accessibilityState={{ selected: bookmark.saved }} hitSlop={8} onPress={bookmark.toggle} className="size-11 items-center justify-center">
              <Symbol name={bookmark.saved ? "bookmark.fill" : "bookmark"} size={20} color={bookmark.saved ? c.tint : c.secondaryLabel} />
            </Pressable>
            <MoreMenu
              large
              actions={[
                { label: "分享", onPress: () => shareLink(`/events/${e.id}`, e.title) },
                { label: "在网页版编辑", hint: "时间、名额、重复和提醒", hidden: !e.viewer.canManage, onPress: () => Linking.openURL(`${webUrl}/events/${e.id}`) },
                {
                  label: "取消活动",
                  danger: true,
                  hidden: !e.viewer.canManage,
                  onPress: () => confirmAction("取消这个活动？", "报名和候补的人会收到通知。", "取消活动", () => cancel.mutate({ eventId, scope: "this" })),
                },
              ]}
            />
          </View>
        ),
      }}
    />
  );
  const counts = (
    <>
      {e.goingCount} 人报名{e.capacity !== null ? (e.full ? " · 已满" : ` · 剩余 ${e.capacity - e.goingCount} 个名额`) : ""}
      {e.waitlistCount ? ` · ${e.waitlistCount} 人候补` : ""}
    </>
  );

  if (ios) {
    const icon = (name: string, color = c.tint) => (
      <View style={{ width: 28, alignItems: "center" }}>
        <Symbol name={name} size={20} color={color} />
      </View>
    );
    return (
      <View style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}>
        {header}
        <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ gap: 24, paddingTop: 8, paddingBottom: 32 + barInset }}>
          {e.status !== "published" && (
            <View style={{ paddingHorizontal: 16 }}>
              <Notice tone="accent">{e.status === "draft" ? "草稿：只有主持人和管理员能看到。" : e.status === "scheduled" ? "已安排定时发布。" : "等待审核。"}</Notice>
            </View>
          )}
          {e.coverUrl && (
            <View style={{ paddingHorizontal: 16 }}>
              <EventCover url={e.coverUrl} radius={14} />
            </View>
          )}
          <View style={{ gap: 6, paddingHorizontal: 20 }}>
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.systemRed, fontVariant: ["tabular-nums"] }}>
              {times.community ? `你的时间 · ${times.mine}` : times.mine}
            </Text>
            {times.community && (
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                社区时间（{times.communityZone}）· {times.community}
              </Text>
            )}
            <Text selectable accessibilityRole="header" dynamicTypeRamp="title1" style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: c.label }}>
              {e.title}
            </Text>
          </View>
          <InsetGroup>
            {e.location.url ? (
              <Cell
                leading={icon("link")}
                inset={56}
                onPress={() => Linking.openURL(e.location.url!)}
                title={
                  <Text numberOfLines={1} dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
                    {e.location.url}
                  </Text>
                }
                separator={!locationLast}
              />
            ) : (
              <Cell leading={icon("mappin.and.ellipse")} inset={56} title={placeLabel} separator={!locationLast} />
            )}
            {e.ended && e.recordingUrl && <Cell leading={icon("play.circle")} inset={56} title="看回放" chevron separator={false} onPress={() => Linking.openURL(e.recordingUrl!)} />}
            {!e.ended && <Cell leading={icon("calendar.badge.plus")} inset={56} title="添加到日历" subtitle={e.calendarPath ? "用“日历”订阅这场活动" : undefined} chevron separator={!!e.calendarPath} onPress={() => void addToCalendar(e)} />}
            {!e.ended && !!e.calendarPath && <Cell leading={icon("calendar")} inset={56} title="加入 Google 日历" chevron separator={false} onPress={() => Linking.openURL(e.googleCalendarUrl)} />}
          </InsetGroup>
          {e.status === "published" && <LiveEntry eventId={e.id} grouped />}
          {e.hosts.length > 0 && (
            <InsetGroup title="主持">
              {e.hosts.map((h, i) => (
                <Cell
                  key={h.id}
                  leading={<ActorAvatar actor={h} size={32} showLevel={false} />}
                  inset={60}
                  title={h.displayName}
                  chevron
                  separator={i < e.hosts.length - 1}
                  onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: h.id } })}
                />
              ))}
            </InsetGroup>
          )}
          <InsetGroup title={<Text style={{ fontVariant: ["tabular-nums"] }}>{counts}</Text>}>
            {e.attendeesPreview.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 16 }}>
                {e.attendeesPreview.map((a) => (
                  <ActorAvatar key={a.id} actor={a} size={32} showLevel={false} />
                ))}
              </View>
            ) : (
              <Cell title="还没有人报名" muted separator={false} />
            )}
          </InsetGroup>
          {!!e.post.bodyText && (
            <InsetGroup title="介绍">
              <View style={{ padding: 16 }}>
                <RichText doc={e.post.body} selectable />
              </View>
            </InsetGroup>
          )}
          {e.status === "published" && (
            <View style={{ paddingHorizontal: 16 }}>
              <Comments postId={e.post.id} disabled={(e.post.commentsClosed || e.post.commentsHidden) && !e.post.canModerate} />
            </View>
          )}
        </ScrollView>
        <FloatingBar>
          {gate ? (
            <>
              <Symbol name="lock.fill" size={15} color={c.secondaryLabel} />
              <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.secondaryLabel }}>
                {gate.reason}
              </Text>
            </>
          ) : mine === "going" || mine === "waitlist" ? (
            <>
              <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                {mine === "going" && <Symbol name="checkmark.circle.fill" size={18} color={c.systemGreen} />}
                <Text dynamicTypeRamp="subheadline" style={{ flexShrink: 1, fontSize: 15, fontWeight: mine === "going" ? "600" : "400", color: mine === "going" ? c.label : c.secondaryLabel }}>
                  {mine === "going" ? "你已报名" : "候补中，有空位会自动转正"}
                </Text>
              </View>
              <Capsule label={mine === "going" ? "取消报名" : "退出候补"} disabled={rsvp.isPending} onPress={() => rsvp.mutate({ eventId, status: "not_going" })} />
            </>
          ) : (
            <>
              <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.secondaryLabel }}>
                {e.full ? "已满，可以加入候补" : e.viewer.invited ? "你收到了邀请" : "要参加吗？"}
              </Text>
              <Capsule prominent label={e.full ? "加入候补" : "报名参加"} disabled={rsvp.isPending} onPress={() => rsvp.mutate({ eventId, status: "going" })} />
            </>
          )}
        </FloatingBar>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      {header}
      <ScrollView contentContainerClassName="gap-4 p-4 pb-8" contentContainerStyle={{ paddingBottom: 32 + barInset }}>
        {e.coverUrl && <EventCover url={e.coverUrl} radius={16} />}
        {e.status !== "published" && <Notice tone="accent">{e.status === "draft" ? "草稿：只有主持人和管理员能看到。" : e.status === "scheduled" ? "已安排定时发布。" : "等待审核。"}</Notice>}
        <View className="gap-2">
          <Text className="text-sm font-medium text-event">{times.community ? `你的时间 · ${times.mine}` : times.mine}</Text>
          {times.community && <Text className="text-xs text-muted-foreground">社区时间（{times.communityZone}）· {times.community}</Text>}
          <Heading>{e.title}</Heading>
          {e.location.url ? (
            <Pressable accessibilityRole="link" onPress={() => Linking.openURL(e.location.url!)} className="flex-row items-center gap-1.5">
              <Symbol name="link" size={15} color={c.tint} />
              <Text className="shrink text-sm text-primary">{e.location.url}</Text>
            </Pressable>
          ) : (
            <View className="flex-row items-center gap-1.5">
              <Symbol name="mappin" size={15} color={c.secondaryLabel} />
              <Text className="shrink text-sm text-muted-foreground">{placeLabel}</Text>
            </View>
          )}
          {e.ended && e.recordingUrl && <Button variant="outline" icon="play.fill" label="看回放" onPress={() => Linking.openURL(e.recordingUrl!)} />}
        </View>
        {e.status === "published" && <LiveEntry eventId={e.id} grouped={false} />}
        {e.hosts.length > 0 && (
          <View className="flex-row flex-wrap items-center gap-2">
            <Text className="text-sm text-muted-foreground">主持</Text>
            {e.hosts.map((h) => (
              <Pressable key={h.id} accessibilityRole="link" onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: h.id } })} className="flex-row items-center gap-1.5">
                <ActorAvatar actor={h} size={24} showLevel={false} />
                <Text className="text-sm text-foreground">{h.displayName}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <View className="gap-2">
          <Text className="text-sm text-muted-foreground">{counts}</Text>
          {e.attendeesPreview.length > 0 && (
            <View className="flex-row flex-wrap gap-1">
              {e.attendeesPreview.map((a) => (
                <ActorAvatar key={a.id} actor={a} size={28} showLevel={false} />
              ))}
            </View>
          )}
        </View>
        {!!e.post.bodyText && (
          <View className="rounded-2xl border border-border p-4">
            <RichText doc={e.post.body} />
          </View>
        )}
        {!e.ended && (
          <View className="flex-row flex-wrap gap-2">
            <Button variant="outline" icon="calendar.badge.plus" label="添加到日历" onPress={() => void addToCalendar(e)} />
            {!!e.calendarPath && <Button variant="ghost" icon="calendar" label="加入 Google 日历" onPress={() => Linking.openURL(e.googleCalendarUrl)} />}
          </View>
        )}
        {e.status === "published" && <Comments postId={e.post.id} disabled={(e.post.commentsClosed || e.post.commentsHidden) && !e.post.canModerate} />}
      </ScrollView>
      <FloatingBar>
        {gate ? (
          <>
            <Symbol name="lock.fill" size={14} color={c.secondaryLabel} />
            <Text className="flex-1 text-sm text-muted-foreground">{gate.reason}</Text>
          </>
        ) : mine === "going" || mine === "waitlist" ? (
          <>
            <View className="flex-1 flex-row items-center gap-1.5">
              {mine === "going" && <Symbol name="checkmark" size={16} color={c.systemGreen} />}
              <Text className={`shrink font-medium ${mine === "going" ? "text-success" : "text-muted-foreground"}`}>{mine === "going" ? "你已报名" : "候补中，有空位会自动转正"}</Text>
            </View>
            <Button variant="outline" label={mine === "going" ? "取消报名" : "退出候补"} disabled={rsvp.isPending} onPress={() => rsvp.mutate({ eventId, status: "not_going" })} />
          </>
        ) : (
          <>
            <Text className="flex-1 text-sm text-muted-foreground">{e.full ? "已满，可以加入候补" : e.viewer.invited ? "你收到了邀请" : "要参加吗？"}</Text>
            <Button label={e.full ? "加入候补" : "报名参加"} disabled={rsvp.isPending} onPress={() => rsvp.mutate({ eventId, status: "going" })} />
          </>
        )}
      </FloatingBar>
    </View>
  );
}
