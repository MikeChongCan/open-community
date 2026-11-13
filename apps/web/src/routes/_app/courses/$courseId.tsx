import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Award, ArrowDown, ArrowLeft, ArrowUp, BarChart3, ClipboardCheck, Clock, Pencil, Plus, Settings, Trash2, Users } from "lucide-react";
import { useState } from "react";
import { COURSE_ACCESS_LABELS, COURSE_ROLE_LABELS, courseLockText } from "@terminus/client";
import { LevelSelect } from "@/components/levels";
import { LessonStateIcon } from "@/components/course-blocks";
import { CourseRuns } from "@/components/course-runs";
import { AgentBadge } from "@/components/actor";
import { inputClass } from "@/components/post-dialogs";
import { ImageUploadField } from "@/components/uploads";
import { RestrictedAction } from "@/components/restricted-action";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { errorCode, orpc } from "@/lib/api";
import { formatDuration, SECTION_DRIP_LABELS, type CourseDetail, type LessonSummary } from "@/lib/courses";
import { fromLocalInput, toLocalInput } from "@/lib/posts";
import { PageSkeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/courses/$courseId")({ component: CoursePage });

const day = (d: Date) => d.toLocaleDateString("zh-CN", { month: "long", day: "numeric" });

/**
 * A course's page (design v0.4 "课程主页"): progress, "继续学习", sections and lessons with completion and locks.
 * Instructors and admins switch to editing: sections (drip), lessons (order, publish), settings and members.
 */
function CoursePage() {
  const { courseId } = Route.useParams();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const course = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId } }), retry: false });
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"settings" | "members" | null>(null);
  const enroll = useMutation(orpc.courses.enroll.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  if (course.isError) {
    return (
      <div className="space-y-2 py-16 text-center">
        <h1 className="text-title">找不到这门课程</h1>
        <p className="text-sm text-muted-foreground">链接可能已失效，或者你没有访问权限。</p>
        <Link to="/courses" className="text-sm text-accent-foreground hover:underline">
          回到课程目录
        </Link>
        {errorCode(course.error) !== "NOT_FOUND" && <p className="text-xs text-muted-foreground">{course.error.message}</p>}
      </div>
    );
  }
  if (!course.data) return <PageSkeleton />;
  const c = course.data;
  const go = (lessonId: string) => navigate({ to: "/lessons/$lessonId", params: { lessonId } });
  const firstLesson = c.sections.flatMap((s) => s.lessons).find((l) => !l.lock && l.status === "published");

  return (
    <div className="space-y-6">
      <Link to="/courses" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline">
        <ArrowLeft className="size-4" /> 课程目录
      </Link>
      <header className="space-y-3">
        {c.coverUrl && <img src={c.coverUrl} alt="" className="aspect-[16/6] w-full rounded-2xl object-cover" />}
        <div className="flex items-start justify-between gap-2">
          <h1 className="font-heading text-title">
            {c.emoji} {c.name}
          </h1>
          {c.canEdit && (
            <div className="flex shrink-0 gap-1">
              <Button variant="ghost" size="icon" aria-label="课程成员" onClick={() => setDialog("members")}>
                <Users />
              </Button>
              <Button variant="ghost" size="icon" aria-label="课程设置" onClick={() => setDialog("settings")}>
                <Settings />
              </Button>
              <Button variant={editing ? "default" : "outline"} size="sm" onClick={() => setEditing((v) => !v)}>
                <Pencil /> {editing ? "完成编辑" : "编辑课程"}
              </Button>
            </div>
          )}
          {!c.canEdit && c.teaches && (
            <Button variant="ghost" size="icon" aria-label="课程成员" onClick={() => setDialog("members")}>
              <Users />
            </Button>
          )}
        </div>
        {c.description && <p className="text-sm whitespace-pre-line text-muted-foreground">{c.description}</p>}
        {c.teaches && (
          <div className="flex flex-wrap gap-2">
            <Link to="/courses/$courseId/progress" params={{ courseId }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm hover:bg-muted">
              <BarChart3 className="size-4" /> 学员进度
            </Link>
            <Link to="/courses/$courseId/submissions" params={{ courseId }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm hover:bg-muted">
              <ClipboardCheck className="size-4" /> 作业批阅
            </Link>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {c.progress.total} 课时 · {c.studentCount} 位学员
          {c.visibility !== "open" && " · 私密课程"}
          {c.settings.sequential && " · 按顺序学习"}
          {c.role && c.role !== "student" && ` · 你是${COURSE_ROLE_LABELS[c.role]}`}
        </p>
        {c.canView && c.granted && c.enrollment?.role === "student" && (
          <div className="space-y-1.5">
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={c.progress.percent} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full rounded-full bg-success" style={{ width: `${c.progress.percent}%` }} />
            </div>
            <p className="text-sm text-muted-foreground">
              已完成 {c.progress.completed} / {c.progress.total} 课时（{c.progress.percent}%）
            </p>
          </div>
        )}
        {c.canView && c.granted && !editing && (
          <div className="flex gap-2">
            {c.enrollment && c.nextLessonId ? (
              <Button onClick={() => go(c.nextLessonId!)}>继续学习</Button>
            ) : !c.enrollment && !c.teaches ? (
              <Button
                disabled={enroll.isPending}
                onClick={() => enroll.mutate({ courseId }, { onSuccess: (r) => (r.nextLessonId ?? firstLesson?.id) && go((r.nextLessonId ?? firstLesson?.id)!) })}
              >
                开始学习
              </Button>
            ) : c.enrollment?.completedAt ? (
              <p className="text-sm font-medium text-success">你已学完这门课程 🎉</p>
            ) : null}
            {c.certificate && (
              <Link to="/certificates/$code" params={{ code: c.certificate.code }} className="inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium hover:bg-muted">
                <Award className="size-4" /> 查看证书
              </Link>
            )}
          </div>
        )}
      </header>

      <CourseLockCard course={c} />

      {!editing && <CourseRuns courseId={courseId} />}

      {editing ? (
        <CourseEditor course={c} />
      ) : (
        <div className="space-y-5">
          {c.sections.map((s) => (
            <section key={s.id} className="space-y-1">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                {s.title}
                {s.locked && (
                  <span className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground">
                    <Clock className="size-3.5" /> {s.unlockAt ? `${day(s.unlockAt)} 解锁` : `开始学习 ${s.dripDays ?? 0} 天后解锁`}
                  </span>
                )}
              </h2>
              <ul className="divide-y rounded-2xl border">
                {s.lessons.map((l) => (
                  <li key={l.id}>
                    <LessonRow lesson={l} />
                  </li>
                ))}
                {s.lessons.length === 0 && <li className="p-3 text-sm text-muted-foreground">这一章还没有课时。</li>}
              </ul>
            </section>
          ))}
          {c.canView && c.sections.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">课程内容还在准备中。</p>}
        </div>
      )}
      {dialog === "settings" && <CourseSettingsDialog course={c} onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "members" && <CourseMembersDialog course={c} onOpenChange={(o) => !o && setDialog(null)} />}
    </div>
  );
}

function LessonRow({ lesson: l }: { lesson: LessonSummary }) {
  const duration = formatDuration(l.durationSeconds);
  return (
    <Link to="/lessons/$lessonId" params={{ lessonId: l.id }} className="flex min-h-11 items-center gap-3 px-3 py-2 text-sm hover:bg-muted">
      <LessonStateIcon lesson={l} />
      {l.thumbnailUrl && <img src={l.thumbnailUrl} alt="" loading="lazy" className="aspect-video w-16 shrink-0 rounded-md border object-cover sm:w-20" />}
      <span className={`flex-1 ${l.lock ? "text-muted-foreground" : ""}`}>{l.title}</span>
      {l.status === "draft" && <span className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">草稿</span>}
      {l.isPreview && <span className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">免费试看</span>}
      {duration && <span className="text-xs text-muted-foreground tabular-nums">{duration}</span>}
    </Link>
  );
}

/** Why the viewer cannot take the course yet, and the one way forward. */
function CourseLockCard({ course: c }: { course: CourseDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const ask = useMutation(orpc.spaces.requestJoin.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  if (!c.lock) return null;
  // A private course space: only the card.
  if (!c.canView) {
    return (
      <RestrictedAction
        title="这是私密课程"
        reason={c.acceptsJoinRequests ? (ask.isSuccess ? "申请已提交，讲师或管理员处理后会通知你。" : "申请后由讲师或管理员开通。") : "请联系讲师或管理员为你开通。"}
        blocked="查看课程内容"
        action={c.acceptsJoinRequests && !ask.isSuccess ? { label: "申请开通", onClick: () => ask.mutate({ spaceId: c.id }), disabled: ask.isPending } : undefined}
      >
        {ask.error && <p className="text-sm text-destructive">{ask.error.message}</p>}
      </RestrictedAction>
    );
  }
  const text = courseLockText(c.lock);
  const hasPreview = c.sections.some((s) => s.lessons.some((l) => l.isPreview));
  return (
    <RestrictedAction
      title={text.title}
      reason={text.reason}
      blocked="开始学习"
      action={c.lock.kind === "level" ? { label: "看看怎么升级", onClick: () => navigate({ to: "/leaderboard" }) } : undefined}
    >
      {hasPreview && <p className="text-sm text-muted-foreground">标着"免费试看"的课时现在就能看。</p>}
    </RestrictedAction>
  );
}

// --- Editing ------------------------------------------------------------------------------------

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries();
}

/** Sections (title, drip, order) and lessons (order, section, publish in bulk), all in place. */
function CourseEditor({ course: c }: { course: CourseDetail }) {
  const invalidate = useInvalidate();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: invalidate, onError: (e: Error) => setError(e.message) };
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [newSection, setNewSection] = useState("");
  const createSection = useMutation(orpc.courses.createSection.mutationOptions(opts));
  const reorderSections = useMutation(orpc.courses.reorderSections.mutationOptions(opts));
  const reorderLessons = useMutation(orpc.courses.reorderLessons.mutationOptions(opts));
  const publish = useMutation(orpc.courses.publish.mutationOptions({ ...opts, onSuccess: () => (setSelected(new Set()), invalidate()) }));
  const createLesson = useMutation(
    orpc.courses.createLesson.mutationOptions({
      onSuccess: (l) => navigate({ to: "/lessons/$lessonId", params: { lessonId: l.id }, search: { edit: true } }),
      onError: (e) => setError(e.message),
    }),
  );
  const toggle = (id: string) => setSelected((prev) => (prev.has(id) ? new Set([...prev].filter((x) => x !== id)) : new Set([...prev, id])));
  const moveSection = (i: number, d: -1 | 1) => {
    const ids = c.sections.map((s) => s.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    reorderSections.mutate({ courseId: c.id, sectionIds: ids });
  };
  const moveLesson = (sectionIndex: number, i: number, d: -1 | 1) => {
    const ids = c.sections[sectionIndex]!.lessons.map((l) => l.id);
    [ids[i], ids[i + d]] = [ids[i + d]!, ids[i]!];
    reorderLessons.mutate({ sectionId: c.sections[sectionIndex]!.id, lessonIds: ids });
  };
  const moveToSection = (lessonId: string, sectionId: string) => {
    const target = c.sections.find((s) => s.id === sectionId)!;
    reorderLessons.mutate({ sectionId, lessonIds: [...target.lessons.map((l) => l.id), lessonId] });
  };
  const drafts = c.sections.flatMap((s) => s.lessons).filter((l) => l.status === "draft").map((l) => l.id);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
        <span className="flex-1 text-muted-foreground">{selected.size ? `已选 ${selected.size} 个课时` : `勾选课时可以批量发布；草稿只有讲师、助教和管理员看得到。`}</span>
        <Button size="sm" disabled={!selected.size || publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: [...selected], publish: true })}>
          发布
        </Button>
        <Button size="sm" variant="outline" disabled={!selected.size || publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: [...selected], publish: false })}>
          转为草稿
        </Button>
        {drafts.length > 0 && (
          <Button size="sm" variant="ghost" disabled={publish.isPending} onClick={() => publish.mutate({ courseId: c.id, lessonIds: drafts, publish: true })}>
            发布全部草稿（{drafts.length}）
          </Button>
        )}
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      {c.sections.map((s, si) => (
        <section key={s.id} className="space-y-2 rounded-2xl border p-3">
          <SectionHeader course={c} section={s} index={si} onMove={moveSection} onError={setError} />
          <ul className="divide-y rounded-xl border">
            {s.lessons.map((l, li) => (
              <li key={l.id} className="flex items-center gap-2 px-2 py-1.5 text-sm">
                <input type="checkbox" aria-label={`选择 ${l.title}`} checked={selected.has(l.id)} onChange={() => toggle(l.id)} />
                <Link to="/lessons/$lessonId" params={{ lessonId: l.id }} search={{ edit: true }} className="min-w-0 flex-1 truncate hover:underline">
                  {l.title}
                </Link>
                <span className={`rounded-sm px-1.5 py-0.5 text-xs ${l.status === "draft" ? "bg-muted text-muted-foreground" : "bg-success/10 text-success"}`}>
                  {l.status === "draft" ? "草稿" : "已发布"}
                </span>
                {l.isPreview && <span className="text-xs text-muted-foreground">试看</span>}
                <select className="rounded-md border border-input bg-transparent px-1 py-0.5 text-xs" aria-label="移到章节" value={s.id} onChange={(e) => moveToSection(l.id, e.target.value)}>
                  {c.sections.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.title}
                    </option>
                  ))}
                </select>
                <Button variant="ghost" size="icon" aria-label="上移" disabled={li === 0} onClick={() => moveLesson(si, li, -1)}>
                  <ArrowUp />
                </Button>
                <Button variant="ghost" size="icon" aria-label="下移" disabled={li === s.lessons.length - 1} onClick={() => moveLesson(si, li, 1)}>
                  <ArrowDown />
                </Button>
              </li>
            ))}
          </ul>
          <NewLesson onCreate={(title) => createLesson.mutate({ sectionId: s.id, title })} disabled={createLesson.isPending} />
        </section>
      ))}
      <div className="flex gap-2">
        <input className={inputClass} placeholder="新章节名称" value={newSection} onChange={(e) => setNewSection(e.target.value)} />
        <Button
          variant="outline"
          disabled={!newSection.trim() || createSection.isPending}
          onClick={() => createSection.mutate({ courseId: c.id, title: newSection }, { onSuccess: () => setNewSection("") })}
        >
          <Plus /> 添加章节
        </Button>
      </div>
    </div>
  );
}

function NewLesson({ onCreate, disabled }: { onCreate: (title: string) => void; disabled: boolean }) {
  const [title, setTitle] = useState("");
  return (
    <div className="flex gap-2">
      <input className={inputClass} placeholder="新课时标题" value={title} onChange={(e) => setTitle(e.target.value)} />
      <Button variant="outline" size="sm" className="h-auto" disabled={!title.trim() || disabled} onClick={() => onCreate(title)}>
        <Plus /> 添加课时
      </Button>
    </div>
  );
}

/** A section's title, drip (N days after the start, ≤ 999, or a fixed date), order and delete. */
function SectionHeader({
  course,
  section: s,
  index,
  onMove,
  onError,
}: {
  course: CourseDetail;
  section: CourseDetail["sections"][number];
  index: number;
  onMove: (i: number, d: -1 | 1) => void;
  onError: (e: string) => void;
}) {
  const invalidate = useInvalidate();
  const opts = { onSuccess: invalidate, onError: (e: Error) => onError(e.message) };
  const update = useMutation(orpc.courses.updateSection.mutationOptions(opts));
  const remove = useMutation(orpc.courses.deleteSection.mutationOptions(opts));
  const [title, setTitle] = useState(s.title);
  const [days, setDays] = useState(String(s.dripDays ?? 7));
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <input
          className={`${inputClass} font-semibold`}
          aria-label="章节名称"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title !== s.title && update.mutate({ sectionId: s.id, title })}
        />
        <Button variant="ghost" size="icon" aria-label="章节上移" disabled={index === 0} onClick={() => onMove(index, -1)}>
          <ArrowUp />
        </Button>
        <Button variant="ghost" size="icon" aria-label="章节下移" disabled={index === course.sections.length - 1} onClick={() => onMove(index, 1)}>
          <ArrowDown />
        </Button>
        <Button variant="ghost" size="icon" aria-label="删除章节" disabled={s.lessons.length > 0} onClick={() => remove.mutate({ sectionId: s.id })}>
          <Trash2 />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">滴灌</span>
        <select
          className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
          value={s.drip}
          onChange={(e) => {
            const drip = e.target.value as typeof s.drip;
            update.mutate({ sectionId: s.id, drip, dripDays: drip === "days" ? Number(days) || 0 : undefined, dripAt: drip === "date" ? (s.dripAt ?? new Date(Date.now() + 7 * 86_400_000)).toISOString() : undefined });
          }}
        >
          {Object.entries(SECTION_DRIP_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        {s.drip === "days" && (
          <label className="flex items-center gap-1">
            第
            <input
              className="w-20 rounded-md border border-input bg-transparent px-2 py-1"
              type="number"
              min={0}
              max={999}
              value={days}
              onChange={(e) => setDays(e.target.value)}
              onBlur={() => update.mutate({ sectionId: s.id, drip: "days", dripDays: Math.min(999, Math.max(0, Number(days) || 0)) })}
            />
            天（从{{ enrollment: "开始学习", community_join: "入群", run_start: "期次开课" }[course.settings.dripFrom]}算起）
          </label>
        )}
        {s.drip === "date" && (
          <input
            type="datetime-local"
            className="rounded-md border border-input bg-transparent px-2 py-1"
            defaultValue={s.dripAt ? toLocalInput(s.dripAt) : ""}
            onBlur={(e) => e.target.value && update.mutate({ sectionId: s.id, drip: "date", dripAt: fromLocalInput(e.target.value) })}
          />
        )}
      </div>
    </div>
  );
}

/** Course card and rules: access, sequence, the 90% watch rule, drip and unlock notifications. */
function CourseSettingsDialog({ course: c, onOpenChange }: { course: CourseDetail; onOpenChange: (open: boolean) => void }) {
  const invalidate = useInvalidate();
  const [form, setForm] = useState({ ...c.settings, name: c.name, description: c.description ?? "", coverUrl: c.coverUrl ?? "" });
  const save = useMutation(orpc.courses.update.mutationOptions({ onSuccess: () => (invalidate(), onOpenChange(false)) }));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  return (
    <Dialog open onOpenChange={onOpenChange} title="课程设置" className="w-[36rem]">
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">名称</span>
        <input className={inputClass} value={form.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">简介</span>
        <textarea className={inputClass} rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">封面</span>
        <ImageUploadField value={form.coverUrl} onChange={(coverUrl) => set({ coverUrl })} target={{ purpose: "cover", spaceId: c.id }} shape="wide" hint="建议 2:1，最大 10 MB" />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">谁可以学习</span>
        <select className={inputClass} value={form.access} onChange={(e) => set({ access: e.target.value as typeof form.access })}>
          {Object.entries(COURSE_ACCESS_LABELS).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {form.access === "level" && <LevelSelect className={inputClass} value={form.minLevel} onChange={(minLevel) => set({ minLevel })} />}
      {form.access === "time" && (
        <label className="flex items-center gap-2 text-sm">
          入群满
          <input type="number" min={0} max={999} className="w-24 rounded-md border border-input bg-transparent px-2 py-1" value={form.minDaysSinceJoin} onChange={(e) => set({ minDaysSinceJoin: Number(e.target.value) })} />
          天
        </label>
      )}
      {form.access === "private" && <p className="text-xs text-muted-foreground">在"课程成员"里为成员开通，或把课程空间加进访问组。免费试看课时所有能看到课程的成员都能看。</p>}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={form.sequential} onChange={(e) => set({ sequential: e.target.checked })} />
        <span>
          按顺序学习
          <span className="block text-xs text-muted-foreground">完成上一课后才能打开下一课。</span>
        </span>
      </label>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={form.requireWatch} onChange={(e) => set({ requireWatch: e.target.checked })} />
        <span>
          视频看完 {form.watchThreshold}% 才能完成
          <span className="block text-xs text-muted-foreground">只对能上报进度的视频文件有效；YouTube 等外链视频按手动完成。</span>
        </span>
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">"第 N 天"滴灌从哪天算起</span>
        <select className={inputClass} value={form.dripFrom} onChange={(e) => set({ dripFrom: e.target.value as typeof form.dripFrom })}>
          <option value="enrollment">成员开始学习这门课程的日期</option>
          <option value="community_join">成员加入社区的日期</option>
          <option value="run_start">学员所在期次的开课日期（不在期次中的按开始学习算）</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.notifyOnUnlock} onChange={(e) => set({ notifyOnUnlock: e.target.checked })} />
        章节解锁时通知学员
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={form.issueCertificates} onChange={(e) => set({ issueCertificates: e.target.checked })} />
        学完全部课时并通过所有测验后颁发证书
      </label>
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button
          disabled={save.isPending || !form.name.trim()}
          onClick={() => {
            const { name, description, coverUrl, ...settings } = form;
            save.mutate({ courseId: c.id, name, description: description || null, coverUrl: coverUrl || null, ...settings });
          }}
        >
          保存
        </Button>
      </div>
    </Dialog>
  );
}

/** The roster: roles (an agent can be the TA), releasing everything for one member, granting and removing. */
function CourseMembersDialog({ course: c, onOpenChange }: { course: CourseDetail; onOpenChange: (open: boolean) => void }) {
  const invalidate = useInvalidate();
  const [q, setQ] = useState("");
  const [role, setRole] = useState<"student" | "ta" | "instructor">("student");
  const [error, setError] = useState<string | null>(null);
  const opts = { onSuccess: invalidate, onError: (e: Error) => setError(e.message) };
  const members = useQuery(orpc.courses.members.queryOptions({ input: { courseId: c.id } }));
  const found = useQuery({ ...orpc.directory.list.queryOptions({ input: { q, limit: 8 } }), enabled: c.canEdit && q.trim().length > 0 });
  const add = useMutation(orpc.courses.addMembers.mutationOptions(opts));
  const update = useMutation(orpc.courses.updateMember.mutationOptions(opts));
  const remove = useMutation(orpc.courses.removeMember.mutationOptions(opts));
  return (
    <Dialog open onOpenChange={onOpenChange} title="课程成员" description="课程角色和社区角色分开：讲师编辑课程，助教看到全部内容并帮助学员（Agent 可以当助教）。" className="w-[40rem]">
      {c.canEdit && (
        <div className="space-y-2">
          <div className="flex gap-2">
            <input className={inputClass} placeholder="搜索成员或 Agent，为 TA 开通课程" value={q} onChange={(e) => setQ(e.target.value)} />
            <select className="rounded-lg border border-input bg-transparent px-2 text-sm" value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
              {Object.entries(COURSE_ROLE_LABELS).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {found.data?.items.map((m) => (
            <div key={m.actor.id} className="flex items-center gap-2 text-sm">
              <span className="flex-1">
                {m.actor.displayName} {m.actor.kind === "agent" && <AgentBadge />}
              </span>
              <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => add.mutate({ courseId: c.id, actorIds: [m.actor.id], role }, { onSuccess: () => setQ("") })}>
                开通为{COURSE_ROLE_LABELS[role]}
              </Button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
      <ul className="divide-y rounded-xl border">
        {members.data?.items.map((m) => (
          <li key={m.actor.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1">
              <span className="font-medium">{m.actor.displayName}</span> {m.actor.kind === "agent" && <AgentBadge />}
              <span className="block text-xs text-muted-foreground">
                {m.role === "student" ? `进度 ${m.progress.percent}%` : COURSE_ROLE_LABELS[m.role]}
                {m.source === "access_group" && " · 来自访问组"}
                {m.unlockAll && " · 已放开全部内容"}
              </span>
            </span>
            {c.canEdit && (
              <>
                <select
                  className="rounded-md border border-input bg-transparent px-1 py-0.5 text-xs"
                  aria-label="课程角色"
                  value={m.role}
                  onChange={(e) => update.mutate({ courseId: c.id, actorId: m.actor.id, role: e.target.value as typeof m.role })}
                >
                  {Object.entries(COURSE_ROLE_LABELS).map(([v, label]) => (
                    <option key={v} value={v} disabled={m.actor.kind === "agent" && v === "instructor"}>
                      {label}
                    </option>
                  ))}
                </select>
                {m.role === "student" && !m.unlockAll && (
                  <Button size="sm" variant="ghost" onClick={() => update.mutate({ courseId: c.id, actorId: m.actor.id, unlockAll: true })}>
                    放开全部内容
                  </Button>
                )}
                <Button variant="ghost" size="icon" aria-label="移出课程" onClick={() => remove.mutate({ courseId: c.id, actorId: m.actor.id })}>
                  <Trash2 />
                </Button>
              </>
            )}
          </li>
        ))}
        {members.data?.items.length === 0 && <li className="p-3 text-sm text-muted-foreground">还没有学员。</li>}
      </ul>
    </Dialog>
  );
}
