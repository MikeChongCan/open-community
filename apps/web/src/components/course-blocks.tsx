import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, CheckCircle2, Circle, Clock, ExternalLink, FileText, Lock, Paperclip, Plus, Trash2, Upload } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { msg } from "@lingui/core/macro";
import type { MessageDescriptor } from "@lingui/core";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatNumber, uploadFile, uploadVideo, VIDEO_STATUS_LABELS, VIDEO_TYPES } from "@terminus/client";
import { HostedVideo } from "@/components/hosted-video";
import { client, orpc } from "@/lib/api";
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
function VideoBlock({ block, lessonId, onProgress }: { block: Extract<LessonBlock, { type: "video" }>; lessonId?: string; onProgress?: (percent: number, ended: boolean) => void }) {
  const { t } = useLingui();
  const embed = block.videoId ? null : videoEmbedUrl(block.url);
  const lastSent = useRef(0);
  const [showTranscript, setShowTranscript] = useState(false);
  const progress = {
    onTimeUpdate: (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const v = e.currentTarget;
      if (!onProgress || !v.duration) return;
      const percent = Math.floor((v.currentTime / v.duration) * 100);
      // Every 10 points is enough for the 90% rule.
      if (percent >= lastSent.current + 10) {
        lastSent.current = percent - (percent % 10);
        onProgress(lastSent.current, false);
      }
    },
    onEnded: () => onProgress?.(100, true),
  };
  return (
    <figure className="space-y-2">
      {block.title && <figcaption className="text-sm font-medium">{block.title}</figcaption>}
      {block.videoId ? (
        <HostedVideo videoId={block.videoId} lessonId={lessonId} label={block.title} {...progress} />
      ) : embed ? (
        <iframe src={embed} title={block.title ?? t`Video`} className="aspect-video w-full rounded-xl border" allow="fullscreen; picture-in-picture" allowFullScreen />
      ) : (
        <video src={block.url} controls className="aspect-video w-full rounded-xl bg-black" {...progress} />
      )}
      {block.transcript && (
        <div className="text-sm">
          <button type="button" className="text-muted-foreground hover:underline" onClick={() => setShowTranscript((v) => !v)}>
            {showTranscript ? <Trans>Hide transcript</Trans> : <Trans>Show transcript</Trans>}
          </button>
          {showTranscript && <p className="mt-2 max-h-72 overflow-y-auto rounded-xl bg-muted p-3 whitespace-pre-wrap text-muted-foreground">{block.transcript}</p>}
        </div>
      )}
    </figure>
  );
}

/** Lesson state icon: done, open, dripped (clock) or locked. */
export function LessonStateIcon({ lesson }: { lesson: LessonSummary }) {
  const { t } = useLingui();
  if (lesson.completed) return <CheckCircle2 className="size-4 shrink-0 text-success" aria-label={t`Completed`} />;
  if (lesson.lock?.kind === "drip") return <Clock className="size-4 shrink-0 text-muted-foreground" aria-label={t`Not unlocked yet`} />;
  if (lesson.lock) return <Lock className="size-4 shrink-0 text-muted-foreground" aria-label={t`Locked`} />;
  return <Circle className="size-4 shrink-0 text-muted-foreground" aria-label={t`Not completed`} />;
}

type ActivityBlock = Extract<LessonBlock, { type: "quiz" | "assignment" }>;

/** A lesson's blocks, in order. Quizzes and assignments are drawn by `renderActivity`; unknown block types are skipped. */
export function LessonBlocks({
  blocks,
  lessonId,
  onVideoProgress,
  renderActivity,
}: {
  blocks: LessonBlock[];
  /** The lesson the blocks are from: hosted videos are played through it (free previews included). */
  lessonId?: string;
  onVideoProgress?: (percent: number, ended: boolean) => void;
  renderActivity?: (block: ActivityBlock) => ReactNode;
}) {
  const { t } = useLingui();
  return (
    <div className="space-y-6">
      {blocks.map((block) => {
        switch (block.type) {
          case "text":
            return <DocView key={block.id} doc={block.doc} />;
          case "video":
            return <VideoBlock key={block.id} block={block} lessonId={lessonId} onProgress={onVideoProgress} />;
          case "embed":
            return (
              <figure key={block.id} className="space-y-2">
                {block.title && <figcaption className="text-sm font-medium">{block.title}</figcaption>}
                <iframe src={block.url} title={block.title ?? t`Embedded content`} className="aspect-video w-full rounded-xl border" allowFullScreen />
              </figure>
            );
          case "file":
            return (
              <a key={block.id} href={block.url} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-xl border p-3 text-sm hover:bg-muted">
                <FileText className="size-5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 font-medium break-words">{block.title}</span>
                <ExternalLink className="size-4 shrink-0 text-muted-foreground" />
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
      <h2 className="text-sm font-semibold">
        <Trans>Attachments and resources</Trans>
      </h2>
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
  | { id: string; type: "video"; url: string; videoId: string; title: string; durationSeconds: string; transcript: string }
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
        return [{ id: b.id, type: "video", url: b.url, videoId: b.videoId ?? "", title: b.title ?? "", durationSeconds: b.durationSeconds ? String(b.durationSeconds) : "", transcript: b.transcript ?? "" }];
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
        return { id: b.id, type: "video" as const, url: b.videoId ? "" : b.url, videoId: b.videoId || null, title: b.title || null, durationSeconds: b.durationSeconds ? Number(b.durationSeconds) : null, transcript: b.transcript || null };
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

const BLOCK_LABELS: Record<DraftBlock["type"], MessageDescriptor> = {
  text: msg`Text`,
  video: msg`Video`,
  embed: msg({ message: "Embed", context: "noun" }),
  file: msg`File`,
  quiz: msg`Quiz`,
  assignment: msg`Assignment`,
};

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
  if (type === "video") return { id: newId(), type, url: "", videoId: "", title: "", durationSeconds: "", transcript: "" };
  if (type === "embed") return { id: newId(), type, url: "", title: "", transcript: "" };
  if (type === "quiz") return { id: newId(), type, title: "", passPercent: "60", maxAttempts: "", instantFeedback: true, gate: false, questions: [blankQuestion()] };
  if (type === "assignment") return { id: newId(), type, title: "", instructions: EMPTY_DOC, dueAt: "", visibility: "instructors" };
  return { id: newId(), type, url: "", title: "" };
};

/** The block editor: a form per block, reordered with arrows. Images in text go to the course's space. */
export function BlockEditor({ blocks, onChange, courseId }: { blocks: DraftBlock[]; onChange: (blocks: DraftBlock[]) => void; courseId?: string }) {
  const { t } = useLingui();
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
            <span className="min-w-0 flex-1 text-meta font-medium text-muted-foreground">{t(BLOCK_LABELS[b.type])}</span>
            <Button variant="ghost" size="icon" aria-label={t`Move up`} disabled={i === 0} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t`Move down`} disabled={i === blocks.length - 1} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
            <Button variant="ghost" size="icon" aria-label={t`Delete block`} onClick={() => onChange(blocks.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
          {b.type === "text" ? (
            <RichTextEditor value={b.doc} onChange={(doc) => set(i, { doc })} placeholder={t`Body`} label={t`Body`} uploads={uploads} contentClassName="min-h-28" />
          ) : b.type === "quiz" ? (
            <QuizEditor block={b} onChange={(patch) => set(i, patch)} />
          ) : b.type === "assignment" ? (
            <>
              <input aria-label={t`Assignment title`} className={inputClass} placeholder={t`Assignment title`} value={b.title} onChange={(e) => set(i, { title: e.target.value })} />
              <RichTextEditor value={b.instructions} onChange={(instructions) => set(i, { instructions })} placeholder={t`Assignment instructions`} label={t`Assignment instructions`} uploads={uploads} contentClassName="min-h-20" />
              <div className="flex flex-wrap gap-2">
                <label className="min-w-48 flex-1 space-y-1 text-meta text-muted-foreground">
                  <Trans>Due date (optional; students get a reminder about 24 hours before)</Trans>
                  <input type="datetime-local" className={inputClass} value={b.dueAt} onChange={(e) => set(i, { dueAt: e.target.value })} />
                </label>
                <label className="min-w-48 flex-1 space-y-1 text-meta text-muted-foreground">
                  <Trans>Who can see submissions</Trans>
                  <select className={inputClass} value={b.visibility} onChange={(e) => set(i, { visibility: e.target.value as "course" | "instructors" })}>
                    <option value="instructors">{t`Instructors and TAs only`}</option>
                    <option value="course">{t`Classmates in the course (peer review)`}</option>
                  </select>
                </label>
              </div>
            </>
          ) : (
            <>
              {b.type === "video" && courseId && (
                <VideoUploadField
                  courseId={courseId}
                  videoId={b.videoId}
                  onUploaded={(v) => set(i, { videoId: v.id, url: "", durationSeconds: b.durationSeconds || (v.durationSeconds ? String(v.durationSeconds) : "") })}
                  onDurationKnown={(seconds) => !b.durationSeconds && set(i, { durationSeconds: String(seconds) })}
                  onClear={() => set(i, { videoId: "" })}
                />
              )}
              {!(b.type === "video" && b.videoId) && (
                <input aria-label={b.type === "file" ? t`File link` : b.type === "video" ? t`Or enter a video link (file, YouTube, Vimeo, Bilibili)` : t`Embed link`} className={inputClass} placeholder={b.type === "file" ? t`File link` : b.type === "video" ? t`Or enter a video link (file, YouTube, Vimeo, Bilibili)` : t`Embed link`} value={b.url} onChange={(e) => set(i, { url: e.target.value })} />
              )}
              <input aria-label={b.type === "file" ? t`File name` : t`Title (optional)`} className={inputClass} placeholder={b.type === "file" ? t`File name` : t`Title (optional)`} value={b.title} onChange={(e) => set(i, { title: e.target.value })} />
              {b.type === "video" && (
                <input aria-label={t`Duration (seconds, optional)`} className={inputClass} inputMode="numeric" placeholder={t`Duration (seconds, optional)`} value={b.durationSeconds} onChange={(e) => set(i, { durationSeconds: e.target.value.replace(/\D/g, "") })} />
              )}
              {(b.type === "video" || b.type === "embed") && (
                <textarea aria-label={t`Transcript`} className={inputClass} rows={3} placeholder={t`Transcript (paste text; it's searchable and the AI TA can cite it)`} value={b.transcript} onChange={(e) => set(i, { transcript: e.target.value })} />
              )}
            </>
          )}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        {(Object.keys(BLOCK_LABELS) as DraftBlock["type"][]).map((type) => (
          <Button key={type} variant="outline" size="sm" onClick={() => onChange([...blocks, blankBlock(type)])}>
            <Plus /> {t(BLOCK_LABELS[type])}
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * Reads a video file in the browser before it is uploaded: its length, and a poster frame (a JPEG, about a tenth of
 * the way in). Best effort: formats the browser cannot decode give nothing.
 */
function readVideoFile(file: File): Promise<{ durationSeconds: number | null; poster: Blob | null }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    let done = false;
    const finish = (r: { durationSeconds: number | null; poster: Blob | null }) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ durationSeconds: null, poster: null }), 15_000);
    v.muted = true;
    v.preload = "metadata";
    v.onerror = () => (clearTimeout(timer), finish({ durationSeconds: null, poster: null }));
    v.onloadedmetadata = () => {
      if (!Number.isFinite(v.duration) || v.duration <= 0) return (clearTimeout(timer), finish({ durationSeconds: null, poster: null }));
      // A seek always happens (a frame at 0 may not fire `seeked`), at most five seconds in.
      v.currentTime = Math.max(0.1, Math.min(5, v.duration / 10));
    };
    v.onseeked = () => {
      const durationSeconds = Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) : null;
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1280 / (v.videoWidth || 1280));
      canvas.width = Math.round((v.videoWidth || 1280) * scale);
      canvas.height = Math.round((v.videoHeight || 720) * scale);
      canvas.getContext("2d")?.drawImage(v, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((poster) => (clearTimeout(timer), finish({ durationSeconds, poster })), "image/jpeg", 0.8);
    };
    v.src = url;
  });
}

/**
 * Uploads a lesson video (to Cloudflare Stream or the deployment's storage, as the server is set up) with progress,
 * then shows its processing state until it is ready. The block then plays it through the access-checked API.
 */
function VideoUploadField({
  courseId,
  videoId,
  onUploaded,
  onDurationKnown,
  onClear,
}: {
  courseId: string;
  videoId: string;
  onUploaded: (video: { id: string; durationSeconds: number | null }) => void;
  onDurationKnown: (seconds: number) => void;
  onClear: () => void;
}) {
  const { t } = useLingui();
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const video = useQuery({
    ...orpc.videos.get.queryOptions({ input: { videoId } }),
    enabled: !!videoId,
    // Stream processes for a while; check every five seconds until it is ready or failed.
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "ready" || q.state.data.status === "error") ? false : 5000),
  });
  const v = video.data;
  const percent = progress !== null ? formatNumber(progress, { style: "percent", maximumFractionDigits: 0 }) : "";
  const durationSent = useRef(false);
  if (v?.status === "ready" && v.durationSeconds && !durationSent.current) {
    durationSent.current = true;
    queueMicrotask(() => onDurationKnown(v.durationSeconds!));
  }
  const pick = async (file: File) => {
    setError(null);
    setProgress(0);
    try {
      const facts = await readVideoFile(file);
      // The poster frame becomes the video's thumbnail (Stream makes its own; storage videos use this one).
      const poster = facts.poster
        ? await uploadFile(client, { body: facts.poster, contentType: "image/jpeg", size: facts.poster.size, name: "poster.jpg" }, { purpose: "cover", spaceId: courseId }).catch(() => null)
        : null;
      const uploaded = await uploadVideo(client, file, { courseId, durationSeconds: facts.durationSeconds, thumbnailUrl: poster?.url ?? null, onProgress: setProgress });
      durationSent.current = false;
      onUploaded(uploaded);
    } catch (e) {
      setError(e instanceof Error ? e.message : t`Upload failed. Please try again.`);
    } finally {
      setProgress(null);
    }
  };
  return (
    <div className="space-y-1 text-sm">
      <input ref={input} type="file" hidden accept={VIDEO_TYPES.join(",")} aria-label={t`Choose a video file`} onChange={(e) => (e.target.files?.[0] && void pick(e.target.files[0]), (e.target.value = ""))} />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" pending={progress !== null} onClick={() => input.current?.click()}>
          <Upload /> {videoId ? t`Upload a new video` : t`Upload video file`}
        </Button>
        {progress !== null && <span className="text-muted-foreground tabular-nums">{t`Uploading ${percent}`}</span>}
        {progress === null && v && (
          <span className={v.status === "error" ? "text-destructive" : "text-muted-foreground"}>
            {v.filename} · {VIDEO_STATUS_LABELS[v.status]}
            {v.status === "processing" && <> {t`(you can save now; students can watch once processing finishes)`}</>}
            {v.status === "error" && v.error ? `: ${v.error}` : ""}
          </span>
        )}
        {videoId && progress === null && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            <Trans>Use a link instead</Trans>
          </Button>
        )}
      </div>
      {error && <p className="text-destructive">{error}</p>}
    </div>
  );
}

/** Resource links and files attached to a lesson. */
export function ResourceEditor({ resources, onChange }: { resources: LessonResource[]; onChange: (resources: LessonResource[]) => void }) {
  const { t } = useLingui();
  const set = (i: number, patch: Partial<LessonResource>) => onChange(resources.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      {resources.map((r, i) => (
        <div key={r.id} className="flex flex-wrap items-center gap-2">
          <select aria-label={t`Resource type`} className={`${inputClass} w-auto`} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as LessonResource["kind"] })}>
            <option value="link">{t`Link`}</option>
            <option value="file">{t`File`}</option>
          </select>
          <input aria-label={t`Name`} className={`${inputClass} min-w-32 flex-1`} placeholder={t`Name`} value={r.title} onChange={(e) => set(i, { title: e.target.value })} />
          <input aria-label={t`Resource address`} className={`${inputClass} min-w-40 flex-[2]`} placeholder="https://" value={r.url} onChange={(e) => set(i, { url: e.target.value })} />
          <Button variant="ghost" size="icon" aria-label={t`Delete resource`} onClick={() => onChange(resources.filter((_, j) => j !== i))}>
            <Trash2 />
          </Button>
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange([...resources, { id: newId(), kind: "link", title: "", url: "" }])}>
        <Plus /> <Trans>Add resource</Trans>
      </Button>
    </div>
  );
}


/** A quiz block's form: settings, then questions (single / multiple choice with "right" ticks, or short answers). */
function QuizEditor({ block: b, onChange }: { block: Extract<DraftBlock, { type: "quiz" }>; onChange: (patch: Partial<DraftBlock>) => void }) {
  const { t } = useLingui();
  const setQ = (i: number, patch: Partial<DraftQuestion>) => onChange({ questions: b.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) });
  return (
    <div className="space-y-3">
      <input aria-label={t`Quiz title`} className={inputClass} placeholder={t`Quiz title (optional)`} value={b.title} onChange={(e) => onChange({ title: e.target.value })} />
      <div className="flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-1">
          <Trans>Pass mark</Trans>
          <input className={`${inputClass} w-16`} inputMode="numeric" value={b.passPercent} onChange={(e) => onChange({ passPercent: e.target.value.replace(/\D/g, "") })} />
        </label>
        <label className="flex items-center gap-1">
          <Trans>Max attempts</Trans>
          <input className={`${inputClass} w-20`} inputMode="numeric" placeholder={t`No limit`} value={b.maxAttempts} onChange={(e) => onChange({ maxAttempts: e.target.value.replace(/\D/g, "") })} />
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={b.instantFeedback} onChange={(e) => onChange({ instantFeedback: e.target.checked })} /> <Trans>Show answers and explanations after submitting</Trans>
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={b.gate} onChange={(e) => onChange({ gate: e.target.checked })} /> <Trans>Lock the lessons after it until passed</Trans>
        </label>
      </div>
      {b.questions.map((q, i) => (
        <div key={q.id} className="space-y-2 rounded-lg bg-muted/50 p-3">
          <div className="flex gap-2">
            <select aria-label={t`Question type`} className={`${inputClass} w-auto`} value={q.kind} onChange={(e) => setQ(i, { kind: e.target.value as DraftQuestion["kind"] })}>
              <option value="single">{t`Single choice`}</option>
              <option value="multiple">{t`Multiple choice`}</option>
              <option value="short">{t`Short answer`}</option>
            </select>
            <input aria-label={t`Question ${i + 1}`} className={inputClass} placeholder={t`Question ${i + 1}`} value={q.prompt} onChange={(e) => setQ(i, { prompt: e.target.value })} />
            <Button variant="ghost" size="icon" aria-label={t`Delete question`} disabled={b.questions.length === 1} onClick={() => onChange({ questions: b.questions.filter((_, j) => j !== i) })}>
              <Trash2 />
            </Button>
          </div>
          {q.kind === "short" ? (
            <textarea aria-label={t`Accepted answers`} className={inputClass} rows={2} placeholder={t`Accepted answers (one per line, not case-sensitive)`} value={q.accepted} onChange={(e) => setQ(i, { accepted: e.target.value })} />
          ) : (
            <div className="space-y-1">
              {q.options.map((o, k) => (
                <div key={o.id} className="flex items-center gap-2">
                  <input
                    type={q.kind === "single" ? "radio" : "checkbox"}
                    name={`correct-${q.id}`}
                    aria-label={t`Correct answer`}
                    checked={o.correct}
                    onChange={(e) => setQ(i, { options: q.options.map((x, m) => (m === k ? { ...x, correct: e.target.checked } : q.kind === "single" ? { ...x, correct: false } : x)) })}
                  />
                  <input aria-label={t`Option ${k + 1}`} className={inputClass} placeholder={t`Option ${k + 1}`} value={o.text} onChange={(e) => setQ(i, { options: q.options.map((x, m) => (m === k ? { ...x, text: e.target.value } : x)) })} />
                  <Button variant="ghost" size="icon" aria-label={t`Delete option`} disabled={q.options.length <= 2} onClick={() => setQ(i, { options: q.options.filter((_, m) => m !== k) })}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
              <Button variant="ghost" size="sm" onClick={() => setQ(i, { options: [...q.options, { id: newId(), text: "", correct: false }] })}>
                <Plus /> <Trans>Option</Trans>
              </Button>
            </div>
          )}
          <input aria-label={t`Explanation`} className={inputClass} placeholder={t`Explanation (optional, shown after submitting)`} value={q.explanation} onChange={(e) => setQ(i, { explanation: e.target.value })} />
        </div>
      ))}
      <Button variant="outline" size="sm" onClick={() => onChange({ questions: [...b.questions, blankQuestion()] })}>
        <Plus /> <Trans>Add question</Trans>
      </Button>
    </div>
  );
}
