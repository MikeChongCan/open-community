import { Link } from "@tanstack/react-router";
import { acceptFor, safeSrc, uploadFile, type UploadTarget } from "@terminus/client";
import { plural, t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ImagePlus, Images, Paperclip } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { client } from "@/lib/api";
import { cn } from "@/lib/utils";

/** A completed upload, as the API returns it. */
export type Uploaded = Awaited<ReturnType<typeof client.uploads.complete>>;

type Node = { type?: string; attrs?: Record<string, unknown>; content?: Node[] };
type ImageNode = { type: "image"; attrs: { src: string; alt?: string } };
type FileNode = { type: "file"; attrs: { url: string; name: string; size: number; contentType: string } };

/** Image and file nodes of a document, in order (top level and inside paragraphs). */
export function attachmentsOf(doc: { content?: unknown[] } | null | undefined) {
  const out: (ImageNode | FileNode)[] = [];
  const walk = (n: Node) => {
    if (n.type === "image") {
      if (safeSrc(n.attrs?.src)) out.push(n as ImageNode);
    } else if (n.type === "file") {
      if (safeSrc(n.attrs?.url)) out.push(n as FileNode);
    }
    else n.content?.forEach(walk);
  };
  ((doc?.content ?? []) as Node[]).forEach(walk);
  return out;
}

/**
 * Told that a file is on its way, by someone who counts it as theirs. The function returned is called once when it
 * ends, saying whether it arrived; it answers false when the result is no longer wanted.
 */
export type TrackUpload = () => (arrived: boolean) => boolean;

/** Uploads files for a purpose and context; `pending` counts files on their way. */
export function useUpload(target: UploadTarget) {
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const upload = async (file: File) => {
    setError(null);
    setPending((n) => n + 1);
    try {
      return await uploadFile(client, { body: file, contentType: file.type, size: file.size, name: file.name }, target);
    } catch (e) {
      setError(e instanceof Error ? e.message : t`Upload failed. Please try again.`);
      return null;
    } finally {
      setPending((n) => n - 1);
    }
  };
  return { upload, pending, error, clearError: () => setError(null) };
}

/** A button that opens the file picker and uploads what is chosen. */
export function UploadButton({
  target,
  onUploaded,
  multiple,
  children,
  label,
  className,
  variant = "ghost",
  track,
}: {
  target: UploadTarget;
  onUploaded: (u: Uploaded, file: File) => void;
  multiple?: boolean;
  children: ReactNode;
  label?: string;
  className?: string;
  variant?: "ghost" | "outline";
  track?: TrackUpload;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { upload, pending, error } = useUpload(target);
  return (
    <span className={cn("inline-flex flex-col", className)}>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={acceptFor(target.purpose)}
        aria-label={label}
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          // All counted before the first is sent, so none of them can join a later draft.
          const ends = files.map(() => track?.());
          for (const [i, f] of files.entries()) {
            const done = await upload(f);
            if ((ends[i]?.(!!done) ?? true) && done) onUploaded(done, f);
          }
        }}
      />
      <Button type="button" size="sm" variant={variant} aria-label={label} pending={pending > 0} onClick={() => input.current?.click()}>
        {children}
      </Button>
      {error && <span className="mt-1 text-meta text-destructive">{error}</span>}
    </span>
  );
}

/** An image setting (avatar, logo, cover): preview, upload or replace, remove. */
export function ImageUploadField({
  value,
  onChange,
  target,
  shape = "square",
  hint,
}: {
  value: string;
  onChange: (url: string) => void;
  target: UploadTarget;
  shape?: "circle" | "square" | "wide";
  hint?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div
        className={cn(
          "flex shrink-0 items-center justify-center overflow-hidden border bg-muted text-muted-foreground",
          shape === "circle" && "size-16 rounded-full",
          shape === "square" && "size-16 rounded-xl",
          shape === "wide" && "aspect-[2/1] w-40 rounded-xl",
        )}
      >
        {value ? <img src={value} alt="" className="size-full object-cover" /> : <ImagePlus className="size-5" />}
      </div>
      {/* Never narrower than its button: it moves under the preview instead. */}
      <div className="min-w-min flex-1 basis-0 space-y-1">
        <div className="flex flex-wrap gap-1">
          <UploadButton target={target} variant="outline" onUploaded={(u) => onChange(u.url)}>
            {value ? <Trans>Change image</Trans> : <Trans>Upload image</Trans>}
          </UploadButton>
          {value && (
            <Button type="button" size="sm" variant="ghost" onClick={() => onChange("")}>
              <Trans>Remove</Trans>
            </Button>
          )}
        </div>
        {hint && <p className="text-meta text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

/** A drawn picture rather than a photograph: screenshots and exported charts arrive as PNG, GIF or SVG. */
const isGraphic = (src: string) => /\.(png|gif|svg)(?:[?#]|$)/i.test(src);

/**
 * A post's picture, in the feed and on its page: its own shape, held between 2:1 and 4:3 of the box it is in (an
 * `@container`), never taller than 300px (200 on a phone). A photo fills that; a chart or a screenshot is shown whole,
 * its edges carry the data.
 */
export function PostPicture({ src, className, lazy }: { src: string; className?: string; lazy?: boolean }) {
  return (
    <img
      src={src}
      alt=""
      loading={lazy ? "lazy" : undefined}
      className={cn(
        "block max-h-[min(75cqw,300px)] min-h-[min(50cqw,300px)] w-full max-shell:max-h-[min(75cqw,200px)] max-shell:min-h-[min(50cqw,200px)]",
        isGraphic(src) ? "object-contain" : "object-cover",
        className,
      )}
    />
  );
}

/**
 * What a feed card shows of a post's pictures and files, so one post never costs the next one its place: one picture
 * (the cover, else the first in the text) with "+N" for the others, and one line for the files. Both open the post.
 */
export function FeedMedia({ post, linked }: { post: { id: string; title: string | null; coverUrl: string | null; body: { content?: unknown[] } }; /** The card already links to the post by its title or text: this block adds no second stop for the keyboard. */ linked: boolean }) {
  const items = attachmentsOf(post.body);
  const images = items.filter((n): n is ImageNode => n.type === "image");
  const files = items.filter((n): n is FileNode => n.type === "file");
  const src = post.coverUrl ?? images[0]?.attrs.src;
  const more = images.filter((image) => image.attrs.src !== src).length;
  const { t } = useLingui();
  if (!src && !files.length) return null;
  const link = { to: "/posts/$postId" as const, params: { postId: post.id }, "aria-label": post.title ?? t`Open post`, ...(linked ? { tabIndex: -1, "aria-hidden": true } : {}) };
  const focus = "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
  const moreFiles = files.length - 1;
  return (
    <div className="mt-3 space-y-2">
      {src && (
        <Link {...link} className={cn("@container relative block overflow-hidden rounded-xl bg-muted dark:border", focus)}>
          <PostPicture src={src} lazy />
          {more > 0 && (
            <span className="absolute right-2 bottom-2 flex items-center gap-1 rounded-sm bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white tabular-nums">
              <Images className="size-3.5" aria-hidden />
              <span aria-hidden>{more}</span>
              <span className="sr-only">{plural(more, { one: "# more picture", other: "# more pictures" })}</span>
            </span>
          )}
        </Link>
      )}
      {files[0] && (
        <Link {...link} className={cn("flex min-h-6 max-w-full items-center gap-2 rounded-md text-sm text-muted-foreground hover:underline", focus)}>
          <Paperclip className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{files[0].attrs.name}</span>
          {moreFiles > 0 && <span className="shrink-0">+{moreFiles}</span>}
        </Link>
      )}
    </div>
  );
}
