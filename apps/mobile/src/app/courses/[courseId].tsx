import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ADMISSION_LABELS, courseLockText, PHASE_LABELS, RUN_STATUS_LABELS, runDates, seatsText } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors, useGroupedHeader } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { Cell, InsetGroup, ProgressBar } from "@/components/inset-grouped";
import { Capsule } from "@/components/screen-controls";
import { CourseCover, formatDuration, LessonThumb } from "@/components/course-media";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, Heading, RestrictedAction, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

type Lesson = { id: string; title: string; completed: boolean; isPreview: boolean; lock: { kind: string } | null; durationSeconds: number | null; thumbnailUrl: string | null };

/** A lesson's state as an SF Symbol: done, waiting for its drip date, locked, or to do. */
function LessonMark({ lesson: l, size = 20 }: { lesson: Lesson; size?: number }) {
  const c = useColors();
  if (l.completed) return <Symbol name="checkmark.circle.fill" size={size} color={c.systemGreen} />;
  if (l.lock) return <Symbol name={l.lock.kind === "drip" ? "clock" : "lock.fill"} size={size - 2} color={c.tertiaryLabel} />;
  return <Symbol name="circle" size={size} color={c.tertiaryLabel} />;
}

/** The course's runs (cohorts), soonest first, with seats and my place in each. */
function Runs({ courseId }: { courseId: string }) {
  const c = useColors();
  const runs = useQuery(orpc.courseRuns.list.queryOptions({ input: { courseId } }));
  const items = (runs.data?.items ?? []).filter((r) => r.phase !== "ended" || r.viewer.status);
  if (!items.length) return null;
  const open = (id: string) => router.push({ pathname: "/runs/[runId]", params: { runId: id } });
  if (ios) {
    return (
      <InsetGroup title="班期">
        {items.map((r, i) => (
          <Cell
            key={r.id}
            title={
              <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                {r.title}
              </Text>
            }
            subtitle={`${runDates(r)} · ${r.weekCount} 周 · ${ADMISSION_LABELS[r.admission]}`}
            detail={
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                {seatsText(r)}
              </Text>
            }
            trailing={
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: r.viewer.status ? "600" : "400", color: r.viewer.status ? c.tint : c.secondaryLabel }}>
                {r.viewer.status ? RUN_STATUS_LABELS[r.viewer.status] : PHASE_LABELS[r.phase]}
              </Text>
            }
            chevron
            separator={i < items.length - 1}
            onPress={() => open(r.id)}
          />
        ))}
      </InsetGroup>
    );
  }
  return (
    <View className="gap-2">
      <Text className="text-h2 font-semibold text-foreground">班期</Text>
      {items.map((r) => (
        <Pressable key={r.id} accessibilityRole="link" onPress={() => open(r.id)} className="gap-1 rounded-2xl border border-border p-4 active:bg-muted">
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 font-medium text-foreground">{r.title}</Text>
            {r.viewer.status ? (
              <Text className="rounded-full bg-accent px-2 py-0.5 text-xs text-accent-foreground">{RUN_STATUS_LABELS[r.viewer.status]}</Text>
            ) : (
              <Text className="text-xs text-muted-foreground">{PHASE_LABELS[r.phase]}</Text>
            )}
          </View>
          <Text className="text-meta text-muted-foreground">
            {runDates(r)} · {r.weekCount} 周 · {ADMISSION_LABELS[r.admission]}
          </Text>
          <Text className="text-meta text-muted-foreground">{seatsText(r)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A course: progress, "继续学习" / "开始学习", its runs, and the outline with each lesson's state. */
export default function Course() {
  const colors = useColors();
  const groupedHeader = useGroupedHeader();
  const { courseId } = useLocalSearchParams<{ courseId: string }>();
  const queryClient = useQueryClient();
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId } }), retry: false });
  const enroll = useMutation(
    orpc.courses.enroll.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
      },
    }),
  );
  const c = course.data;
  const grouped = ios ? { backgroundColor: colors.systemGroupedBackground } : undefined;
  if (course.isError) {
    return (
      <View className="flex-1 bg-background" style={grouped}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "课程" }} />
        <EmptyState icon="book" title="找不到这门课程" action={{ label: "看看所有课程", onPress: () => router.replace("/courses") }} />
      </View>
    );
  }
  if (!c) {
    return (
      <View className="flex-1 bg-background" style={grouped}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: "课程" }} />
        <SkeletonRows />
      </View>
    );
  }
  const lock = c.lock ? courseLockText(c.lock) : null;
  const lesson = (id: string) => router.push({ pathname: "/lessons/[lessonId]", params: { lessonId: id } });

  if (ios) {
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ flex: 1, backgroundColor: colors.systemGroupedBackground }} contentContainerStyle={{ gap: 28, paddingTop: 8, paddingBottom: 40 }}>
        <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: c.name }} />
        {c.coverUrl && (
          <View style={{ paddingHorizontal: 16 }}>
            <CourseCover url={c.coverUrl} radius={14} />
          </View>
        )}
        <View style={{ gap: 12, paddingHorizontal: 20 }}>
          {c.description && (
            <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 23, color: colors.label }}>
              {c.description}
            </Text>
          )}
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {c.studentCount} 位学员
          </Text>
          {c.enrollment?.role === "student" && (
            <View style={{ gap: 6 }}>
              <ProgressBar percent={c.progress.percent} label="课程进度" />
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                已完成 {c.progress.completed} / {c.progress.total} 课时
              </Text>
            </View>
          )}
          {c.certificate && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Symbol name="rosette" size={18} color={colors.systemGreen} />
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: colors.systemGreen }}>
                已获得课程证书
              </Text>
            </View>
          )}
          {lock ? (
            <RestrictedAction title={lock.title} reason={lock.reason} />
          ) : c.enrollment && c.nextLessonId ? (
            <View style={{ flexDirection: "row" }}>
              <Capsule prominent label="继续学习" icon="play.fill" onPress={() => lesson(c.nextLessonId!)} />
            </View>
          ) : !c.enrollment && !c.teaches ? (
            <View style={{ flexDirection: "row" }}>
              <Capsule prominent label="开始学习" disabled={enroll.isPending} onPress={() => enroll.mutate({ courseId })} />
            </View>
          ) : null}
          {enroll.error && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.systemRed }}>
              {enroll.error.message}
            </Text>
          )}
        </View>
        <Runs courseId={courseId} />
        {c.sections.map((s) => (
          <InsetGroup key={s.id} title={s.title}>
            {s.lessons.map((l, i) => (
              <Cell
                key={l.id}
                leading={
                  <View style={{ width: 24, alignItems: "center" }}>
                    <LessonMark lesson={l} size={22} />
                  </View>
                }
                inset={52}
                title={l.title}
                muted={!!l.lock}
                subtitle={!l.thumbnailUrl && l.durationSeconds ? <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>{formatDuration(l.durationSeconds)}</Text> : undefined}
                trailing={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {l.isPreview && (
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel }}>
                        试看
                      </Text>
                    )}
                    {l.thumbnailUrl && <LessonThumb url={l.thumbnailUrl} seconds={l.durationSeconds} width={80} />}
                  </View>
                }
                chevron
                separator={i < s.lessons.length - 1}
                onPress={() => lesson(l.id)}
              />
            ))}
          </InsetGroup>
        ))}
      </ScrollView>
    );
  }

  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-4 p-4 pb-12">
      <Stack.Screen options={{ ...groupedHeader, headerShown: true, title: c.name }} />
      {c.coverUrl && <CourseCover url={c.coverUrl} radius={16} />}
      <Heading>
        {c.emoji ? `${c.emoji} ` : ""}
        {c.name}
      </Heading>
      {c.description && <Text className="text-body text-muted-foreground">{c.description}</Text>}
      <Text className="text-meta text-muted-foreground">{c.studentCount} 位学员</Text>
      {c.enrollment?.role === "student" && (
        <View className="gap-1">
          <View accessibilityRole="progressbar" className="h-2 rounded-full bg-muted">
            <View className="h-2 rounded-full bg-success" style={{ width: `${c.progress.percent}%` }} />
          </View>
          <Text className="text-sm text-muted-foreground">
            已完成 {c.progress.completed} / {c.progress.total} 课时
          </Text>
        </View>
      )}
      {c.certificate && (
        <View className="flex-row items-center gap-1.5">
          <Symbol name="rosette" size={16} color={colors.systemGreen} />
          <Text className="text-sm font-medium text-success">已获得课程证书</Text>
        </View>
      )}
      {lock ? (
        <RestrictedAction title={lock.title} reason={lock.reason} />
      ) : c.enrollment && c.nextLessonId ? (
        <Button className="self-start" label="继续学习" onPress={() => lesson(c.nextLessonId!)} />
      ) : !c.enrollment && !c.teaches ? (
        <Button className="self-start" label="开始学习" disabled={enroll.isPending} onPress={() => enroll.mutate({ courseId })} />
      ) : null}
      {enroll.error && <Text className="text-sm text-destructive">{enroll.error.message}</Text>}
      <Runs courseId={courseId} />
      {c.sections.map((s) => (
        <View key={s.id} className="gap-1.5">
          <Text className="font-semibold text-foreground">{s.title}</Text>
          {s.lessons.map((l) => (
            <Pressable key={l.id} accessibilityRole="link" onPress={() => lesson(l.id)} className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border px-3 py-2 active:bg-muted">
              <LessonMark lesson={l} size={18} />
              <View className="flex-1">
                <Text className={l.lock ? "text-muted-foreground" : "text-foreground"}>{l.title}</Text>
                {!l.thumbnailUrl && !!l.durationSeconds && <Text className="text-xs text-muted-foreground">{formatDuration(l.durationSeconds)}</Text>}
              </View>
              {l.isPreview && <Text className="text-xs text-muted-foreground">试看</Text>}
              {l.thumbnailUrl && <LessonThumb url={l.thumbnailUrl} seconds={l.durationSeconds} width={80} />}
            </Pressable>
          ))}
        </View>
      ))}
    </ScrollView>
  );
}
