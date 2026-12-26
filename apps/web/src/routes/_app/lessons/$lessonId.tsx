import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeft, Check, ChevronLeft, ListTree, MessagesSquare, Pencil } from "lucide-react";
import { useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { courseLockText } from "@terminus/client";
import { Comments } from "@/components/comments";
import { AssignmentBlockView, QuizBlockView } from "@/components/course-activities";
import { BlockEditor, fromDraftBlocks, LessonBlocks, LessonStateIcon, LessonResources, ResourceEditor, toDraftBlocks, type DraftBlock } from "@/components/course-blocks";
import { DetailState } from "@/components/detail-state";
import { inputClass } from "@/components/post-dialogs";
import { RestrictedAction } from "@/components/restricted-action";
import { SaveButton } from "@/components/saved";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { CourseProgress } from "@/components/course-progress";
import { cn } from "@/lib/utils";
import { errorCode, orpc, isMissing } from "@/lib/api";
import { paidLockCourseId, planPrice, useBuyCourse } from "@/lib/commerce";
import { formatDuration, lessonPosition, parseDuration, type CourseDetail, type LessonDetail, type LessonResource } from "@/lib/courses";
import { ImageUploadField } from "@/components/uploads";
import { PageSkeleton, QueryState } from "@/components/ui/states";
import { currentClass } from "@/components/ui/selected";
import { askToConfirm } from "@/components/ui/confirm-dialog";

export const Route = createFileRoute("/_app/lessons/$lessonId")({
  validateSearch: (search: Record<string, unknown>): { edit?: boolean } => ({ edit: search.edit === true || search.edit === "true" ? true : undefined }),
  component: LessonPage,
});

/**
 * A lesson: the outline with the member's progress beside it from lg (a button away below), then the lesson itself, the bar
 * to the previous and next one, and the discussion. Locked lessons show why (a RestrictedAction). Instructors edit it in place.
 */
function LessonPage() {
  const { t } = useLingui();
  const { lessonId } = Route.useParams();
  const { edit } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Below lg the outline is a dialog.
  const [outlineOpen, setOutlineOpen] = useState(false);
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

  const paidCourseId = lesson.isError ? paidLockCourseId(lesson.error) : undefined;
  if (paidCourseId !== undefined) return <DetailState kind="lesson"><PaidLessonLock courseId={paidCourseId} /></DetailState>;
  if (isMissing(lesson.error)) {
    return (
      <DetailState kind="lesson">
        <div className="space-y-2 py-16 text-center">
          <h1 className="text-title">{errorCode(lesson.error) === "FORBIDDEN" ? t`This is a private course` : t`Lesson not found`}</h1>
          <p className="text-sm text-muted-foreground">{errorCode(lesson.error) === "FORBIDDEN" ? t`You can start once an instructor or admin gives you access.` : t`It may not be published yet, or it was deleted.`}</p>
          <Link to="/courses" className="text-sm text-accent-foreground hover:underline max-shell:hidden">
            <Trans>Back to the course catalog</Trans>
          </Link>
        </div>
      </DetailState>
    );
  }
  if (!lesson.data) return <DetailState kind="lesson"><QueryState query={lesson} skeleton={<PageSkeleton />} /></DetailState>;
  const l = lesson.data;
  const editing = !!edit && (l.canEdit || l.teaches);

  const position = course.data ? lessonPosition(course.data, l.id) : null;
  const number = position?.number;
  const total = position?.total;
  const duration = formatDuration(l.durationSeconds);
  const facts = [l.status === "draft" ? t`Draft` : null, l.isPreview ? t`Free preview` : null, duration].filter(Boolean);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-x-8 lg:grid-cols-[280px_minmax(0,760px)] lg:justify-center">
      <aside className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] self-start overflow-y-auto pb-4 lg:block">
        {course.data && <Outline course={course.data} currentId={l.id} heading />}
      </aside>
      <article className="min-w-0 space-y-6">
        <div className="flex items-center gap-1">
          <Link to="/courses/$courseId" params={{ courseId: l.courseId }} aria-label={t`Back to the course`} className={buttonVariants({ variant: "ghost", size: "icon", className: "-ml-2 lg:hidden" })}>
            <ArrowLeft />
          </Link>
          <p className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
            {position && (
              <Trans>
                Lesson {number} of {total}
              </Trans>
            )}
          </p>
          {course.data && (
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label={t`Course outline`} aria-haspopup="dialog" onClick={() => setOutlineOpen(true)}>
              <ListTree />
            </Button>
          )}
          <SaveButton kind="lesson" id={l.id} bookmarked={l.bookmarked} />
          {(l.canEdit || l.teaches) && (
            <Button variant={editing ? "default" : "outline"} size="sm" onClick={() => navigate({ to: ".", search: { edit: editing ? undefined : true } })}>
              <Pencil /> <span className="max-sm:sr-only">{editing ? t`Stop editing` : t`Edit lesson`}</span>
            </Button>
          )}
        </div>
        {editing ? (
          <LessonEditor lesson={l} />
        ) : (
          <>
            <header className="space-y-1">
              <h1 className="font-sans text-title font-semibold text-balance wrap-anywhere">{l.title}</h1>
              {facts.length > 0 && <p className="text-meta text-muted-foreground">{facts.join(" · ")}</p>}
            </header>
            {l.lock ? (
              <LockedLesson lesson={l} />
            ) : (
              <>
                <LessonBlocks
                  blocks={l.blocks ?? []}
                  lessonId={l.id}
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
                <LessonBar
                  lesson={l}
                  onComplete={() => complete.mutate({ lessonId: l.id })}
                  onUncomplete={() => uncomplete.mutate({ lessonId: l.id })}
                  pending={complete.isPending || uncomplete.isPending}
                  error={complete.error?.message}
                />
                {l.discussionPostId && (
                  <section className="space-y-3 pt-2">
                    <h2 className="flex items-center gap-2 text-sm font-semibold">
                      <MessagesSquare className="size-4 shrink-0" /> <Trans>Lesson discussion</Trans>
                      <Link to="/posts/$postId" params={{ postId: l.discussionPostId }} className="text-meta font-normal text-accent-foreground hover:underline">
                        <Trans>Open post</Trans>
                      </Link>
                    </h2>
                    <Comments postId={l.discussionPostId} disabled={false} />
                  </section>
                )}
              </>
            )}
          </>
        )}
      </article>
      {outlineOpen && course.data && (
        <Dialog open onOpenChange={setOutlineOpen} title={course.data.name}>
          <Outline course={course.data} currentId={l.id} />
        </Dialog>
      )}
    </div>
  );
}

/** A lesson in a paid course the member has not bought: why, the price and the way to buy (free-preview lessons stay open). */
function PaidLessonLock({ courseId }: { courseId: string | null }) {
  const { t } = useLingui();
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId: courseId ?? "" } }), enabled: !!courseId, retry: false });
  const buy = useBuyCourse();
  const purchase = course.data?.purchase;
  // One button: the first way to pay (the one-time price when there is one); the course page offers every plan.
  const first = purchase?.options?.[0] ?? null;
  const price = first ? planPrice(first.priceDisplay, first.interval) : (purchase?.priceDisplay ?? "");
  const redirecting = buy.isSuccess && !!buy.data.url;
  return (
    <div className="mx-auto max-w-lg space-y-4 py-12">
      <RestrictedAction
        title={t`Paid course`}
        reason={t`Buy the course to take this lesson. Lessons marked free preview are open now.`}
        action={
          courseId && purchase && !purchase.owned && purchase.purchasable
            ? { label: buy.isPending || redirecting ? t`Going to checkout…` : t`Buy now · ${price}`, onClick: () => buy.mutate({ courseId, planId: first?.planId ?? null }), disabled: buy.isPending || redirecting }

            : undefined
        }
      >
        {purchase && !purchase.purchasable && <p className="text-sm text-muted-foreground">
            <Trans>Not available for purchase yet</Trans>
          </p>}
        {buy.error && <p className="text-sm text-destructive">{buy.error.message}</p>}
        {purchase?.purchasable && (
          <p className="text-meta text-muted-foreground">
            <Trans>
              Payments are handled by Stripe ·{" "}
              <a href="/refund" className="hover:underline">
                Refund policy
              </a>
            </Trans>
          </p>
        )}
        {courseId ? (
          <Link to="/courses/$courseId" params={{ courseId }} className="inline-block text-sm text-accent-foreground hover:underline">
            <Trans>View course</Trans>
          </Link>
        ) : (
          // Below lg a lesson has no navigation around it, so this screen needs its own way out.
          <Link to="/courses" className="inline-block text-sm text-accent-foreground hover:underline">
            <Trans>Back to the course catalog</Trans>
          </Link>
        )}
      </RestrictedAction>
    </div>
  );
}

/** The course outline: progress, then sections and their lessons with state, the current one filled. */
function Outline({ course: c, currentId, heading }: { course: CourseDetail; currentId: string; heading?: boolean }) {
  const { t } = useLingui();
  return (
    <nav className="space-y-4" aria-label={t`Course outline`}>
      <div className="space-y-2">
        {heading && (
          <Link to="/courses/$courseId" params={{ courseId: c.id }} className="block text-body font-semibold wrap-anywhere hover:underline">
            {c.name}
          </Link>
        )}
        <CourseProgress progress={c.progress} />
      </div>
      {c.sections.map((s) => (
        <div key={s.id} className="space-y-0.5">
          <p className="px-2 text-meta font-medium text-muted-foreground">{s.title}</p>
          {s.lessons.map((x) => (
            <Link
              key={x.id}
              to="/lessons/$lessonId"
              params={{ lessonId: x.id }}
              aria-current={x.id === currentId ? "page" : undefined}
              className={cn(
                "flex min-h-10 items-center gap-2 rounded-lg px-2 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                x.id === currentId ? currentClass : cn("hover:bg-muted", x.lock && "text-muted-foreground"),
              )}
            >
              <LessonStateIcon lesson={x} />
              {x.thumbnailUrl && <img src={x.thumbnailUrl} alt="" loading="lazy" className="aspect-video w-12 shrink-0 rounded border object-cover" />}
              <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{x.title}</span>
              {x.durationSeconds ? <span className={cn("shrink-0 text-meta tabular-nums", x.id !== currentId && "text-muted-foreground")}>{formatDuration(x.durationSeconds)}</span> : null}
            </Link>
          ))}
        </div>
      ))}
    </nav>
  );
}

function LockedLesson({ lesson: l }: { lesson: LessonDetail }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const lock = l.lock!;
  const text = courseLockText(lock);
  const action =
    lock.kind === "sequential" || lock.kind === "quiz"
      ? { label: lock.kind === "quiz" ? t`Go to the quiz` : t`Go to the previous lesson`, onClick: () => navigate({ to: "/lessons/$lessonId", params: { lessonId: lock.lessonId } }) }
      : lock.kind === "level"
        ? { label: t`See how to level up`, onClick: () => navigate({ to: "/leaderboard" }) }
        : { label: t`Back to the course`, onClick: () => navigate({ to: "/courses/$courseId", params: { courseId: l.courseId } }) };
  return <RestrictedAction title={text.title} reason={text.reason} blocked={t`View lesson`} action={action} />;
}

/**
 * Previous at the left, the way on at the right, held at the bottom of the screen while the lesson is read. With the watch
 * rule or a quiz gate, the reason stands above the disabled button.
 */
function LessonBar({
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
  const { t } = useLingui();
  const prev = l.prevLessonId;
  const next = l.nextLessonId;
  if (!l.canComplete && !prev && !next) return null;
  const go = (lessonId: string) => navigate({ to: "/lessons/$lessonId", params: { lessonId } });
  const mustWatch = l.watchRequired !== null && l.watchedPercent < l.watchRequired && !l.completed;
  const gate = l.quizzes.find((q) => q.gate && !q.passed);
  return (
    <div className="sticky bottom-0 z-20 -mx-4 space-y-2 border-t bg-background/95 px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur lg:mx-0 lg:px-0 lg:pb-3">
      {l.canComplete && !l.completed && gate && <p className="text-sm text-muted-foreground">{t`Pass this lesson's quiz (passing score ${gate.passPercent}) to complete it`}</p>}
      {l.canComplete && mustWatch && <p className="text-sm text-muted-foreground">{t`Watch ${l.watchRequired}% of the video to complete it (watched ${l.watchedPercent}%)`}</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}
      {l.canComplete && l.completed && (
        <p className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-sm">
          <span className="inline-flex items-center gap-1.5 font-medium text-success">
            <Check className="size-4 shrink-0" /> <Trans>Completed</Trans>
          </span>
          <Button variant="link" size="sm" className="h-auto min-h-6 px-0 text-muted-foreground" disabled={pending} onClick={onUncomplete}>
            <Trans>Mark as incomplete</Trans>
          </Button>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {prev && (
          <Button variant="ghost" size="lg" className="-ml-2 px-2" onClick={() => go(prev)}>
            <ChevronLeft /> <Trans>Previous</Trans>
          </Button>
        )}
        <div className="ml-auto flex max-w-full min-w-0 justify-end">
          {l.canComplete && !l.completed ? (
            <Button size="lg" className="max-w-full" disabled={pending || mustWatch || !!gate} onClick={onComplete}>
              <span className="truncate">{next ? t`Complete and continue` : t`Complete lesson`}</span>
            </Button>
          ) : (
            next && (
              <Button variant={l.canComplete ? "default" : "outline"} size="lg" onClick={() => go(next)}>
                <Trans>Next lesson</Trans>
              </Button>
            )
          )}
        </div>
      </div>
    </div>
  );
}

/** Edits a lesson in place: title, free preview, blocks, resources, discussion, publish and delete. */
function LessonEditor({ lesson: l }: { lesson: LessonDetail }) {
  const { t } = useLingui();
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
        <span className="min-w-0 flex-1">{l.status === "draft" ? t`Draft: hidden from students` : t`Published`}</span>
        {l.canEdit && (
          <Button size="sm" variant={l.status === "draft" ? "default" : "outline"} disabled={publish.isPending} onClick={() => publish.mutate({ courseId: l.courseId, lessonIds: [l.id], publish: l.status === "draft" })}>
            {l.status === "draft" ? t({ message: "Publish", context: "verb" }) : t`Move to drafts`}
          </Button>
        )}
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">
          <Trans>Title</Trans>
        </span>
        <input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Duration</Trans>
          </span>
          <input className={inputClass} inputMode="numeric" placeholder={t`18:42 (leave empty to use the video length)`} value={duration} onChange={(e) => setDuration(e.target.value)} aria-invalid={parsedDuration === undefined} />
          {parsedDuration === undefined && <span className="block text-meta text-destructive">
              <Trans>Enter minutes:seconds, for example 18:42.</Trans>
            </span>}
        </label>
        <div className="space-y-1 text-sm">
          <span className="text-muted-foreground">
            <Trans>Thumbnail</Trans>
          </span>
          <ImageUploadField value={thumbnail} onChange={(u) => (setThumbnail(u), setSaved(false))} target={{ purpose: "cover", spaceId: l.courseId }} shape="wide" hint={t`Shown in the course outline`} />
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={isPreview} onChange={(e) => setIsPreview(e.target.checked)} />
        <span>
          <Trans>Free preview</Trans>
          <span className="block text-meta text-muted-foreground">
            <Trans>Members without access to the course can also view this lesson.</Trans>
          </span>
        </span>
      </label>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">
          <Trans>Content</Trans>
        </h2>
        <BlockEditor courseId={l.courseId} blocks={blocks} onChange={(b) => (setBlocks(b), setSaved(false))} />
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-semibold">
          <Trans>Attachments and resources</Trans>
        </h2>
        <ResourceEditor resources={resources} onChange={(r) => (setResources(r), setSaved(false))} />
      </section>
      {l.canEdit && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">
            <Trans>Lesson discussion</Trans>
          </h2>
          <p className="text-meta text-muted-foreground">
            <Trans>Link a community post as this lesson's discussion. The post keeps the permissions of its space.</Trans>
          </p>
          <input aria-label={t`Post ID`} className={inputClass} placeholder={t`Post ID (optional)`} value={postId} onChange={(e) => setPostId(e.target.value)} />
          <div className="flex gap-2">
            <select aria-label={t`Discussion space`} className={inputClass} value={discussionSpace} onChange={(e) => setDiscussionSpace(e.target.value)}>
              <option value="">{t`Create a discussion post in a space…`}</option>
              {postSpaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.emoji ?? "#"} {s.name}
                </option>
              ))}
            </select>
            <Button variant="outline" disabled={!discussionSpace || discussion.isPending} onClick={() => discussion.mutate({ lessonId: l.id, spaceId: discussionSpace })}>
              <Trans>Create</Trans>
            </Button>
          </div>
        </section>
      )}
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={save.isPending || !title.trim() || parsedDuration === undefined} onClick={doSave}>
          <Trans>Save</Trans>
        </Button>
        {saved && (
          <span className="text-sm text-muted-foreground">
            <Trans>Saved</Trans>
          </span>
        )}
        {l.canEdit && (
          <Button variant="ghost" className="ml-auto text-destructive" disabled={remove.isPending} onClick={async () => (await askToConfirm({ title: t`Delete this lesson?`, description: t`Students' completion records will be deleted too.`, action: t`Delete lesson` })) && remove.mutate({ lessonId: l.id })}>
            <Trans>Delete lesson</Trans>
          </Button>
        )}
      </div>
    </div>
  );
}
