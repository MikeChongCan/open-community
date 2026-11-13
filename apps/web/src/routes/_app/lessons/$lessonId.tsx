import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, ListTree, MessagesSquare, Pencil } from "lucide-react";
import { useState } from "react";
import { courseLockText } from "@terminus/client";
import { Comments } from "@/components/comments";
import { AssignmentBlockView, QuizBlockView } from "@/components/course-activities";
import { BlockEditor, fromDraftBlocks, LessonBlocks, LessonStateIcon, LessonResources, ResourceEditor, toDraftBlocks, type DraftBlock } from "@/components/course-blocks";
import { inputClass } from "@/components/post-dialogs";
import { RestrictedAction } from "@/components/restricted-action";
import { SaveButton } from "@/components/saved";
import { Button } from "@/components/ui/button";
import { errorCode, orpc } from "@/lib/api";
import { formatDuration, parseDuration, type CourseDetail, type LessonDetail, type LessonResource } from "@/lib/courses";
import { ImageUploadField } from "@/components/uploads";
import { PageSkeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/lessons/$lessonId")({
  validateSearch: (search: Record<string, unknown>): { edit?: boolean } => ({ edit: search.edit === true || search.edit === "true" ? true : undefined }),
  component: LessonPage,
});

/**
 * A lesson (design v0.4 "课程课时"): the course outline beside it, the blocks, "完成并继续", resources and the
 * lesson's discussion. Locked lessons show why (a RestrictedAction). Instructors edit it in place.
 */
function LessonPage() {
  const { lessonId } = Route.useParams();
  const { edit } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // The outline is open beside the lesson on wide screens and folded away on phones; either way one tap flips it.
  const [outlineOpen, setOutlineOpen] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches);
  const lesson = useQuery({ ...orpc.courses.lesson.queryOptions({ input: { lessonId } }), retry: false });
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId: lesson.data?.courseId ?? "" } }), enabled: !!lesson.data });
  const invalidate = () => queryClient.invalidateQueries();
  const complete = useMutation(
    orpc.courses.complete.mutationOptions({
      onSuccess: (r) => {
        invalidate();
        if (r.nextLessonId) navigate({ to: "/lessons/$lessonId", params: { lessonId: r.nextLessonId } });
      },
    }),
  );
  const uncomplete = useMutation(orpc.courses.uncomplete.mutationOptions({ onSuccess: invalidate }));
  const watch = useMutation(orpc.courses.watch.mutationOptions({ onSuccess: (r) => r.completed && invalidate() }));

  if (lesson.isError) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">{errorCode(lesson.error) === "FORBIDDEN" ? "这是私密课程" : "找不到这个课时"}</h1>
        <p className="text-sm text-muted-foreground">{errorCode(lesson.error) === "FORBIDDEN" ? "讲师或管理员为你开通后就能学习。" : "它可能还没发布，或者已被删除。"}</p>
        <Link to="/courses" className="text-sm text-accent-foreground hover:underline">
          回到课程目录
        </Link>
      </div>
    );
  }
  if (!lesson.data) return <PageSkeleton />;
  const l = lesson.data;
  const editing = !!edit && (l.canEdit || l.teaches);

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
      {course.data && outlineOpen && <Outline course={course.data} currentId={l.id} />}
      <article className="min-w-0 flex-1 space-y-6">
        <div className="flex items-center justify-between gap-2">
          <Link to="/courses/$courseId" params={{ courseId: l.courseId }} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
            <ArrowLeft className="size-4" /> {l.courseName}
          </Link>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" aria-expanded={outlineOpen} aria-controls="lesson-outline" onClick={() => setOutlineOpen((o) => !o)}>
              <ListTree /> {outlineOpen ? "收起目录" : "课程目录"}
            </Button>
            <SaveButton kind="lesson" id={l.id} bookmarked={l.bookmarked} />
            {(l.canEdit || l.teaches) && (
              <Button variant={editing ? "default" : "outline"} size="sm" onClick={() => navigate({ to: ".", search: { edit: editing ? undefined : true } })}>
                <Pencil /> {editing ? "退出编辑" : "编辑课时"}
              </Button>
            )}
          </div>
        </div>
        {editing ? (
          <LessonEditor lesson={l} />
        ) : (
          <>
            <header className="space-y-1">
              <h1 className="font-heading text-title">{l.title}</h1>
              <p className="text-xs text-muted-foreground">
                {l.status === "draft" && "草稿 · "}
                {l.isPreview && "免费试看 · "}
                课程进度 {l.progress.percent}%
              </p>
            </header>
            {l.lock ? (
              <LockedLesson lesson={l} />
            ) : (
              <>
                <LessonBlocks
                  blocks={l.blocks ?? []}
                  onVideoProgress={l.canComplete ? (percent, ended) => watch.mutate({ lessonId: l.id, percent, ended }) : undefined}
                  renderActivity={(block) =>
                    block.type === "quiz" ? (
                      <QuizBlockView lessonId={l.id} block={block} state={l.quizzes.find((q) => q.blockId === block.id)} canTake={l.canComplete || (l.teaches && l.status === "published")} teaches={l.teaches} />
                    ) : (
                      <AssignmentBlockView lessonId={l.id} courseId={l.courseId} block={block} />
                    )
                  }
                />
                <LessonResources resources={l.resources ?? []} />
                {l.discussionPostId && (
                  <section className="space-y-3">
                    <h2 className="flex items-center gap-2 text-sm font-semibold">
                      <MessagesSquare className="size-4" /> 课时讨论
                      <Link to="/posts/$postId" params={{ postId: l.discussionPostId }} className="text-xs font-normal text-accent-foreground hover:underline">
                        打开帖子
                      </Link>
                    </h2>
                    <Comments postId={l.discussionPostId} disabled={false} />
                  </section>
                )}
                <CompleteBar
                  lesson={l}
                  onComplete={() => complete.mutate({ lessonId: l.id })}
                  onUncomplete={() => uncomplete.mutate({ lessonId: l.id })}
                  pending={complete.isPending || uncomplete.isPending}
                  error={complete.error?.message}
                />
              </>
            )}
          </>
        )}
      </article>
    </div>
  );
}

/** The course outline beside the lesson: sections, lessons with their state, the current one highlighted. */
function Outline({ course: c, currentId }: { course: CourseDetail; currentId: string }) {
  return (
    <nav id="lesson-outline" className="max-h-[55dvh] shrink-0 space-y-4 overflow-y-auto rounded-2xl border p-3 lg:sticky lg:top-20 lg:max-h-[calc(100dvh-7rem)] lg:w-64 lg:self-start lg:border-0 lg:p-0" aria-label="课程目录">
      <div className="space-y-1.5">
        <p className="font-heading text-body">{c.name}</p>
        <div className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full bg-success" style={{ width: `${c.progress.percent}%` }} />
        </div>
        <p className="text-xs text-muted-foreground">
          已完成 {c.progress.completed} / {c.progress.total} 课时
        </p>
      </div>
      {c.sections.map((s) => (
        <div key={s.id} className="space-y-0.5">
          <p className="px-2 text-xs font-medium text-muted-foreground">{s.title}</p>
          {s.lessons.map((x) => (
            <Link
              key={x.id}
              to="/lessons/$lessonId"
              params={{ lessonId: x.id }}
              className={`flex min-h-9 items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${x.id === currentId ? "bg-accent font-medium text-accent-foreground" : "hover:bg-muted"} ${x.lock ? "text-muted-foreground" : ""}`}
            >
              <LessonStateIcon lesson={x} />
              {x.thumbnailUrl && <img src={x.thumbnailUrl} alt="" loading="lazy" className="aspect-video w-12 shrink-0 rounded border object-cover" />}
              <span className="min-w-0 flex-1 truncate">{x.title}</span>
              {x.durationSeconds ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatDuration(x.durationSeconds)}</span> : null}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

function LockedLesson({ lesson: l }: { lesson: LessonDetail }) {
  const navigate = useNavigate();
  const lock = l.lock!;
  const text = courseLockText(lock);
  const action =
    lock.kind === "sequential" || lock.kind === "quiz"
      ? { label: lock.kind === "quiz" ? "去完成测验" : "去完成上一课", onClick: () => navigate({ to: "/lessons/$lessonId", params: { lessonId: lock.lessonId } }) }
      : lock.kind === "level"
        ? { label: "看看怎么升级", onClick: () => navigate({ to: "/leaderboard" }) }
        : { label: "回到课程", onClick: () => navigate({ to: "/courses/$courseId", params: { courseId: l.courseId } }) };
  return <RestrictedAction title={text.title} reason={text.reason} blocked="查看课时" action={action} />;
}

/** "完成并继续", or the completed state with undo; with the watch rule, the reason next to the disabled button. */
function CompleteBar({
  lesson: l,
  onComplete,
  onUncomplete,
  pending,
  error,
}: {
  lesson: LessonDetail;
  onComplete: () => void;
  onUncomplete: () => void;
  pending: boolean;
  error?: string;
}) {
  const navigate = useNavigate();
  if (!l.canComplete) return null;
  const mustWatch = l.watchRequired !== null && l.watchedPercent < l.watchRequired && !l.completed;
  const gate = l.quizzes.find((q) => q.gate && !q.passed);
  return (
    <div className="sticky bottom-[calc(56px+env(safe-area-inset-bottom))] z-20 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background/95 px-4 py-3 backdrop-blur md:bottom-0 md:mx-0 md:rounded-2xl md:border md:px-4">
      {l.completed ? (
        <>
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-success">
            <Check className="size-4" /> 已完成
          </span>
          <Button variant="ghost" size="sm" disabled={pending} onClick={onUncomplete}>
            标记为未完成
          </Button>
          {l.nextLessonId && (
            <Button size="sm" className="ml-auto" onClick={() => navigate({ to: "/lessons/$lessonId", params: { lessonId: l.nextLessonId! } })}>
              下一课
            </Button>
          )}
        </>
      ) : (
        <>
          <Button disabled={pending || mustWatch || !!gate} onClick={onComplete}>
            {l.nextLessonId ? "完成并继续" : "完成课时"}
          </Button>
          {gate && <span className="text-sm text-muted-foreground">通过本课测验（{gate.passPercent} 分及格）后可以完成</span>}
          {mustWatch && (
            <span className="text-sm text-muted-foreground">
              看完 {l.watchRequired}% 的视频后可以完成（已看 {l.watchedPercent}%）
            </span>
          )}
        </>
      )}
      {error && <p className="w-full text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** Edits a lesson in place: title, free preview, blocks, resources, discussion, publish and delete. */
function LessonEditor({ lesson: l }: { lesson: LessonDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState(l.title);
  const [isPreview, setIsPreview] = useState(l.isPreview);
  const [duration, setDuration] = useState(formatDuration(l.durationSeconds) ?? "");
  const [thumbnail, setThumbnail] = useState(l.thumbnailUrl ?? "");
  const parsedDuration = parseDuration(duration);
  const [blocks, setBlocks] = useState<DraftBlock[]>(() => toDraftBlocks(l.blocks ?? []));
  const [resources, setResources] = useState<LessonResource[]>(l.resources ?? []);
  const [postId, setPostId] = useState(l.discussionPostId ?? "");
  const [discussionSpace, setDiscussionSpace] = useState("");
  const [saved, setSaved] = useState(false);
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const postSpaces = sidebar.data?.spaces.filter((s) => s.type === "posts") ?? [];
  const opts = { onSuccess: () => (queryClient.invalidateQueries(), setSaved(true)) };
  const save = useMutation(orpc.courses.updateLesson.mutationOptions(opts));
  const publish = useMutation(orpc.courses.publish.mutationOptions(opts));
  const discussion = useMutation(orpc.courses.createDiscussion.mutationOptions({ onSuccess: (r) => (setPostId(r.discussionPostId ?? ""), queryClient.invalidateQueries()) }));
  const remove = useMutation(orpc.courses.deleteLesson.mutationOptions({ onSuccess: () => navigate({ to: "/courses/$courseId", params: { courseId: l.courseId } }) }));
  const error = save.error ?? publish.error ?? discussion.error ?? remove.error;
  const doSave = () =>
    save.mutate({
      lessonId: l.id,
      title,
      isPreview,
      durationSeconds: parsedDuration ?? null,
      thumbnailUrl: thumbnail || null,
      blocks: fromDraftBlocks(blocks),
      resources: resources.filter((r) => r.title.trim() && r.url.trim()),
      discussionPostId: postId.trim() || null,
    });

  return (
    <div className="space-y-5" onChange={() => setSaved(false)}>
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
        <span className="flex-1">{l.status === "draft" ? "草稿：学员看不到" : "已发布"}</span>
        {l.canEdit && (
          <Button size="sm" variant={l.status === "draft" ? "default" : "outline"} disabled={publish.isPending} onClick={() => publish.mutate({ courseId: l.courseId, lessonIds: [l.id], publish: l.status === "draft" })}>
            {l.status === "draft" ? "发布" : "转为草稿"}
          </Button>
        )}
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">标题</span>
        <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">时长</span>
          <input className={inputClass} inputMode="numeric" placeholder="18:42（留空则按视频时长）" value={duration} onChange={(e) => setDuration(e.target.value)} aria-invalid={parsedDuration === undefined} />
          {parsedDuration === undefined && <span className="block text-xs text-destructive">请填写 分:秒，例如 18:42。</span>}
        </label>
        <div className="space-y-1 text-sm">
          <span className="text-muted-foreground">缩略图</span>
          <ImageUploadField value={thumbnail} onChange={(u) => (setThumbnail(u), setSaved(false))} target={{ purpose: "cover", spaceId: l.courseId }} shape="wide" hint="显示在课程目录里" />
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={isPreview} onChange={(e) => setIsPreview(e.target.checked)} />
        <span>
          免费试看
          <span className="block text-xs text-muted-foreground">还没开通课程的成员也能看这一课。</span>
        </span>
      </label>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">内容</h2>
        <BlockEditor courseId={l.courseId} blocks={blocks} onChange={(b) => (setBlocks(b), setSaved(false))} />
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">附件与资源</h2>
        <ResourceEditor resources={resources} onChange={(r) => (setResources(r), setSaved(false))} />
      </section>
      {l.canEdit && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">课时讨论</h2>
          <p className="text-xs text-muted-foreground">绑定一篇社区帖子作为这一课的讨论区；帖子保留它所在空间的权限。</p>
          <input className={inputClass} placeholder="帖子 ID（可选）" value={postId} onChange={(e) => setPostId(e.target.value)} />
          <div className="flex gap-2">
            <select className={inputClass} value={discussionSpace} onChange={(e) => setDiscussionSpace(e.target.value)}>
              <option value="">在空间里新建讨论帖…</option>
              {postSpaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.emoji ?? "#"} {s.name}
                </option>
              ))}
            </select>
            <Button variant="outline" disabled={!discussionSpace || discussion.isPending} onClick={() => discussion.mutate({ lessonId: l.id, spaceId: discussionSpace })}>
              新建
            </Button>
          </div>
        </section>
      )}
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={save.isPending || !title.trim() || parsedDuration === undefined} onClick={doSave}>
          保存
        </Button>
        {saved && <span className="text-sm text-muted-foreground">已保存</span>}
        {l.canEdit && (
          <Button variant="ghost" className="ml-auto text-destructive" disabled={remove.isPending} onClick={() => confirm("删除这个课时？学员的完成记录也会删除。") && remove.mutate({ lessonId: l.id })}>
            删除课时
          </Button>
        )}
      </div>
    </div>
  );
}
