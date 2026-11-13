import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, Lock, Plus } from "lucide-react";
import { useState } from "react";
import { COURSE_ROLE_LABELS, courseLockText } from "@terminus/client";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import type { CourseCard } from "@/lib/courses";
import { cn } from "@/lib/utils";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";

export const Route = createFileRoute("/_app/courses/")({ component: Courses });

/** The course catalog (design v0.4 "课程目录"): all or my courses, cards with cover, private mark, students and progress. */
function Courses() {
  const [filter, setFilter] = useState<"all" | "mine">("all");
  const [creating, setCreating] = useState(false);
  const me = useQuery(orpc.me.get.queryOptions());
  const list = useQuery(orpc.courses.list.queryOptions({ input: { filter } }));
  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h1 className="font-heading text-title">课程</h1>
        {me.data?.role === "admin" && (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus /> 新建课程
          </Button>
        )}
      </div>
      <div className="flex gap-1 text-sm" role="tablist">
        {(["all", "mine"] as const).map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={filter === v}
            className={cn("inline-flex min-h-9 items-center rounded-md px-2.5 py-1 sm:min-h-0", filter === v ? "bg-accent font-medium text-accent-foreground" : "text-muted-foreground hover:bg-muted")}
            onClick={() => setFilter(v)}
          >
            {v === "all" ? "全部课程" : "我的课程"}
          </button>
        ))}
      </div>
      <QueryState
        query={list}
        skeleton={<SkeletonList variant="tiles" count={2} />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          <EmptyState
            icon={BookOpen}
            title={filter === "mine" ? "你还没有开始任何课程" : "还没有课程"}
            description={filter === "mine" ? "在全部课程里挑一门开始学习。" : "管理员创建课程后会出现在这里。"}
            action={filter === "mine" && <Button size="sm" variant="outline" onClick={() => setFilter("all")}>看看全部课程</Button>}
          />
        }
      >
        {(d) => (
          <div className="grid gap-4 sm:grid-cols-2">
            {d.items.map((c) => (
              <CourseCardView key={c.id} course={c} />
            ))}
          </div>
        )}
      </QueryState>
      {creating && <CreateCourseDialog open onOpenChange={setCreating} />}
    </div>
  );
}

function CourseCardView({ course: c }: { course: CourseCard }) {
  const lock = c.lock ? courseLockText(c.lock) : null;
  return (
    <Link to="/courses/$courseId" params={{ courseId: c.id }} className="flex flex-col overflow-hidden rounded-2xl border bg-card transition-shadow hover:shadow-md">
      <div className="flex aspect-[16/7] items-center justify-center bg-muted text-display">
        {c.coverUrl ? <img src={c.coverUrl} alt="" className="size-full object-cover" /> : (c.emoji ?? "📘")}
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start gap-2">
          <h2 className="flex-1 font-heading text-h2">{c.name}</h2>
          {c.visibility !== "open" && <Lock className="mt-1 size-4 text-muted-foreground" aria-label="私密" />}
        </div>
        {c.description && <p className="line-clamp-2 text-sm text-muted-foreground">{c.description}</p>}
        <p className="mt-auto text-xs text-muted-foreground">
          {c.lessonCount} 课时 · {c.studentCount} 位学员{c.role && c.role !== "student" ? ` · 你是${COURSE_ROLE_LABELS[c.role]}` : ""}
        </p>
        {lock ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="size-3.5" /> {lock.title}
          </p>
        ) : c.enrolled ? (
          <div className="space-y-1">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div className="h-full rounded-full bg-success" style={{ width: `${c.progress.percent}%` }} />
            </div>
            <p className="text-xs text-muted-foreground">已完成 {c.progress.percent}%</p>
          </div>
        ) : null}
      </div>
    </Link>
  );
}

function CreateCourseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"open" | "private" | "secret">("open");
  const create = useMutation(
    orpc.courses.create.mutationOptions({
      onSuccess: (c) => {
        queryClient.invalidateQueries();
        navigate({ to: "/courses/$courseId", params: { courseId: c.id } });
      },
    }),
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="新建课程" description="课程也是一个空间；你会成为它的讲师。">
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">名称</span>
        <input className={inputClass} value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">简介</span>
        <textarea className={inputClass} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">可见性</span>
        <select className={inputClass} value={visibility} onChange={(e) => setVisibility(e.target.value as typeof visibility)}>
          <option value="open">公开：所有成员都能看到</option>
          <option value="private">私密：非成员只看到课程卡片</option>
          <option value="secret">秘密：只有成员知道它存在</option>
        </select>
      </label>
      {create.error && <p className="text-sm text-destructive">{create.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate({ name, description: description || null, visibility })}>
          创建
        </Button>
      </div>
    </Dialog>
  );
}
