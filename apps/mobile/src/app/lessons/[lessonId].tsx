import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { courseLockText } from "@terminus/client";
import { fileUrl, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { Comments } from "@/components/comments";
import { isVideoPage, LessonVideo } from "@/components/lesson-video";
import { AssignmentView, QuizView } from "@/components/course-activities";
import { ProgressBar } from "@/components/inset-grouped";
import { RichText } from "@/components/rich-text";
import { useSavedToggle } from "@/components/saved-hooks";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, Heading, RestrictedAction, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/**
 * The lesson reader: text, videos (files play in the app and report progress; YouTube, Vimeo, Bilibili and embeds
 * open outside), files, quizzes, assignments, resources, "完成并继续" and the lesson's discussion.
 */
export default function Lesson() {
  const c = useColors();
  const { lessonId } = useLocalSearchParams<{ lessonId: string }>();
  const queryClient = useQueryClient();
  const lesson = useQuery({ ...orpc.courses.lesson.queryOptions({ input: { lessonId } }), retry: false });
  const complete = useMutation(
    orpc.courses.complete.mutationOptions({
      onSuccess: async (r) => {
        haptics.success();
        await queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
        if (r.nextLessonId) router.replace({ pathname: "/lessons/[lessonId]", params: { lessonId: r.nextLessonId } });
      },
      onError: () => haptics.error(),
    }),
  );
  const watch = useMutation(
    orpc.courses.watch.mutationOptions({
      onSuccess: async (r) => {
        queryClient.setQueryData(orpc.courses.lesson.queryKey({ input: { lessonId: r.lessonId } }), (old) =>
          old ? { ...old, watchedPercent: r.watchedPercent, completed: r.completed, progress: r.progress } : old,
        );
        if (r.completed && !l?.completed) {
          haptics.success();
          await queryClient.invalidateQueries({ queryKey: orpc.courses.key() });
        }
      },
    }),
  );
  const l = lesson.data;
  const bookmark = useSavedToggle("lesson", lessonId, !!l?.bookmarked);
  if (lesson.isError) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: "课时" }} />
        <EmptyState icon="book" title="找不到这个课时" description="它可能已被删除，或者你还没有加入这门课程。" action={{ label: "回到课程", onPress: () => router.replace("/courses") }} />
      </View>
    );
  }
  if (!l) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: "课时" }} />
        <SkeletonRows />
      </View>
    );
  }
  const lock = l.lock ? courseLockText(l.lock) : null;
  const mustWatch = l.watchRequired !== null && l.watchedPercent < l.watchRequired;
  const go = (id: string) => router.replace({ pathname: "/lessons/[lessonId]", params: { lessonId: id } });
  const openCourse = () => router.push({ pathname: "/courses/[courseId]", params: { courseId: l.courseId } });
  const completeLabel = l.nextLessonId ? "完成并继续" : "完成课时";

  /** A video, embed or file: a filled row with its symbol (iOS), a plain row elsewhere. */
  const mediaRow = (b: { id: string; type: "video" | "embed" | "file"; url: string; title?: string | null }) => {
    const label = b.title || (b.type === "video" ? "播放视频" : "打开内容");
    const icon = b.type === "file" ? "doc.fill" : "play.circle.fill";
    if (ios) {
      return (
        <Pressable
          key={b.id}
          accessibilityRole="link"
          onPress={() => Linking.openURL(fileUrl(b.url))}
          style={({ pressed }) => ({ minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, borderCurve: "continuous", backgroundColor: pressed ? c.systemFill : c.secondarySystemBackground })}
        >
          <Symbol name={icon} size={26} color={c.tint} />
          <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, fontWeight: "500", color: c.label }}>
            {label}
          </Text>
          <Symbol name="arrow.up.right" size={13} weight="semibold" color={c.tertiaryLabel} />
        </Pressable>
      );
    }
    return (
      <Pressable key={b.id} accessibilityRole="link" onPress={() => Linking.openURL(fileUrl(b.url))} className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 active:bg-muted">
        <Symbol name={icon} size={18} color={c.label} fallback={b.type === "file" ? "document" : "play-circle"} />
        <Text className="flex-1 font-medium text-foreground">{label}</Text>
      </Pressable>
    );
  };

  return (
    <ScrollView
      contentInsetAdjustmentBehavior={ios ? "automatic" : undefined}
      // Assignment and quiz answers are typed here: lift the field above the keyboard and let a drag dismiss it.
      automaticallyAdjustKeyboardInsets={ios}
      keyboardShouldPersistTaps={ios ? "handled" : undefined}
      keyboardDismissMode={ios ? "interactive" : undefined}
      className={ios ? undefined : "flex-1 bg-background"}
      style={ios ? { flex: 1, backgroundColor: c.systemBackground } : undefined}
      contentContainerClassName={ios ? undefined : "gap-4 p-4 pb-12"}
      contentContainerStyle={ios ? { gap: 20, paddingHorizontal: 20, paddingTop: 8, paddingBottom: 48 } : undefined}
    >
      <Stack.Screen
        options={{
          headerShown: true,
          title: l.courseName,
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={bookmark.saved ? "取消收藏" : "收藏"} accessibilityState={{ selected: bookmark.saved }} hitSlop={8} onPress={bookmark.toggle} className="size-11 items-center justify-center">
              <Symbol name={bookmark.saved ? "bookmark.fill" : "bookmark"} size={20} color={bookmark.saved ? c.tint : c.secondaryLabel} />
            </Pressable>
          ),
        }}
      />
      {ios ? (
        <View style={{ gap: 10 }}>
          <Text selectable accessibilityRole="header" dynamicTypeRamp="title1" style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: c.label }}>
            {l.title}
          </Text>
          <Pressable accessibilityRole="link" accessibilityLabel={`${l.courseName}，已完成 ${l.progress.percent}%`} onPress={openCourse} style={{ gap: 6 }}>
            <ProgressBar percent={l.progress.percent} label="课程进度" />
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
              已完成 {l.progress.percent}%
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text className="text-meta text-muted-foreground" onPress={openCourse}>
            {l.courseName} · 已完成 {l.progress.percent}%
          </Text>
          <Heading>{l.title}</Heading>
        </>
      )}
      {lock ? (
        <RestrictedAction title={lock.title} reason={lock.reason} />
      ) : (
        <>
          {l.blocks?.map((b) => {
            if (b.type === "text") return <RichText key={b.id} doc={b.doc} />;
            if (b.type === "video" && !isVideoPage(b.url))
              return (
                <LessonVideo
                  key={b.id}
                  lessonId={l.id}
                  blockId={b.id}
                  url={b.url}
                  title={b.title}
                  watchedPercent={l.watchedPercent}
                  needsLength={l.durationSeconds === null}
                  onProgress={l.canComplete ? (percent, ended, durationSeconds) => watch.mutate({ lessonId: l.id, percent, ended, durationSeconds }) : undefined}
                  fallback={mediaRow(b)}
                />
              );
            if (b.type === "video" || b.type === "embed" || b.type === "file") return mediaRow(b);
            if (b.type === "quiz")
              return (
                <QuizView key={b.id} lessonId={l.id} block={b} state={l.quizzes.find((q) => q.blockId === b.id)} canTake={l.canComplete || (l.teaches && l.status === "published")} teaches={l.teaches} />
              );
            if (b.type === "assignment") return <AssignmentView key={b.id} lessonId={l.id} block={b} />;
            return null;
          })}
          {!!l.resources?.length &&
            (ios ? (
              <View style={{ gap: 8 }}>
                <Text accessibilityRole="header" dynamicTypeRamp="headline" style={{ fontSize: 17, fontWeight: "600", color: c.label }}>
                  附件与资源
                </Text>
                <View style={{ borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
                  {l.resources.map((r, i) => (
                    <Pressable
                      key={r.id}
                      accessibilityRole="link"
                      onPress={() => Linking.openURL(fileUrl(r.url))}
                      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 11, backgroundColor: pressed ? c.systemFill : undefined, borderTopWidth: i ? 0.5 : 0, borderTopColor: c.separator })}
                    >
                      <Symbol name={r.kind === "file" ? "paperclip" : "link"} size={18} color={c.tint} />
                      <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
                        {r.title}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ) : (
              <View className="gap-2">
                <Text className="font-semibold text-foreground">附件与资源</Text>
                {l.resources.map((r) => (
                  <Pressable key={r.id} accessibilityRole="link" onPress={() => Linking.openURL(fileUrl(r.url))} className="flex-row items-center gap-1.5">
                    <Symbol name={r.kind === "file" ? "paperclip" : "link"} size={16} color={c.tint} />
                    <Text className="shrink text-body text-primary">{r.title}</Text>
                  </Pressable>
                ))}
              </View>
            ))}
          {l.canComplete &&
            (l.completed ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Symbol name="checkmark.circle.fill" size={ios ? 20 : 16} color={c.systemGreen} />
                <Text className="font-medium text-success" style={ios ? { fontSize: 17, fontWeight: "600", color: c.systemGreen } : undefined}>
                  已完成
                </Text>
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {ios ? (
                  <View style={{ flexDirection: "row" }}>
                    <Capsule prominent label={completeLabel} icon="checkmark" disabled={complete.isPending || mustWatch} onPress={() => complete.mutate({ lessonId })} />
                  </View>
                ) : (
                  <Button className="self-start" label={completeLabel} disabled={complete.isPending || mustWatch} onPress={() => complete.mutate({ lessonId })} />
                )}
                {mustWatch && (
                  <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel } : undefined}>
                    这门课程要求看完 {l.watchRequired}% 的视频后才能完成。
                  </Text>
                )}
                {complete.error && (
                  <Text className="text-sm text-destructive" style={ios ? { fontSize: 15, color: c.systemRed } : undefined}>
                    {complete.error.message}
                  </Text>
                )}
              </View>
            ))}
        </>
      )}
      {ios ? (
        (l.prevLessonId || l.nextLessonId) && (
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
            {l.prevLessonId ? <Capsule label="上一课" icon="chevron.left" onPress={() => go(l.prevLessonId!)} /> : <View />}
            {l.nextLessonId && <Capsule label="下一课" icon="chevron.right" onPress={() => go(l.nextLessonId!)} />}
          </View>
        )
      ) : (
        <View className="flex-row justify-between gap-2">
          {l.prevLessonId ? <Button variant="ghost" icon="chevron.left" label="上一课" onPress={() => go(l.prevLessonId!)} /> : <View />}
          {l.nextLessonId && <Button variant="ghost" icon="chevron.right" label="下一课" onPress={() => go(l.nextLessonId!)} />}
        </View>
      )}
      {!lock && l.discussionPostId && (
        <View className={ios ? undefined : "gap-3 border-t border-border pt-4"} style={ios ? { gap: 12, borderTopWidth: 0.5, borderTopColor: c.separator, paddingTop: 20 } : undefined}>
          <Text accessibilityRole="header" className={ios ? undefined : "text-h2 font-semibold text-foreground"} style={ios ? { fontSize: 22, fontWeight: "700", color: c.label } : undefined}>
            讨论
          </Text>
          <Comments postId={l.discussionPostId} disabled={false} />
        </View>
      )}
    </ScrollView>
  );
}
