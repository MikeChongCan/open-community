import { msg } from "@lingui/core/macro";
import { useHubScroll } from "@/components/hub";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { FlatList, type FlatListInstance, Pressable, Text, View } from "react-native";
import { courseLockText, RUN_STATUS_LABELS, runDates, type Client } from "@terminus/client";
import { Hairline, MIN_TARGET, useScrollBottomInset } from "@/components/community-hub";
import { CourseCover } from "@/components/course-media";
import { ProgressBar } from "@/components/inset-grouped";
import { MenuChip } from "@/components/menu-chip";
import { Symbol } from "@/components/symbol";
import { EmptyState, IconTile, ListState } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { continueCourse, courseStage, lessonPlace, orderCourses } from "@/lib/courses";
import { PRESSED_OPACITY } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";
const android = process.env.EXPO_OS === "android";

const FILTERS = [
  ["all", msg`All courses`],
  ["mine", msg`My courses`],
] as const;

type Course = Awaited<ReturnType<Client["courses"]["list"]>>["items"][number];

const openCourse = (courseId: string) => router.push({ pathname: "/courses/[courseId]", params: { courseId } });

/** The course they are in the middle of: one tap goes back to the next lesson. */
function ContinueCard({ course }: { course: Course }) {
  const { t } = useLingui();
  const c = useColors();
  // The outline numbers the lesson the same way the lesson page does, also when earlier ones were skipped.
  const detail = useQuery(orpc.courses.get.queryOptions({ input: { courseId: course.id } }));
  const place = detail.data ? lessonPlace(detail.data.sections, course.nextLessonId) : null;
  const number = place?.number ?? course.progress.completed + 1;
  const total = place?.total ?? course.progress.total;
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => router.push({ pathname: "/lessons/[lessonId]", params: { lessonId: course.nextLessonId! } })}
      android_ripple={android ? { color: `${c.label as string}12` } : undefined}
      style={({ pressed }) => ({ paddingHorizontal: 20, paddingBottom: 16, gap: 10, opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <CourseCover url={course.coverUrl} aspectRatio={16 / 9} radius={ios ? 16 : 14} />
      <Text numberOfLines={2} dynamicTypeRamp={ios ? "headline" : undefined} style={{ fontSize: 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
        {course.name}
      </Text>
      <ProgressBar percent={course.progress.percent} label={t`Course progress`} />
      <Text dynamicTypeRamp={ios ? "subheadline" : undefined} style={{ fontSize: 15, fontWeight: "600", color: c.tint, fontVariant: ["tabular-nums"] }}>
        {t`Next lesson · ${number} of ${total}`}
      </Text>
    </Pressable>
  );
}

function CourseRow({ course }: { course: Course }) {
  const { t } = useLingui();
  const c = useColors();
  const stage = courseStage(course);
  const meta = { fontSize: 13, lineHeight: 18, color: c.secondaryLabel, fontVariant: ["tabular-nums" as const] };
  // Paid, not owned: no price (App Store 3.1.1/3.1.3: no price, buy button or link), a neutral note only.
  const lock = course.purchase && !course.purchase.owned && course.purchase.purchasable ? t`Can be activated on the web` : course.lock ? courseLockText(course.lock).title : "";
  return (
    <Pressable
      accessibilityRole="link"
      onPress={() => openCourse(course.id)}
      android_ripple={android ? { color: `${c.label as string}12` } : undefined}
      style={({ pressed }) => ({ minHeight: 88, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 12, opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <CourseCover url={course.coverUrl} width={112} radius={8} />
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text numberOfLines={2} dynamicTypeRamp={ios ? "headline" : undefined} style={{ fontSize: 17, lineHeight: 22, fontWeight: "600", color: c.label }}>
          {course.name}
        </Text>
        {lock ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Symbol name="lock.fill" size={12} color={c.secondaryLabel} />
            <Text numberOfLines={1} style={[meta, { flex: 1 }]}>
              {lock}
            </Text>
          </View>
        ) : stage === "finished" ? (
          <Text style={meta}>{t({ message: "Completed", context: "lesson status" })}</Text>
        ) : stage === "started" ? (
          <>
            <Text style={meta}>{t`${course.progress.completed} of ${course.progress.total} complete`}</Text>
            <ProgressBar percent={course.progress.percent} label={t`Course progress`} />
          </>
        ) : (
          <Text style={meta}>
            <Plural value={course.lessonCount} one="# lesson" other="# lessons" />
          </Text>
        )}
      </View>
    </Pressable>
  );
}

/** Courses in the Home hub: the one to carry on with first, then the rest as rows, finished ones last. */
export default function Courses() {
  const { t } = useLingui();
  const c = useColors();
  const bottomInset = useScrollBottomInset({ tabBar: true });
  const { ref, scroll } = useHubScroll<FlatListInstance>();
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const list = useQuery(orpc.courses.list.queryOptions({ input: { filter } }));
  const runs = useQuery(orpc.courseRuns.mine.queryOptions());
  const items = list.data?.items ?? [];
  const current = continueCourse(items);
  const ordered = orderCourses(items);
  const rows = current ? [current, ...ordered.filter((course) => course.id !== current.id)] : ordered;
  // "My courses" would show the same list when every course here is one of them.
  const filterChangesNothing = filter === "all" && items.every((course) => course.enrolled);
  const myRuns = runs.data?.items ?? [];
  const emptyTitle = filter === "mine" ? t`You haven't joined any courses yet` : t`No courses yet`;
  const emptyDescription = filter === "mine" ? t`Pick a course under "All" to start learning.` : t`Courses appear here once an admin publishes them.`;
  const openRun = (id: string) => router.push({ pathname: "/runs/[runId]", params: { runId: id } });

  return (
    <FlatList
      ref={ref}
      {...scroll}
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: c.systemBackground }}
      contentContainerStyle={{ paddingBottom: bottomInset }}
      data={rows}
      keyExtractor={(course) => course.id}
      refreshing={list.isRefetching}
      onRefresh={() => void list.refetch()}
      ItemSeparatorComponent={() => <Hairline />}
      ListHeaderComponent={
        <View style={{ backgroundColor: c.systemBackground }}>
          {!filterChangesNothing && (
            <View style={{ paddingHorizontal: android ? 16 : 20, paddingBottom: Math.max(0, 16 - Math.floor((MIN_TARGET - 34) / 2)) }}>
              <MenuChip
                title={t`Courses`}
                options={FILTERS.map(([k, label]) => [k, t(label)] as const)}
                value={filter}
                onChange={setFilter}
              />
            </View>
          )}
          {myRuns.length > 0 && (
            <View style={{ paddingBottom: 20 }}>
              <Text
                accessibilityRole="header"
                allowFontScaling
                dynamicTypeRamp={ios ? "footnote" : undefined}
                style={{ paddingHorizontal: 20, paddingBottom: 6, fontSize: 13, fontWeight: "600", color: c.secondaryLabel }}
              >
                <Trans>My cohorts</Trans>
              </Text>
              {myRuns.map((r, i) => (
                <View key={r.id}>
                  {i > 0 && <Hairline />}
                  <Pressable
                    accessibilityRole="link"
                    onPress={() => openRun(r.id)}
                    android_ripple={android ? { color: `${c.label as string}12` } : undefined}
                    style={({ pressed }) => ({
                      minHeight: 60,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                      paddingHorizontal: 20,
                      paddingVertical: 12,
                      backgroundColor: pressed ? c.surfaceSecondary : c.systemBackground,
                    })}
                  >
                    <IconTile icon="person.3.fill" color={c.systemIndigo} size={36} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text allowFontScaling dynamicTypeRamp={ios ? "headline" : undefined} style={{ fontSize: 16, fontWeight: "600", color: c.label }}>
                        {r.title}
                      </Text>
                      <Text allowFontScaling dynamicTypeRamp={ios ? "footnote" : undefined} style={{ fontSize: 13, color: c.secondaryLabel }}>
                        {runDates(r)}
                      </Text>
                    </View>
                    {r.viewer.status ? (
                      <Text allowFontScaling style={{ fontSize: ios ? 15 : 14, color: c.secondaryLabel }}>
                        {RUN_STATUS_LABELS[r.viewer.status]}
                      </Text>
                    ) : null}
                    <Symbol name="chevron.right" size={14} weight="semibold" color={c.secondaryLabel} />
                  </Pressable>
                </View>
              ))}
              <Hairline style={{ marginTop: 8 }} />
            </View>
          )}
        </View>
      }
      ListEmptyComponent={
        <ListState query={list} empty={<EmptyState icon="book" title={emptyTitle} description={emptyDescription} />} />
      }
      renderItem={({ item: course }) => (course.id === current?.id ? <ContinueCard course={course} /> : <CourseRow course={course} />)}
    />
  );
}
