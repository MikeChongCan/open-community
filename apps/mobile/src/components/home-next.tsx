import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router, useFocusEffect, type Href } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { comingSoon, homeLead, homeNext, homeNextText, nextCourse, notificationLabel, railQueries, titleText, waitingDiscussions, type HomeNext, type Waiting } from "@terminus/client";
import { FirstSteps, useFirstStepsNext } from "@/components/first-steps";
import { Symbol } from "@/components/symbol";
import { FormSheet } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { notificationHref } from "@/lib/links";
import { PRESSED_OPACITY, RIPPLE } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";

/** What waits for the member (the shared rule, as the web's rail has it), and whether everything it needs is in. */
function useHomeNext() {
  const queries = railQueries(orpc);
  const notifications = useQuery(queries.notifications);
  const going = useQuery(queries.going);
  const courses = useQuery(queries.courses);
  const waiting = waitingDiscussions(notifications.data?.items ?? []);
  const events = comingSoon(going.data?.items ?? []);
  const course = waiting.length || events.length ? undefined : nextCourse(courses.data?.items ?? []);
  const detail = useQuery({ ...queries.course(course?.id ?? ""), enabled: !!course });
  const lesson = course && detail.data?.sections.flatMap((s) => s.lessons).find((l) => l.id === course.nextLessonId);
  return {
    next: homeNext(waiting, events, course && lesson ? { course, lesson } : null),
    loading: notifications.isLoading || going.isLoading || courses.isLoading || detail.isLoading,
  };
}

/**
 * The top of Home: the sort and, on the same line, the one thing that waits for the member, so no post moves down or
 * jumps when it arrives. The first steps row is the other thing that may stand above the posts; only one of them does.
 */
export function HomeTop({ sort, saved }: { sort: ReactNode; saved: boolean }) {
  const large = useWindowDimensions().fontScale >= 1.6;
  const { next, loading } = useHomeNext();
  const steps = useFirstStepsNext();
  const lead = loading || steps.loading ? null : homeLead(next, !!steps.next);
  return (
    <View style={{ paddingHorizontal: 20 }}>
      <View style={large ? { alignItems: "flex-start" } : { flexDirection: "row", alignItems: "center", gap: 12, minHeight: ios ? 44 : 48 }}>
        {sort}
        {!saved && lead === "next" && next && <NextRow next={next} large={large} />}
      </View>
      {!saved && lead === "setup" && <FirstSteps />}
    </View>
  );
}

const hrefOf = (next: HomeNext): Href | null => {
  if (next.kind === "lesson") return { pathname: "/lessons/[lessonId]", params: { lessonId: next.lesson.id } };
  if (next.kind === "event") return { pathname: "/events/[eventId]", params: { eventId: next.event.id } };
  return notificationHref(next.waiting[0]!.latest);
};

/** One press goes there; several waiting discussions open their list first. */
function NextRow({ next, large }: { next: HomeNext; large: boolean }) {
  const c = useColors();
  const [open, setOpen] = useState(false);
  // A link or a notification can take the member elsewhere while the sheet is up; it stays with Home.
  useFocusEffect(useCallback(() => () => setOpen(false), []));
  const { title, detail } = homeNextText(next);
  const several = next.kind === "discussions" && next.waiting.length > 1;
  const going = next.kind === "event" && next.event.viewer.rsvp === "going";
  return (
    <>
      <Pressable
        android_ripple={RIPPLE}
        accessibilityRole={several ? "button" : "link"}
        accessibilityLabel={detail ? `${title}, ${detail}` : title}
        onPress={() => {
          if (several) return setOpen(true);
          const href = hrefOf(next);
          if (href) router.push(href);
        }}
        style={({ pressed }) => ({
          ...(large ? { alignSelf: "stretch", paddingVertical: 8 } : { flex: 1, justifyContent: "flex-end" }),
          minWidth: 0,
          minHeight: ios ? 44 : 48,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          opacity: pressed ? PRESSED_OPACITY : 1,
        })}
      >
        {next.kind === "discussions" ? (
          <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.tint }} />
        ) : (
          <Symbol name={next.kind === "lesson" ? "book" : "calendar"} size={17} color={going ? c.tint : c.secondaryLabel} />
        )}
        <View style={{ flexShrink: 1, ...(large && { flex: 1 }) }}>
          <Text numberOfLines={large ? 3 : detail ? 1 : 2} dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, lineHeight: 20, fontWeight: "500", color: c.label }}>
            {title}
          </Text>
          {detail ? (
            <Text numberOfLines={large ? 3 : 1} dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel }}>
              {detail}
            </Text>
          ) : null}
        </View>
        <Symbol name="chevron.right" size={14} color={c.tertiaryLabel} />
      </Pressable>
      {open && next.kind === "discussions" && <WaitingSheet waiting={next.waiting} onClose={() => setOpen(false)} />}
    </>
  );
}

function WaitingSheet({ waiting, onClose }: { waiting: Waiting[]; onClose: () => void }) {
  const c = useColors();
  const { t } = useLingui();
  const { height, fontScale } = useWindowDimensions();
  // At large text two lines cut off who did what; the list scrolls instead.
  const lines = fontScale >= 1.6 ? undefined : 2;
  // The sheet goes first: a screen pushed while it is up would open behind it.
  const open = (item: Waiting) => {
    const href = notificationHref(item.latest);
    onClose();
    if (href) setTimeout(() => router.push(href), 350);
  };
  return (
    <FormSheet open title={t`Waiting for you`} onClose={onClose}>
      <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerStyle={ios ? { paddingHorizontal: 4 } : undefined}>
        {waiting.map((item) => {
          const who = `${item.latest.actor?.displayName ?? t`Someone`} ${notificationLabel(item.latest.type, item.latest.data)}`;
          return (
            <Pressable
              key={item.postId}
              android_ripple={RIPPLE}
              accessibilityRole="link"
              onPress={() => open(item)}
              style={({ pressed }) => ({ minHeight: 48, paddingVertical: 8, flexDirection: "row", alignItems: "center", gap: 12, opacity: pressed ? PRESSED_OPACITY : 1 })}
            >
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.tint }} />
              {/* Spelled out: in a sheet sized to its content, `flex: 1` leaves a long title on one line past the edge. */}
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 2 }}>
                <Text numberOfLines={lines} dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                  {titleText(item.title)}
                </Text>
                <Text numberOfLines={lines} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                  {who}
                </Text>
              </View>
              <Symbol name="chevron.right" size={14} color={c.tertiaryLabel} />
            </Pressable>
          );
        })}
      </ScrollView>
    </FormSheet>
  );
}
