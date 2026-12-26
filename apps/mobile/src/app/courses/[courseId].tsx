import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ADMISSION_LABELS, courseLockText, PHASE_LABELS, RUN_STATUS_LABELS, runDates, seatsText } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { lessonPlace } from "@/lib/courses";
import { useScrollTitle } from "@/lib/scroll-title";
import { haptics } from "@/lib/haptics";
import { BottomEdgeScrim } from "@/components/bottom-fade";
import { Cell, InsetGroup, ProgressBar } from "@/components/inset-grouped";
import { PushedNavHeader, useScrollBottomInset } from "@/components/community-hub";
import { FloatingBar, useFloatingBarInset } from "@/components/floating-bar";
import { CourseCover, formatDuration, LessonThumb } from "@/components/course-media";
import { Symbol } from "@/components/symbol";
import { Badge, Button, EmptyState, ErrorState, Heading, RestrictedAction, SkeletonRows } from "@/components/ui";
import { isGone, pageError } from "@/lib/screen-state";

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
  const { t } = useLingui();
  const c = useColors();
  const runs = useQuery(orpc.courseRuns.list.queryOptions({ input: { courseId } }));
  const items = (runs.data?.items ?? []).filter((r) => r.phase !== "ended" || r.viewer.status);
  if (!items.length) return null;
  const open = (id: string) => router.push({ pathname: "/runs/[runId]", params: { runId: id } });
  const summary = (r: (typeof items)[number]) =>
    [runDates(r), plural(r.weekCount, { one: "# week", other: "# weeks" }), ADMISSION_LABELS[r.admission]].join(" · ");
  if (ios) {
    return (
      <InsetGroup title={t`Cohorts`}>
        {items.map((r, i) => (
          <Cell
            key={r.id}
            title={
              <Text dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                {r.title}
              </Text>
            }
            subtitle={summary(r)}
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
      <Text className="text-h2 font-semibold text-foreground">
        <Trans>Cohorts</Trans>
      </Text>
      {items.map((r) => (
        <Pressable key={r.id} accessibilityRole="link" onPress={() => open(r.id)} className="gap-1 rounded-xl border border-border p-4 active:bg-muted">
          <View className="flex-row items-center gap-2">
            <Text className="flex-1 font-medium text-foreground">{r.title}</Text>
            {r.viewer.status ? (
              <Badge tone="mine">{RUN_STATUS_LABELS[r.viewer.status]}</Badge>
            ) : (
              <Text className="shrink-0 text-xs text-muted-foreground">{PHASE_LABELS[r.phase]}</Text>
            )}
          </View>
          <Text className="text-meta text-muted-foreground">{summary(r)}</Text>
          <Text className="text-meta text-muted-foreground">{seatsText(r)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

/** A course: progress, "Continue learning" / "Start learning", its runs, and the outline with each lesson's state. */
export default function Course() {
  const { t } = useLingui();
  const colors = useColors();
  const bottomInset = useScrollBottomInset();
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
  const { title: barTitle, scrolled, onTitleLayout, scroll } = useScrollTitle(c?.name ?? "");
  const barInset = useFloatingBarInset();
  const grouped = ios ? { backgroundColor: colors.systemGroupedBackground } : undefined;
  const failed = pageError(course);
  if (failed) {
    return (
      <View className="flex-1 bg-background" style={grouped}>
        <PushedNavHeader title={t`Course`} />
        {isGone(failed) ? (
          <EmptyState icon="book" title={t`Couldn't find this course`} action={{ label: t`See all courses`, onPress: () => router.navigate("/courses") }} />
        ) : (
          <ErrorState error={failed} onRetry={() => void course.refetch()} />
        )}
      </View>
    );
  }
  if (!c) {
    return (
      <View className="flex-1 bg-background" style={grouped}>
        <PushedNavHeader title={t`Course`} />
        <SkeletonRows of={course} />
      </View>
    );
  }
  const lock = c.lock ? courseLockText(c.lock) : null;
  // Paid, not owned: a neutral note only (App Store 3.1.1/3.1.3: no price, buy button or link).
  const paidReason = c.purchase && !c.purchase.owned ? t`Can be activated on the web` : null;
  const lesson = (id: string) => router.push({ pathname: "/lessons/[lessonId]", params: { lessonId: id } });
  const next = lessonPlace(c.sections, c.nextLessonId)?.lesson.title ?? "";
  // The one thing to do here stays in reach at the bottom while the outline scrolls.
  const action = lock ? null : c.enrollment && c.nextLessonId ? (
    <Button className="flex-1" icon="play.fill" label={t`Continue: ${next}`} onPress={() => lesson(c.nextLessonId!)} />
  ) : !c.enrollment && !c.teaches ? (
    <Button className="flex-1" label={t`Start learning`} disabled={enroll.isPending} onPress={() => enroll.mutate({ courseId })} />
  ) : null;
  const done = c.progress.completed;
  const progressLine = <Plural value={c.progress.total} one={`${done} of # lesson completed`} other={`${done} of # lessons completed`} />;

  if (ios) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.systemBackground }}>
      <ScrollView {...scroll} contentInsetAdjustmentBehavior="automatic" style={{ flex: 1 }} contentContainerStyle={{ gap: 28, paddingTop: 8, paddingBottom: bottomInset + (action ? barInset : 0) }}>
        <PushedNavHeader title={barTitle} scrolled={scrolled} />
        {c.coverUrl && (
          <View style={{ paddingHorizontal: 16 }}>
            <CourseCover url={c.coverUrl} radius={14} />
          </View>
        )}
        <View onLayout={onTitleLayout} style={{ paddingHorizontal: 20 }}>
          <Text selectable accessibilityRole="header" dynamicTypeRamp="title1" style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: colors.label }}>
            {c.emoji ? `${c.emoji} ` : ""}
            {c.name}
          </Text>
        </View>
        <View style={{ gap: 12, paddingHorizontal: 20 }}>
          {c.description && (
            <Text selectable dynamicTypeRamp="body" style={{ fontSize: 16, lineHeight: 22, color: colors.excerpt }}>
              {c.description}
            </Text>
          )}
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            <Plural value={c.studentCount} one="# student" other="# students" />
          </Text>
          {c.enrollment?.role === "student" && (
            <View style={{ gap: 6 }}>
              <ProgressBar percent={c.progress.percent} label={t`Course progress`} />
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                {progressLine}
              </Text>
            </View>
          )}
          {c.certificate && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Symbol name="rosette" size={18} color={colors.systemGreen} />
              <Text dynamicTypeRamp="subheadline" style={{ flexShrink: 1, fontSize: 15, fontWeight: "600", color: colors.systemGreen }}>
                <Trans>Course certificate earned</Trans>
              </Text>
            </View>
          )}
          {lock && <RestrictedAction title={lock.title} reason={paidReason ? `${lock.reason} ${paidReason}` : lock.reason} />}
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
                here={!!c.enrollment && l.id === c.nextLessonId}
                subtitle={!l.thumbnailUrl && l.durationSeconds ? <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ["tabular-nums"] }}>{formatDuration(l.durationSeconds)}</Text> : undefined}
                trailing={
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {l.isPreview && (
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: colors.secondaryLabel }}>
                        <Trans>Preview</Trans>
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
      {action && <FloatingBar>{action}</FloatingBar>}
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <PushedNavHeader title={barTitle} scrolled={scrolled} />
      <ScrollView {...scroll} className="flex-1 bg-background" contentContainerStyle={{ gap: 16, padding: 20, paddingBottom: bottomInset }}>
      {c.coverUrl && <CourseCover url={c.coverUrl} radius={14} />}
      <View onLayout={onTitleLayout}>
        <Heading>
          {c.emoji ? `${c.emoji} ` : ""}
          {c.name}
        </Heading>
      </View>
      {c.description && <Text style={{ fontSize: 16, lineHeight: 22, color: colors.excerpt }}>{c.description}</Text>}
      <Text className="text-meta text-muted-foreground">
        <Plural value={c.studentCount} one="# student" other="# students" />
      </Text>
      {c.enrollment?.role === "student" && (
        <View style={{ gap: 4 }}>
          <ProgressBar percent={c.progress.percent} label={t`Course progress`} />
          <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>{progressLine}</Text>
        </View>
      )}
      {c.certificate && (
        <View className="flex-row items-center gap-1.5">
          <Symbol name="rosette" size={16} color={colors.systemGreen} />
          <Text className="shrink text-sm font-medium text-success">
            <Trans>Course certificate earned</Trans>
          </Text>
        </View>
      )}
      {lock && <RestrictedAction title={lock.title} reason={paidReason ? `${lock.reason} ${paidReason}` : lock.reason} />}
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
              {l.isPreview && (
                <Text className="shrink-0 text-xs text-muted-foreground">
                  <Trans>Preview</Trans>
                </Text>
              )}
              {l.thumbnailUrl && <LessonThumb url={l.thumbnailUrl} seconds={l.durationSeconds} width={80} />}
            </Pressable>
          ))}
        </View>
      ))}
      </ScrollView>
      {action ? <FloatingBar>{action}</FloatingBar> : <BottomEdgeScrim mode="nav" />}
    </View>
  );
}
