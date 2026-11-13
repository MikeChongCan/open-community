import { ArrowDown, ArrowUp, CheckCircle2, Circle, Clock, ExternalLink, FileText, Lock, Paperclip, Plus, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { inputClass } from "@/components/post-dialogs";
import { Button } from "@/components/ui/button";
import { RichTextEditor } from "@/components/editor";
import { RichText } from "@/components/rich-text";
import { videoEmbedUrl, type LessonBlock, type LessonResource, type LessonSummary } from "@/lib/courses";
import { fromLocalInput, toLocalInput } from "@/lib/posts";
import { EMPTY_DOC, type Doc } from "@/lib/richtext";

/** The ProseMirror JSON of a text block (or assignment instructions, a submission), read-only. */
export function DocView({ doc }: { doc: { content?: unknown[] } }) {
  return <RichText doc={doc} />;
}

/**
 * A video block. Files play in a `<video>` that reports how far it was watched (throttled) and when it ended, so
 * the server can complete the lesson; YouTube, Vimeo and Bilibili links play in their own player (complete by hand).
 */
function VideoBlock({ block, onProgress }: { block: Extract<LessonBlock, { type: "video" }>; onProgress?: (percent: number, ended: boolean) => void }) {
  const embed = videoEmbedUrl(block.url);
  const lastSent = useRef(0);
  const [showTranscript, setShowTranscript] = useState(false);
  return (
    <figure className="space-y-2">
      {block.title && <figcaption className="text-sm font-medium">{block.title}</figcaption>}
      {embed ? (
        <iframe src={embed} title={block.title ?? "视频"} className="aspect-video w-full rounded-xl border" allow="fullscreen; picture-in-picture" allowFullScreen />
      ) : (
        <video
          src={block.url}
          controls
          className="aspect-video w-full rounded-xl bg-black"
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            if (!onProgress || !v.duration) return;
            const percent = Math.floor((v.currentTime / v.duration) * 100);
            // Every 10 points is enough for the 90% rule.
            if (percent >= lastSent.current + 10) {
              lastSent.current = percent - (percent % 10);
              onProgress(lastSent.current, false);
            }
          }}
          onEnded={() => onProgress?.(100, true)}
        />
      )}
      {block.transcript && (
        <div className="text-sm">
          <button type="button" className="text-muted-foreground hover:underline" onClick={() => setShowTranscript((v) => !v)}>
            {showTranscript ? "收起字幕稿" : "查看字幕稿"}
          </button>
          {showTranscript && <p className="mt-2 max-h-72 overflow-y-auto rounded-xl bg-muted p-3 whitespace-pre-wrap text-muted-foreground">{block.transcript}</p>}
        </div>
      )}
    </figure>
  );
}

/** Lesson state icon: done, open, dripped (clock) or locked. */
export function LessonStateIcon({ lesson }: { lesson: LessonSummary }) {
  if (lesson.completed) return <CheckCircle2 className="size-4 shrink-0 text-success" aria-label="已完成" />;
  if (lesson.lock?.kind === "drip") return <Clock className="size-4 shrink-0 text-muted-foreground" aria-label="未到解锁时间" />;
  if (lesson.lock) return <Lock className="size-4 shrink-0 text-muted-foreground" aria-label="未解锁" />;
  return <Circle className="size-4 shrink-0 text-muted-foreground" aria-label="未完成" />;
}

type ActivityBlock = Extract<LessonBlock, { type: "quiz" | "assignment" }>;

/** A lesson's blocks, in order. Quizzes and assignments are drawn by `renderActivity`; unknown block types are skipped. */
export function LessonBlocks({
  blocks,
  onVideoProgress,
  renderActivity,
}: {
  blocks: LessonBlock[];
  onVideoProgress?: (percent: number, ended: boolean) => void;
  renderActivity?: (block: ActivityBlock) => ReactNode;
}) {
  return (
    <div className="space-y-6">
      {blocks.map((block) => {
        switch (block.type) {
          case "text":
            return <DocView key={block.id} doc={block.doc} />;
          case "video":
            return <VideoBlock key={block.id} block={block} onProgress={onVideoProgress} />;
          case "embed":
            return (
              <figure key={block.id} className="space-y-2">
                {block.title && <figcaption className="text-sm font-medium">{block.title}</figcaption>}
                <iframe src={block.url} title={block.title ?? "嵌入内容"} className="aspect-video w-full rounded-xl border" allowFullScreen />
              </figure>
            );
          case "file":
            return (
              <a key={block.id} href={block.url} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-xl border p-3 text-sm hover:bg-muted">
                <FileText className="size-5 text-muted-foreground" />
                <span className="flex-1 font-medium">{block.title}</span>
                <ExternalLink className="size-4 text-muted-foreground" />
              </a>
            );
          case "quiz":
          case "assignment":
            return <div key={block.id}>{renderActivity?.(block)}</div>;
          default:
            return null;
        }
      })}
    </div>
  );
}

export function LessonResources({ resources }: { resources: LessonResource[] }) {
  if (!resources.length) return null;
  return (
    <section className="space-y-2">
      <h2 className="text-sm font-semibold">附件与资源</h2>
      <ul className="space-y-1">
        {resources.map((r) => (
          <li key={r.id}>
            <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 text-sm text-accent-foreground hover:underline">
              {r.kind === "file" ? <Paperclip className="size-4" /> : <ExternalLink className="size-4" />} {r.title}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

// --- Editing ------------------------------------------------------------------------------------

/** A block being edited; text blocks and assignment instructions in the rich-text editor. */
export type DraftBlock =
  | { id: string; type: "text"; doc: Doc }
  | { id: string; type: "video"; url: string; title: string; durationSeconds: string; transcript: string }
  | { id: string; type: "embed"; url: string; title: string; transcript: string }
  | { id: string; type: "file"; url: string; title: string }
  | {
      id: string;
      type: "quiz";
      title: string;
      passPercent: string;
      maxAttempts: string;
      instantFeedback: boolean;
      gate: boolean;
      questions: DraftQuestion[];
    }
  | { id: string; type: "assignment"; title: string; instructions: Doc; dueAt: string; visibility: "course" | "instructors" };

/** A quiz question being edited: options with a "right" tick; short answers list accepted answers, one per line. */
type DraftQuestion = {
  id: string;
  kind: "single" | "multiple" | "short";
  prompt: string;
  options: { id: string; text: string; correct: boolean }[];
  accepted: string;
  explanation: string;
};

const newId = () => crypto.randomUUID();

export function toDraftBlocks(blocks: LessonBlock[]): DraftBlock[] {
  return blocks.flatMap((b): DraftBlock[] => {
    switch (b.type) {
      case "text":
        return [{ id: b.id, type: "text", doc: b.doc }];
      case "video":
        return [{ id: b.id, type: "video", url: b.url, title: b.title ?? "", durationSeconds: b.durationSeconds ? String(b.durationSeconds) : "", transcript: b.transcript ?? "" }];
      case "embed":
        return [{ id: b.id, type: "embed", url: b.url, title: b.title ?? "", transcript: b.transcript ?? "" }];
      case "file":
        return [{ id: b.id, type: "file", url: b.url, title: b.title }];
      case "quiz":
        return [
          {
            id: b.id,
            type: "quiz",
            title: b.title ?? "",
            passPercent: String(b.passPercent),
            maxAttempts: b.maxAttempts ? String(b.maxAttempts) : "",
            instantFeedback: b.instantFeedback,
            gate: b.gate,
            questions: b.questions.map((q) => ({
              id: q.id,
              kind: q.kind,
              prompt: q.prompt,
              options: (q.options ?? []).map((o) => ({ ...o, correct: q.correctOptionIds?.includes(o.id) ?? false })),
              accepted: (q.acceptedAnswers ?? []).join("\n"),
              explanation: q.explanation ?? "",
            })),
          },
        ];
      case "assignment":
        return [{ id: b.id, type: "assignment", title: b.title, instructions: b.instructions, dueAt: b.dueAt ? toLocalInput(new Date(b.dueAt)) : "", visibility: b.visibility }];
      default:
        return [];
    }
  });
}

export function fromDraftBlocks(blocks: DraftBlock[]) {
  return blocks.map((b) => {
    switch (b.type) {
      case "text":
        return { id: b.id, type: "text" as const, doc: b.doc };
      case "video":
        return { id: b.id, type: "video" as const, url: b.url, title: b.title || null, durationSeconds: b.durationSeconds ? Number(b.durationSeconds) : null, transcript: b.transcript || null };
      case "embed":
        return { id: b.id, type: "embed" as const, url: b.url, title: b.title || null, transcript: b.transcript || null };
      case "file":
        return { id: b.id, type: "file" as const, url: b.url, title: b.title };
      case "quiz":
        return {
          id: b.id,
          type: "quiz" as const,
          title: b.title || null,
          passPercent: Math.min(100, Number(b.passPercent) || 0),
          maxAttempts: b.maxAttempts ? Number(b.maxAttempts) : null,
          instantFeedback: b.instantFeedback,
          gate: b.gate,
          questions: b.questions.map((q) => ({
            id: q.id,
            kind: q.kind,
            prompt: q.prompt,
            options: q.kind === "short" ? [] : q.options.filter((o) => o.text.trim()).map((o) => ({ id: o.id, text: o.text })),
            correctOptionIds: q.kind === "short" ? [] : q.options.filter((o) => o.correct && o.text.trim()).map((o) => o.id),
            acceptedAnswers: q.kind === "short" ? q.accepted.split("\n").map((a) => a.trim()).filter(Boolean) : [],
            explanation: q.explanation || null,
          })),
        };
      case "assignment":
        return { id: b.id, type: "assignment" as const, title: b.title, instructions: b.instructions, dueAt: b.dueAt ? fromLocalInput(b.dueAt) : null, visibility: b.visibility };
    }
  });
}

const BLOCK_LABELS: Record<DraftBlock["type"], string> = { text: "文字", video: "视频", embed: "嵌入", file: "文件", quiz: "测验", assignment: "作业" };

const blankQuestion = (): DraftQuestion => ({
  id: newId(),
  kind: "single",
  prompt: "",
  options: [
    { id: newId(), text: "", correct: true },
    { id: newId(), text: "", correct: false },
  ],
  accepted: "",
  explanation: "",
});

const blankBlock = (type: DraftBlock["type"]): DraftBlock => {
  if (type === "text") return { id: newId(), type, doc: EMPTY_DOC };
  if (type === "video") return { id: newId(), type, url: "", title: "", durationSeconds: "", transcript: "" };
  if (type === "embed") return { id: newId(), type, url: "", title: "", transcript: "" };
  if (type === "quiz") return { id: newId(), type, title: "", passPercent: "60", maxAttempts: "", instantFeedback: true, gate: false, questions: [blankQuestion()] };
  if (type === "assignment") return { id: newId(), type, title: "", instructions: EMPTY_DOC, dueAt: "", visibility: "instructors" };
  return { id: newId(), type, url: "", title: "" };
};

/** The block editor: a form per block, reordered with arrows. Images in text go to the course's space. */
export function BlockEditor({ blocks, onChange, courseId }: { blocks: DraftBlock[]; onChange: (blocks: DraftBlock[]) => void; courseId?: string }) {
  const uploads = courseId ? { image: { purpose: "page_image" as const, spaceId: courseId } } : undefined;
  const set = (i: number, patch: Partial<DraftBlock>) => onChange(blocks.map((b, j) => (j === i ? ({ ...b, ...patch } as DraftBlock) : b)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...blocks];
    [next[i], next[i + d]] = [next[i + d]!, next[i]!];
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {blocks.map((b, i) => (
        <div key={b.id} className="space-y-2 rounded-xl border p-3">
          <div className="flex items-center gap-1">
            <span className="flex-1 text-xs font-medium text-muted-foreground">{BLOCK_LABELS[b.type]}</span>
            <Button variant="ghost" size="icon" aria-label="上移" disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button variant="ghost" size="icon" aria-label="下移" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
            <Button variant="ghost" size="icon" aria-label="删除块" onClick={() => onChange(blocks.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
          {b.type === "text" ? (
            <RichTextEditor value={b.doc} onChange={(doc) => set(i, { doc })} placeholder="正文" label="正文" uploads={uploads} contentClassName="min-h-28" />
          ) : b.type === "quiz" ? (
            <QuizEditor block={b} onChange={(patch) => set(i, patch)} />
          ) : b.type === "assignment" ? (
            <>
              <input className={inputClass} placeholder="作业标题" value={b.title} onChange={(e) => set(i, { title: e.target.value })} />
              <RichTextEditor value={b.instructions} onChange={(instructions) => set(i, { instructions })} placeholder="作业说明" label="作业说明" uploads={uploads} contentClassName="min-h-20" />
              <div className="flex flex-wrap gap-2">
                <label className="flex-1 space-y-1 text-xs text-muted-foreground">
                  截止时间（可选，截止前约 24 小时提醒学员）
                  <input type="datetime-local" className={inputClass} value={b.dueAt} onChange={(e) => set(i, { dueAt: e.target.value })} />
                </label>
                <label className="flex-1 space-y-1 text-xs text-muted-foreground">
                  谁能看到提交
                  <select className={inputClass} value={b.visibility} onChange={(e) => set(i, { visibility: e.target.value as "course" | "instructors" })}>
                    <option value="instructors">仅讲师和助教</option>
                    <option value="course">课程同学（互评）</option>
                  </select>
                </label>
              </div>
            </>
          ) : (
            <>
              <input className={inputClass} placeholder={b.type === "file" ? "文件链接" : b.type === "video" ? "视频链接（文件、YouTube、Vimeo、Bilibili）" : "嵌入链接"} value={b.url} onChange={(e) => set(i, { url: e.target.value })} />
              <input className={inputClass} placeholder={b.type === "file" ? "文件名" : "标题（可选）"} value={b.title} onChange={(e) => set(i, { title: e.target.value })} />
              {b.type === "video" && (
                <input className={inputClass} inputMode="numeric" placeholder="时长（秒，可选）" value={b.durationSeconds} onChange={(e) => set(i, { durationSeconds: e.target.value.replace(/\D/g, "") })} />
              )}
              {(b.type === "video" || b.type === "embed") && (
                <textarea className={inputClass} rows={3} placeholder="字幕稿（粘贴文字；会进入搜索，也供 AI 助教引用）" value={b.transcript} onChange={(e) => set(i, { transcript: e.target.value })} />
              )}
            </>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {(Object.keys(BLOCK_LABELS) as DraftBlock["type"][]).map((type) => (
          <Button key={type} variant="outline" size="sm" onClick={() => onChange([...blocks, blankBlock(type)])}>
            <Plus /> {BLOCK_LABELS[type]}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** Resource links and files attached to a lesson. */
export function ResourceEditor({ resources, onChange }: { resources: LessonResource[]; onChange: (resources: LessonResource[]) => void }) {
  const set = (i: number, patch: Partial<LessonResource>) => onChange(resources.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {resources.map((r, i) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2">
          <select className={`${inputClass} w-auto`} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as LessonResource["kind"] })}>
            <option value="link">链接</option>
            <option value="file">文件</option>
          </select>
          <input className={`${inputClass} min-w-32 flex-1`} placeholder="名称" value={r.title} onChange={(e) => set(i, { title: e.target.value })} />
          <input className={`${inputClass} min-w-40 flex-[2]`} placeholder="https://" value={r.url} onChange={(e) => set(i, { url: e.target.value })} />
          <Button variant="ghost" size="icon" aria-label="删除资源" onClick={() => onChange(resources.filter((_, j) => j !== i))}>
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange([...resources, { id: newId(), kind: "link", title: "", url: "" }])}>
        <Plus /> 添加资源
      </Button>
    </div>
  );
}


/** A quiz block's form: settings, then questions (single / multiple choice with "right" ticks, or short answers). */
function QuizEditor({ block: b, onChange }: { block: Extract<DraftBlock, { type: "quiz" }>; onChange: (patch: Partial<DraftBlock>) => void }) {
  const setQ = (i: number, patch: Partial<DraftQuestion>) => onChange({ questions: b.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  return (
    <div className="space-y-3">
      <input className={inputClass} placeholder="测验标题（可选）" value={b.title} onChange={(e) => onChange({ title: e.target.value })} />
      <div className="flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-1">
          及格分
          <input className={`${inputClass} w-16`} inputMode="numeric" value={b.passPercent} onChange={(e) => onChange({ passPercent: e.target.value.replace(/\D/g, "") })} />
        </label>
        <label className="flex items-center gap-1">
          最多作答
          <input className={`${inputClass} w-16`} inputMode="numeric" placeholder="不限" value={b.maxAttempts} onChange={(e) => onChange({ maxAttempts: e.target.value.replace(/\D/g, "") })} />
          次
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={b.instantFeedback} onChange={(e) => onChange({ instantFeedback: e.target.checked })} /> 交卷后显示答案和解析
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={b.gate} onChange={(e) => onChange({ gate: e.target.checked })} /> 通过后才解锁后面的课时
        </label>
      </div>
      {b.questions.map((q, i) => (
        <div key={q.id} className="space-y-2 rounded-lg bg-muted/50 p-3">
          <div className="flex gap-2">
            <select className={`${inputClass} w-auto`} value={q.kind} onChange={(e) => setQ(i, { kind: e.target.value as DraftQuestion["kind"] })}>
              <option value="single">单选</option>
              <option value="multiple">多选</option>
              <option value="short">简答</option>
            </select>
            <input className={inputClass} placeholder={`第 ${i + 1} 题`} value={q.prompt} onChange={(e) => setQ(i, { prompt: e.target.value })} />
            <Button variant="ghost" size="icon" aria-label="删除题目" disabled={b.questions.length === 1} onClick={() => onChange({ questions: b.questions.filter((_, j) => j !== i) })}>
              <Trash2 />
            </Button>
          </div>
          {q.kind === "short" ? (
            <textarea className={inputClass} rows={2} placeholder="可接受的答案（每行一个，不区分大小写）" value={q.accepted} onChange={(e) => setQ(i, { accepted: e.target.value })} />
          ) : (
            <div className="space-y-1">
              {q.options.map((o, k) => (
                <div key={o.id} className="flex items-center gap-2">
                  <input
                    type={q.kind === "single" ? "radio" : "checkbox"}
                    name={`correct-${q.id}`}
                    aria-label="正确答案"
                    checked={o.correct}
                    onChange={(e) => setQ(i, { options: q.options.map((x, m) => (m === k ? { ...x, correct: e.target.checked } : q.kind === "single" ? { ...x, correct: false } : x)) })}
                  />
                  <input className={inputClass} placeholder={`选项 ${k + 1}`} value={o.text} onChange={(e) => setQ(i, { options: q.options.map((x, m) => (m === k ? { ...x, text: e.target.value } : x)) })} />
                  <Button variant="ghost" size="icon" aria-label="删除选项" disabled={q.options.length <= 2} onClick={() => setQ(i, { options: q.options.filter((_, m) => m !== k) })}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button variant="ghost" size="sm" onClick={() => setQ(i, { options: [...q.options, { id: newId(), text: "", correct: false }] })}>
                <Plus /> 选项
              </Button>
            </div>
          )}
          <input className={inputClass} placeholder="解析（可选，交卷后显示）" value={q.explanation} onChange={(e) => setQ(i, { explanation: e.target.value })} />
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange({ questions: [...b.questions, blankQuestion()] })}>
        <Plus /> 添加题目
      </Button>
    </div>
  );
}
