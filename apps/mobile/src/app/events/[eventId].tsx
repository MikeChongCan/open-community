import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { orpc, webUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { useScrolledUnder } from "@/lib/scroll-title";
import { confirmAction, notice } from "@/lib/confirm";
import { shareLink } from "@/lib/share";
import { ActorAvatar } from "@/components/actor";
import { FloatingBar, useFloatingBarInset } from "@/components/floating-bar";
import { HeaderCircleButton, PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { RevealHighlight, useUnsentComment } from "@/components/comment-hooks";
import { CommentBar, Comments } from "@/components/comments";
import { DiscussionFrame, useDiscussion } from "@/components/discussion";
import { useRsvp } from "@/components/rsvp-hooks";
import { EventCover, MissingEvent, placeText, RsvpMark } from "@/components/events";
import { eventTimeLines } from "@/lib/event-time";
import { addToCalendar } from "@/lib/calendar";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { PictureLink } from "@/components/picture-link";
import { RichText } from "@/components/rich-text";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, ErrorState, Heading, Notice, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { useSavedToggle } from "@/components/saved-hooks";
import { LiveEntry } from "@/components/live-entry";
import { isGone, pageError } from "@/lib/screen-state";
import { RIPPLE } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";

/** An event: time in my time zone, place, hosts, who is going, description, discussion, and the RSVP bar (design: event RSVP bar). */
export default function EventDetail() {
  const { t } = useLingui();
  const c = useColors();
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  const barInset = useFloatingBarInset();
  const { scrolled, scroll: under } = useScrolledUnder();
  const bottomInset = useScrollBottomInset();
  const queryClient = useQueryClient();
  const event = useQuery({ ...orpc.events.get.queryOptions({ input: { eventId } }), retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.events.key() });
  const cancel = useMutation(
    orpc.events.delete.mutationOptions({
      onSuccess: async () => {
        await refresh();
        notice(t`Event canceled. People who signed up will be notified.`);
        router.back();
      },
      onError: (e) => notice(e.message),
    }),
  );
  const me = useQuery(orpc.me.get.queryOptions());
  const e = event.data;
  const bookmark = useSavedToggle("event", eventId, !!e?.bookmarked);
  const discussionId = e?.post.id ?? "";
  const { compose, inputRef, reply, reveal, scroll, section, writing, marked, onSent } = useDiscussion(discussionId);
  // Once here for something unsent, the field stays while its words are deleted and written again.
  const unsent = useUnsentComment(discussionId);
  const [resumed, setResumed] = useState(unsent);
  if (unsent && !resumed) setResumed(true);
  // A refused answer: the gate on this page says why once it is reloaded.
  const { join, leave } = useRsvp(e, (error) => {
    notice(error.message);
    void event.refetch();
  });
  const [barHeight, setBarHeight] = useState(0);
  const insets = useSafeAreaInsets();
  const failed = pageError(event);
  if (failed) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <PushedNavHeader title={t`Event`} />
        {isGone(failed) ? (
          <MissingEvent eventId={eventId}>
            <EmptyState
              icon="calendar.badge.exclamationmark"
              title={t`This event doesn't exist or was canceled`}
              description={t`A host may have canceled it, or you don't have access to the space it's in.`}
              action={{ label: t`See other events`, onPress: () => router.navigate("/events") }}
            />
          </MissingEvent>
        ) : (
          <ErrorState error={failed} onRetry={() => void event.refetch()} />
        )}
      </View>
    );
  }
  if (!e) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <PushedNavHeader title={t`Event`} />
        <SkeletonRows of={event} />
      </View>
    );
  }
  const times = eventTimeLines(e.startsAt, e.endsAt, me.data);
  const mine = e.viewer.rsvp;
  const gate = e.rsvpGate;
  const locationLast = e.ended && !e.recordingUrl;
  const placeLabel = e.location.type === "online" ? (e.location.urlHidden ? t`Online (link visible after you RSVP)` : t`Online`) : placeText(e.location);
  const myTime = times.mine;
  const communityTime = times.community;
  const zone = times.communityZone;
  const timeLine = communityTime ? t`Your time · ${myTime}` : myTime;
  const communityLine = t`Community time (${zone}) · ${communityTime}`;
  const statusNote = e.status === "draft" ? t`Draft: only hosts and admins can see it.` : e.status === "scheduled" ? t`Scheduled to publish.` : t`Waiting for review.`;
  const left = e.capacity !== null ? e.capacity - e.goingCount : 0;
  const counts = [
    plural(e.goingCount, { one: "# going", other: "# going" }),
    e.capacity !== null ? (e.full ? t`Full` : plural(left, { one: "# spot left", other: "# spots left" })) : null,
    e.waitlistCount ? plural(e.waitlistCount, { one: "# on the waitlist", other: "# on the waitlist" }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const mineText = mine === "going" ? t`You're going` : t`On the waitlist. You'll be moved in automatically when a spot opens.`;
  const leaveLabel = mine === "going" ? t`Cancel RSVP` : t`Leave waitlist`;
  const askText = e.full ? t`Full. You can join the waitlist.` : e.viewer.invited ? t`You're invited` : t`Want to go?`;
  const joinLabel = e.full ? t`Join waitlist` : t`RSVP`;
  const signedUp = mine === "going" || mine === "waitlist";
  const commentsOpen = e.status === "published" && !((e.post.commentsClosed || e.post.commentsHidden) && !e.post.canModerate);
  // The RSVP bar stays until you say yes (or want to write); then the comment field takes its place.
  const commentBar = commentsOpen && (signedUp || e.ended || writing || resumed);
  const answerBar = !commentBar && !(e.ended && !gate);
  const commentInset = (barHeight || 64 + Math.max(insets.bottom, 12)) + 16;
  const header = (
    <PushedNavHeader
      scrolled={scrolled}
      title={e.spaceName}
      right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <HeaderCircleButton
            icon={bookmark.saved ? "bookmark.fill" : "bookmark"}
            iconSize={18}
            label={bookmark.saved ? t`Remove from saved` : t`Save`}
            tintColor={bookmark.saved ? c.tint : undefined}
            onPress={bookmark.toggle}
          />
          <MoreMenu
            large
            circular
            actions={[
              { label: t`Share`, onPress: () => shareLink(`/events/${e.id}`, e.title) },
              { label: t`Edit on the web`, hint: t`Time, capacity, repeats and reminders`, hidden: !e.viewer.canManage, onPress: () => Linking.openURL(`${webUrl}/events/${e.id}`) },
              {
                label: t`Cancel event`,
                danger: true,
                hidden: !e.viewer.canManage,
                onPress: () =>
                  confirmAction(t`Cancel this event?`, t`People who signed up or are on the waitlist will be notified.`, t`Cancel event`, () => cancel.mutate({ eventId, scope: "this" })),
              },
            ]}
          />
        </View>
      }
    />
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
        <ScrollView
          {...scroll}
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ gap: 24, paddingTop: 8, paddingBottom: commentBar ? commentInset : 32 + barInset }}
        >
          {e.status !== "published" && (
            <View style={{ paddingHorizontal: 16 }}>
              <Notice tone="accent">{statusNote}</Notice>
            </View>
          )}
          {e.coverUrl && (
            <View style={{ paddingHorizontal: 16 }}>
              <PictureLink src={e.coverUrl} label={e.title}>
                <EventCover url={e.coverUrl} />
              </PictureLink>
            </View>
          )}
          <View style={{ gap: 6, paddingHorizontal: 20 }}>
            <Text selectable accessibilityRole="header" dynamicTypeRamp="title1" style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: c.label }}>
              {e.title}
            </Text>
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "500", color: c.label, fontVariant: ["tabular-nums"] }}>
              {timeLine}
            </Text>
            {communityTime && (
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                {communityLine}
              </Text>
            )}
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
                separator={!locationLast || (commentBar && !e.ended)}
              />
            ) : (
              <Cell leading={icon("mappin.and.ellipse")} inset={56} title={placeLabel} separator={!locationLast || (commentBar && !e.ended)} />
            )}
            {e.ended && e.recordingUrl && <Cell leading={icon("play.circle")} inset={56} title={t`Watch the recording`} chevron separator={false} onPress={() => Linking.openURL(e.recordingUrl!)} />}
            {!e.ended && signedUp && commentBar && (
              <Cell
                leading={<RsvpMark rsvp={mine} />}
                inset={56}
                title={mineText}
                separator={mine === "going"}
                trailing={<MoreMenu label={leaveLabel} actions={[{ label: mine === "going" ? t`Can't go` : leaveLabel, danger: true, onPress: leave }]} />}
              />
            )}
            {!e.ended && !signedUp && commentBar && !gate && (
              <Cell leading={icon("calendar")} inset={56} title={askText} separator={false} trailing={<Capsule prominent label={joinLabel} onPress={join} />} />
            )}
            {!e.ended && mine === "going" && <Cell leading={icon("calendar.badge.plus")} inset={56} title={t`Add to calendar`} chevron separator={false} onPress={() => void addToCalendar(e)} />}
          </InsetGroup>
          {e.status === "published" && <LiveEntry eventId={e.id} grouped />}
          <InsetGroup title={<Text style={{ fontVariant: ["tabular-nums"] }}>{counts}</Text>}>
            {e.attendeesPreview.length > 0 ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 16 }}>
                {e.attendeesPreview.map((a) => (
                  <ActorAvatar key={a.id} actor={a} size={32} />
                ))}
              </View>
            ) : (
              <Cell title={t`No one has signed up yet`} muted separator={false} />
            )}
          </InsetGroup>
          {e.hosts.length > 0 && (
            <InsetGroup title={t`Hosts`}>
              {e.hosts.map((h, i) => (
                <Cell
                  key={h.id}
                  leading={<ActorAvatar actor={h} size={32} />}
                  inset={60}
                  title={h.displayName}
                  chevron
                  separator={i < e.hosts.length - 1}
                  onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: h.id } })}
                />
              ))}
            </InsetGroup>
          )}
          {!!e.post.bodyText && (
            <InsetGroup title={t`Details`}>
              <View style={{ padding: 16 }}>
                <RichText doc={e.post.body} selectable />
              </View>
            </InsetGroup>
          )}
          {e.status === "published" && (
            <View ref={section} collapsable={false}>
              <RevealHighlight value={reveal}>
                <Comments postId={e.post.id} disabled={!commentsOpen} highlightId={marked} onReply={reply} onWrite={commentBar ? undefined : compose} />
              </RevealHighlight>
            </View>
          )}
        </ScrollView>
        {commentBar ? (
          <CommentBar postId={e.post.id} inputRef={inputRef} autoFocus={writing} onHeight={setBarHeight} onSent={onSent} />
        ) : answerBar ? (
          <FloatingBar>
            {gate ? (
              <>
                <Symbol name="lock.fill" size={15} color={c.secondaryLabel} />
                <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.secondaryLabel }}>
                  {gate.reason}
                </Text>
              </>
            ) : signedUp ? (
              <>
                <RsvpMark rsvp={mine} />
                <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.label }}>
                  {mineText}
                </Text>
                <Capsule label={leaveLabel} onPress={leave} />
              </>
            ) : (
              <>
                <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.secondaryLabel }}>
                  {askText}
                </Text>
                <Capsule prominent label={joinLabel} onPress={join} />
              </>
            )}
          </FloatingBar>
        ) : null}
      </View>
    );
  }

  return (
    <DiscussionFrame>
    <View className="flex-1 bg-background">
      {header}
      <ScrollView {...scroll} {...under} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 16, padding: 20, paddingBottom: commentBar ? 24 : Math.max(bottomInset, 32 + barInset) }}>
        {e.coverUrl && (
          <PictureLink src={e.coverUrl} label={e.title}>
            <EventCover url={e.coverUrl} />
          </PictureLink>
        )}
        {e.status !== "published" && <Notice tone="accent">{statusNote}</Notice>}
        <View className="gap-2">
          <Heading>{e.title}</Heading>
          <Text className="text-sm font-medium text-foreground">{timeLine}</Text>
          {communityTime && <Text className="text-xs text-muted-foreground">{communityLine}</Text>}
          {e.location.url ? (
            <Pressable android_ripple={RIPPLE} hitSlop={14} accessibilityRole="link" onPress={() => Linking.openURL(e.location.url!)} className="flex-row items-center gap-1.5">
              <Symbol name="link" size={15} color={c.tint} />
              <Text className="shrink text-sm text-primary">{e.location.url}</Text>
            </Pressable>
          ) : (
            <View className="flex-row items-center gap-1.5">
              <Symbol name="mappin" size={15} color={c.secondaryLabel} />
              <Text className="shrink text-sm text-muted-foreground">{placeLabel}</Text>
            </View>
          )}
          {e.ended && e.recordingUrl && <Button variant="outline" icon="play.fill" label={t`Watch the recording`} onPress={() => Linking.openURL(e.recordingUrl!)} />}
        </View>
        {e.status === "published" && <LiveEntry eventId={e.id} grouped={false} />}
        <View className="gap-2">
          <Text className="text-sm text-muted-foreground">{counts}</Text>
          {e.attendeesPreview.length > 0 && (
            <View className="flex-row flex-wrap gap-1">
              {e.attendeesPreview.map((a) => (
                <ActorAvatar key={a.id} actor={a} size={28} />
              ))}
            </View>
          )}
        </View>
        {e.hosts.length > 0 && (
          <View className="flex-row flex-wrap items-center gap-2">
            <Text className="text-sm text-muted-foreground">{t`Hosts`}</Text>
            {e.hosts.map((h) => (
              <Pressable android_ripple={RIPPLE} hitSlop={12} key={h.id} accessibilityRole="link" onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: h.id } })} className="flex-row items-center gap-1.5">
                <ActorAvatar actor={h} size={24} />
                <Text className="text-sm text-foreground">{h.displayName}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {!!e.post.bodyText && (
          <View className="rounded-xl border border-border p-4">
            <RichText doc={e.post.body} />
          </View>
        )}
        {!e.ended && commentBar && (signedUp || !gate) && (
          <View className="flex-row items-center gap-3">
            {signedUp && <RsvpMark rsvp={mine} />}
            <Text className="flex-1 text-sm font-medium text-foreground">{signedUp ? mineText : askText}</Text>
            {signedUp ? <Button variant="outline" label={leaveLabel} onPress={leave} /> : <Button label={joinLabel} onPress={join} />}
          </View>
        )}
        {!e.ended && mine === "going" && (
          <View className="flex-row flex-wrap gap-2">
            <Button variant="outline" icon="calendar.badge.plus" label={t`Add to calendar`} onPress={() => void addToCalendar(e)} />
            {!!e.calendarPath && <Button variant="ghost" icon="calendar" label={t`Add to Google Calendar`} onPress={() => Linking.openURL(e.googleCalendarUrl)} />}
          </View>
        )}
        {e.status === "published" && (
          <View ref={section} collapsable={false} style={{ marginHorizontal: -20 }}>
            <RevealHighlight value={reveal}>
              <Comments postId={e.post.id} disabled={!commentsOpen} highlightId={marked} onReply={reply} onWrite={commentBar ? undefined : compose} />
            </RevealHighlight>
          </View>
        )}
      </ScrollView>
      {commentBar ? (
        <CommentBar postId={e.post.id} inputRef={inputRef} autoFocus={writing} onHeight={setBarHeight} onSent={onSent} />
      ) : answerBar ? (
        <FloatingBar>
          {gate ? (
            <>
              <Symbol name="lock.fill" size={14} color={c.secondaryLabel} />
              <Text className="flex-1 text-sm text-muted-foreground">{gate.reason}</Text>
            </>
          ) : signedUp ? (
            <>
              <RsvpMark rsvp={mine} />
              <Text className="flex-1 text-sm font-medium text-foreground">{mineText}</Text>
              <Button variant="outline" label={leaveLabel} onPress={leave} />
            </>
          ) : (
            <>
              <Text className="flex-1 text-sm text-muted-foreground">{askText}</Text>
              <Button label={joinLabel} onPress={join} />
            </>
          )}
        </FloatingBar>
      ) : null}
    </View>
    </DiscussionFrame>
  );
}
