import { useState } from "react";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { Linking, Pressable, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { courseLockText, formatNumber, type Client } from "@terminus/client";
import { baseUrl, orpc, webUrl } from "@/lib/api";
import { followingCourse, lessonPlace } from "@/lib/courses";
import { ownFilePath } from "@/lib/files";
import { FileRow } from "@/components/file-row";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { RADIUS } from "@/lib/style";
import { RevealHighlight } from "@/components/comment-hooks";
import { CommentBar, Comments } from "@/components/comments";
import { DiscussionFrame, useDiscussion } from "@/components/discussion";
import { HostedLessonVideo, isVideoPage, LessonVideo } from "@/components/lesson-video";
import { AssignmentView, QuizView } from "@/components/course-activities";
import { ProgressBar } from "@/components/inset-grouped";
import { RichText } from "@/components/rich-text";
import { useSavedToggle } from "@/components/saved-hooks";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, ErrorState, Heading, RestrictedAction, SkeletonRows } from "@/components/ui";
import { isGone, pageError } from "@/lib/screen-state";

const ios = process.env.EXPO_OS === "ios";

/** Past the last lesson: what is left, else the certificate, else the next course. */
function AfterCourse({ outline, following, go }: { outline?: Awaited<ReturnType<Client["courses"]["get"]>>; following?: { id: string; name: string }; go: (lessonId: string) => void }) {
  const { t } = useLingui();
  if (!outline) return null;
  const left = lessonPlace(outline.sections, outline.nextLessonId);
  const code = outline.certificate?.code;
  const title = left?.lesson.title;
  const name = following?.name;
  const action =
    left && outline.progress.completed < outline.progress.total
      ? { label: t`Continue: ${title}`, onPress: () => go(left.lesson.id) }
      : code
        ? { label: t`View certificate`, onPress: () => void Linking.openURL(`${webUrl}/certificates/${code}`) }
        : following
          ? { label: t`Next course: ${name}`, onPress: () => router.replace({ pathname: "/courses/[courseId]", params: { courseId: following.id } }) }
          : null;
  if (!action) return null;
  return (
    <View style={{ flexDirection: "row" }}>
      <Button className="flex-1" label={action.label} onPress={action.onPress} />
    </View>
  );
}

/**
 * The lesson reader: text, videos (files play in the app and report progress; YouTube, Vimeo, Bilibili and embeds
 * open outside), files, quizzes, assignments, resources, "Complete and continue" and the lesson's discussion.
 */
export default function Lesson() {
  const { t } = useLingui();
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
  const { inputRef, reply, reveal, scroll, section, writing, marked, onSent } = useDiscussion(l?.discussionPostId ?? "");
  const [barHeight, setBarHeight] = useState(0);
  const insets = useSafeAreaInsets();
  const bookmark = useSavedToggle("lesson", lessonId, !!l?.bookmarked);
  // The outline gives the lesson its number, and says what follows the last one.
  const outline = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId: l?.courseId ?? "" } }), enabled: !!l });
  const atEnd = !!l && !l.nextLessonId && (l.completed || !l.canComplete);
  const courses = useQuery({ ...orpc.courses.list.queryOptions({ input: { filter: "all" } }), enabled: atEnd });
  const failed = pageError(lesson);
  if (failed) {
    if ((lesson.error as { data?: { reason?: string } }).data?.reason === "COURSE_LOCK_PAID") {
      const paid = courseLockText({ kind: "paid" });
      return (
        <View className="flex-1 bg-background p-4" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
          <Stack.Screen options={{ headerShown: true, title: t`Lesson` }} />
          <RestrictedAction title={paid.title} reason={paid.reason} />
        </View>
      );
    }
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: t`Lesson` }} />
        {isGone(failed) ? (
          <EmptyState icon="book" title={t`Lesson not found`} description={t`It may have been deleted, or you haven't joined this course yet.`} action={{ label: t`Back to courses`, onPress: () => router.replace("/courses") }} />
        ) : (
          <ErrorState error={failed} onRetry={() => void lesson.refetch()} />
        )}
      </View>
    );
  }
  if (!l) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: t`Lesson` }} />
        <SkeletonRows of={lesson} />
      </View>
    );
  }
  const lock = l.lock ? courseLockText(l.lock) : null;
  const mustWatch = l.watchRequired !== null && l.watchedPercent < l.watchRequired;
  const go = (id: string) => router.replace({ pathname: "/lessons/[lessonId]", params: { lessonId: id } });
  const openCourse = () => router.push({ pathname: "/courses/[courseId]", params: { courseId: l.courseId } });
  const place = outline.data ? lessonPlace(outline.data.sections, l.id) : null;
  const number = place?.number;
  const total = place?.total;
  const placeText = place ? t`Lesson ${number} of ${total}` : "";
  // Going on without finishing does not count: offered only once this one is done, or cannot be done.
  const nextId = l.completed || !l.canComplete ? l.nextLessonId : null;
  const completeLabel = l.nextLessonId ? t`Complete and continue` : t`Complete lesson`;
  const course = l.courseName;
  const percent = formatNumber(l.progress.percent / 100, { style: "percent", maximumFractionDigits: 0 });
  const done = t`${percent} complete`;
  const required = formatNumber((l.watchRequired ?? 0) / 100, { style: "percent", maximumFractionDigits: 0 });

  /** A video, embed or file: a filled row with its symbol (iOS), a plain row elsewhere. An upload opens in the app. */
  const mediaRow = (b: { id: string; type: "video" | "embed" | "file"; url: string; title?: string | null }) => {
    const label = b.title || (b.type === "video" ? t`Play video` : t`Open content`);
    const icon = b.type === "file" ? "doc.fill" : "play.circle.fill";
    const upload = ownFilePath(b.url, baseUrl) !== null;
    if (ios) {
      return (
        <FileRow
          key={b.id}
          url={b.url}
          name={b.title}
          style={({ pressed }) => ({ minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: pressed ? c.systemFill : c.secondarySystemBackground })}
        >
          {(progress) => (
            <>
              <Symbol name={icon} size={26} color={c.secondaryLabel} />
              <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, fontWeight: "500", color: c.label }}>
                {label}
              </Text>
              {progress ?? <Symbol name={upload ? "square.and.arrow.down" : "arrow.up.right"} size={13} weight="semibold" color={c.tertiaryLabel} />}
            </>
          )}
        </FileRow>
      );
    }
    return (
      <FileRow key={b.id} url={b.url} name={b.title} className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border px-3 py-3 active:bg-muted">
        {(progress) => (
          <>
            <Symbol name={icon} size={18} color={c.label} fallback={b.type === "file" ? "document" : "play-circle"} />
            <Text className="flex-1 font-medium text-foreground">{label}</Text>
            {progress}
          </>
        )}
      </FileRow>
    );
  };

  const talk = lock ? null : l.discussionPostId;
  const barSpace = (barHeight || 64 + Math.max(insets.bottom, 12)) + 16;
  return (
    <DiscussionFrame>
    <ScrollView
      {...scroll}
      contentInsetAdjustmentBehavior={ios ? "automatic" : undefined}
      // Assignment and quiz answers are typed here: lift the field above the keyboard and let a drag dismiss it.
      automaticallyAdjustKeyboardInsets={ios}
      keyboardShouldPersistTaps={ios ? "handled" : undefined}
      keyboardDismissMode={ios ? "interactive" : undefined}
      className={ios ? undefined : "flex-1 bg-background"}
      style={ios ? { flex: 1, backgroundColor: c.systemBackground } : undefined}
      contentContainerClassName={ios ? undefined : talk ? "gap-4 p-4 pb-6" : "gap-4 p-4 pb-12"}
      contentContainerStyle={ios ? { gap: 20, paddingHorizontal: 20, paddingTop: 8, paddingBottom: talk ? barSpace : 48 } : undefined}
    >
      <Stack.Screen
        options={{
          headerShown: true,
          title: l.courseName,
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityLabel={bookmark.saved ? t`Unsave` : t({ message: "Save", context: "bookmark" })} accessibilityState={{ selected: bookmark.saved }} hitSlop={8} onPress={bookmark.toggle} className="size-11 items-center justify-center">
              <Symbol name={bookmark.saved ? "bookmark.fill" : "bookmark"} size={20} color={bookmark.saved ? c.tint : c.secondaryLabel} />
            </Pressable>
          ),
        }}
      />
      {ios ? (
        <View style={{ gap: 10 }}>
          {!!placeText && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, marginBottom: -6, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
              {placeText}
            </Text>
          )}
          <Text selectable accessibilityRole="header" dynamicTypeRamp="title1" style={{ fontSize: 28, lineHeight: 34, fontWeight: "700", color: c.label }}>
            {l.title}
          </Text>
          <Pressable accessibilityRole="link" accessibilityLabel={t`${course}, ${percent} complete`} onPress={openCourse} style={{ gap: 6 }}>
            <ProgressBar percent={l.progress.percent} label={t`Course progress`} />
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
              {done}
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text className="text-meta text-muted-foreground" onPress={openCourse}>
            {l.courseName} · {done}
          </Text>
          {!!placeText && <Text className="text-meta text-muted-foreground">{placeText}</Text>}
          <Heading>{l.title}</Heading>
        </>
      )}
      {lock ? (
        <RestrictedAction title={lock.title} reason={lock.reason} />
      ) : (
        <>
          {l.blocks?.map((b) => {
            if (b.type === "text") return <RichText key={b.id} doc={b.doc} />;
            if (b.type === "video" && b.videoId)
              return (
                <HostedLessonVideo
                  key={b.id}
                  videoId={b.videoId}
                  lessonId={l.id}
                  blockId={b.id}
                  title={b.title}
                  watchedPercent={l.watchedPercent}
                  needsLength={l.durationSeconds === null}
                  onProgress={l.canComplete ? (percent, ended, durationSeconds) => watch.mutate({ lessonId: l.id, percent, ended, durationSeconds }) : undefined}
                />
              );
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
                  {t`Attachments and resources`}
                </Text>
                <View style={{ borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
                  {l.resources.map((r, i) => (
                    <FileRow
                      key={r.id}
                      url={r.url}
                      name={r.title}
                      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 11, backgroundColor: pressed ? c.systemFill : undefined, borderTopWidth: i ? 0.5 : 0, borderTopColor: c.separator })}
                    >
                      {(progress) => (
                        <>
                          <Symbol name={r.kind === "file" ? "paperclip" : "link"} size={18} color={c.secondaryLabel} />
                          <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
                            {r.title}
                          </Text>
                          {progress}
                        </>
                      )}
                    </FileRow>
                  ))}
                </View>
              </View>
            ) : (
              <View className="gap-2">
                <Text className="font-semibold text-foreground">{t`Attachments and resources`}</Text>
                {l.resources.map((r) => (
                  <FileRow key={r.id} url={r.url} name={r.title} className="min-h-11 flex-row items-center gap-1.5">
                    {(progress) => (
                      <>
                        <Symbol name={r.kind === "file" ? "paperclip" : "link"} size={16} color={c.tint} />
                        <Text className="shrink text-body text-primary">{r.title}</Text>
                        {progress}
                      </>
                    )}
                  </FileRow>
                ))}
              </View>
            ))}
          {l.canComplete &&
            (l.completed ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Symbol name="checkmark.circle.fill" size={ios ? 20 : 16} color={c.systemGreen} />
                <Text className="font-medium text-success" style={ios ? { fontSize: 17, fontWeight: "600", color: c.systemGreen } : undefined}>
                  {t({ message: "Completed", context: "lesson status" })}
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
                    {t`This course requires watching ${required} of the video before you can complete the lesson.`}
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
      {atEnd && !lock && <AfterCourse outline={outline.data} following={followingCourse(courses.data?.items ?? [], l.courseId)} go={go} />}
      {ios ? (
        (l.prevLessonId || nextId) && (
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
            {l.prevLessonId ? <Capsule label={t`Previous lesson`} icon="chevron.left" onPress={() => go(l.prevLessonId!)} /> : <View />}
            {nextId && <Capsule label={t`Next lesson`} icon="chevron.right" onPress={() => go(nextId)} />}
          </View>
        )
      ) : (
        <View className="flex-row justify-between gap-2">
          {l.prevLessonId ? <Button variant="ghost" icon="chevron.left" label={t`Previous lesson`} onPress={() => go(l.prevLessonId!)} /> : <View />}
          {nextId && <Button variant="ghost" icon="chevron.right" label={t`Next lesson`} onPress={() => go(nextId)} />}
        </View>
      )}
      {!lock && l.discussionPostId && (
        // "Comments" heads the discussion, as on a post and an event.
        <View className={ios ? undefined : "border-t border-border pt-4"} style={ios ? { borderTopWidth: 0.5, borderTopColor: c.separator, paddingTop: 20 } : undefined}>
          <View ref={section} collapsable={false} style={ios ? { marginHorizontal: -20 } : { marginHorizontal: -16 }}>
            <RevealHighlight value={reveal}>
              <Comments postId={l.discussionPostId} disabled={false} highlightId={marked} onReply={reply} />
            </RevealHighlight>
          </View>
        </View>
      )}
    </ScrollView>
    {talk ? <CommentBar postId={talk} inputRef={inputRef} autoFocus={writing} onHeight={setBarHeight} onSent={onSent} /> : null}
    </DiscussionFrame>
  );
}
