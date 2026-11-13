import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { courseLockText, RUN_STATUS_LABELS, runDates } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { Cell, EmojiTile, InsetGroup, ProgressBar } from "@/components/inset-grouped";
import { CourseCover } from "@/components/course-media";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { EmptyState, IconTile, ListState } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";
const FILTERS = [["all", "全部"], ["mine", "我的课程"]] as const;

/** A course's emoji (its data) on a grey tile, or the book symbol. */
function CourseTile({ emoji, size = 29 }: { emoji?: string | null; size?: number }) {
  const c = useColors();
  return emoji ? <EmojiTile emoji={emoji} size={size} /> : <IconTile icon="book.fill" color={c.systemOrange} size={size} />;
}

/** The course catalog: cards with lessons, students and the member's progress (or why it is locked). */
export default function Courses() {
  const c = useColors();
  const groupedHeader = useGroupedHeader();
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const list = useQuery(orpc.courses.list.queryOptions({ input: { filter } }));
  const filterControl = <Segmented options={FILTERS} value={filter} onChange={setFilter} label="课程范围" />;
  const runs = useQuery(orpc.courseRuns.mine.queryOptions());
  const openRun = (id: string) => router.push({ pathname: "/runs/[runId]", params: { runId: id } });
  const openCourse = (id: string) => router.push({ pathname: "/courses/[courseId]", params: { courseId: id } });

  if (ios) {
    const items = list.data?.items ?? [];
    const myRuns = runs.data?.items ?? [];
    return (
      <>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "课程" }} />
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
          contentContainerStyle={{ gap: 28, paddingTop: 8, paddingBottom: 32 }}
          refreshControl={<RefreshControl refreshing={list.isRefetching} onRefresh={() => list.refetch()} />}
        >
          <View style={{ paddingHorizontal: 16 }}>{filterControl}</View>
          {myRuns.length > 0 && (
            <InsetGroup title="我的班期">
              {myRuns.map((r, i) => (
                <Cell
                  key={r.id}
                  leading={<IconTile icon="person.3.fill" color={c.systemIndigo} />}
                  inset={57}
                  title={r.title}
                  subtitle={runDates(r)}
                  trailing={
                    r.viewer.status ? (
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                        {RUN_STATUS_LABELS[r.viewer.status]}
                      </Text>
                    ) : null
                  }
                  chevron
                  separator={i < myRuns.length - 1}
                  onPress={() => openRun(r.id)}
                />
              ))}
            </InsetGroup>
          )}
          <ListState query={list} empty={items.length === 0 ? <EmptyState icon="book" title={filter === "mine" ? "你还没有加入课程" : "还没有课程"} description={filter === "mine" ? "在「全部」里选一门课程开始学习。" : "管理员发布课程后会出现在这里。"} /> : undefined}>
            <InsetGroup title={myRuns.length > 0 ? "全部课程" : undefined}>
              {items.map((course, i) => (
                <Cell
                  key={course.id}
                  leading={course.coverUrl ? <CourseCover url={course.coverUrl} width={96} radius={8} /> : <CourseTile emoji={course.emoji} size={40} />}
                  inset={course.coverUrl ? 124 : 68}
                  chevron
                  separator={i < items.length - 1}
                  onPress={() => openCourse(course.id)}
                  title={
                    <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                      {course.name}
                    </Text>
                  }
                  subtitle={course.description ? <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{course.description}</Text> : undefined}
                  detail={
                    <View style={{ gap: 6, marginTop: 2 }}>
                      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                        {course.lessonCount} 课时 · {course.studentCount} 位学员
                      </Text>
                      {course.lock ? (
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <Symbol name="lock.fill" size={12} color={c.secondaryLabel} />
                          <Text dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
                            {courseLockText(course.lock).title}
                          </Text>
                        </View>
                      ) : course.enrolled ? (
                        <View style={{ gap: 4 }}>
                          <ProgressBar percent={course.progress.percent} label="课程进度" />
                          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                            已完成 {course.progress.percent}%
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  }
                />
              ))}
            </InsetGroup>
          </ListState>
        </ScrollView>
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "课程" }} />
      <FlatList
        className="flex-1 bg-background"
        contentContainerClassName="gap-3 p-4"
        data={list.data?.items ?? []}
        keyExtractor={(course) => course.id}
        refreshing={list.isFetching}
        onRefresh={() => list.refetch()}
        ListHeaderComponent={
          <View className="gap-3">
            {filterControl}
            {runs.data?.items.length ? (
            <View className="gap-2 pb-2">
              <Text className="text-xs font-medium text-muted-foreground">我的班期</Text>
              {runs.data.items.map((r) => (
                <Pressable key={r.id} accessibilityRole="link" onPress={() => openRun(r.id)} className="flex-row items-center gap-3 rounded-2xl border border-border p-3 active:bg-muted">
                  <View className="flex-1">
                    <Text className="font-medium text-foreground">{r.title}</Text>
                    <Text className="text-meta text-muted-foreground">{runDates(r)}</Text>
                  </View>
                  {r.viewer.status && <Text className="text-xs text-muted-foreground">{RUN_STATUS_LABELS[r.viewer.status]}</Text>}
                </Pressable>
              ))}
            </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={<ListState query={list} empty={<EmptyState title={filter === "mine" ? "你还没有加入课程" : "还没有课程"} description={filter === "mine" ? "在「全部」里选一门课程开始学习。" : "管理员发布课程后会出现在这里。"} />} />}
        renderItem={({ item: course }) => (
          <Pressable onPress={() => openCourse(course.id)} android_ripple={{ color: `${c.tint as string}22` }} className="overflow-hidden rounded-2xl border border-border bg-card">
           {course.coverUrl && <CourseCover url={course.coverUrl} radius={0} />}
           <View className="gap-2 p-4">
            <View className="flex-row items-center gap-2">
              {course.emoji ? <Text className="text-h2">{course.emoji}</Text> : <Symbol name="book" size={20} color={c.secondaryLabel} />}
              <Text className="shrink text-h2 font-semibold text-foreground">{course.name}</Text>
            </View>
            {course.description && <Text numberOfLines={2} className="text-muted-foreground">{course.description}</Text>}
            <Text className="text-xs text-muted-foreground">
              {course.lessonCount} 课时 · {course.studentCount} 位学员
            </Text>
            {course.lock ? (
              <View className="flex-row items-center gap-1.5">
                <Symbol name="lock.fill" size={13} color={c.secondaryLabel} />
                <Text className="shrink text-sm text-muted-foreground">{courseLockText(course.lock).title}</Text>
              </View>
            ) : course.enrolled ? (
              <View className="gap-1">
                <View className="h-1.5 rounded-full bg-muted">
                  <View className="h-1.5 rounded-full bg-success" style={{ width: `${course.progress.percent}%` }} />
                </View>
                <Text className="text-xs text-muted-foreground">已完成 {course.progress.percent}%</Text>
              </View>
            ) : null}
           </View>
          </Pressable>
        )}
      />
    </>
  );
}
