import { acceptFor, safeSrc, uploadFile, type UploadTarget } from "@terminus/client";
import { ImagePlus, Loader2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { FileChip, UGC_REL } from "@/components/rich-text";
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
      setError(e instanceof Error ? e.message : "上传失败，请重试");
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
}: {
  target: UploadTarget;
  onUploaded: (u: Uploaded) => void;
  multiple?: boolean;
  children: ReactNode;
  label?: string;
  className?: string;
  variant?: "ghost" | "outline";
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
          for (const f of files) {
            const done = await upload(f);
            if (done) onUploaded(done);
          }
        }}
      />
      <Button type="button" size="sm" variant={variant} aria-label={label} disabled={pending > 0} onClick={() => input.current?.click()}>
        {pending > 0 ? <Loader2 className="animate-spin" /> : null}
        {children}
      </Button>
      {error && <span className="mt-1 text-xs text-destructive">{error}</span>}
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
    <div className="flex items-center gap-3">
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
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1">
          <UploadButton target={target} variant="outline" onUploaded={(u) => onChange(u.url)}>
            {value ? "更换图片" : "上传图片"}
          </UploadButton>
          {value && (
            <Button type="button" size="sm" variant="ghost" onClick={() => onChange("")}>
              移除
            </Button>
          )}
        </div>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

/** Images (a grid, each opens full size) and file chips of a document: what feed cards show below the text. */
export function Attachments({ doc, className, preview }: { doc: { content?: unknown[] } | null | undefined; className?: string; /** Feed cards: the first image only, with a "+N" for the rest. */ preview?: boolean }) {
  const items = attachmentsOf(doc);
  if (items.length === 0) return null;
  const images = items.filter((n): n is ImageNode => n.type === "image");
  const files = items.filter((n): n is FileNode => n.type === "file");
  if (preview && images.length > 1) {
    return (
      <div className={cn("space-y-2", className)}>
        <a href={images[0]!.attrs.src} target="_blank" rel={UGC_REL} className="relative inline-block max-w-full overflow-hidden rounded-xl border bg-muted">
          <img src={images[0]!.attrs.src} alt={images[0]!.attrs.alt ?? ""} loading="lazy" className="max-h-60 max-w-full" />
          <span className="absolute right-2 bottom-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-medium text-white">+{images.length - 1}</span>
        </a>
        {files.map((f, i) => (
          <FileChip key={i} url={f.attrs.url} name={f.attrs.name} size={f.attrs.size} />
        ))}
      </div>
    );
  }
  return (
    <div className={cn("space-y-2", className)}>
      {images.length > 0 && (
        images.length === 1 ? (
          <a href={images[0]!.attrs.src} target="_blank" rel={UGC_REL} className="inline-block max-w-full overflow-hidden rounded-xl border bg-muted">
            <img src={images[0]!.attrs.src} alt={images[0]!.attrs.alt ?? ""} loading="lazy" className="max-h-[28rem] max-w-full" />
          </a>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {images.map((img, i) => (
              <a key={i} href={img.attrs.src} target="_blank" rel={UGC_REL} className="block overflow-hidden rounded-xl border bg-muted">
                <img src={img.attrs.src} alt={img.attrs.alt ?? ""} loading="lazy" className="aspect-square w-full object-cover" />
              </a>
            ))}
          </div>
        )
      )}
      {files.map((f, i) => (
        <FileChip key={i} url={f.attrs.url} name={f.attrs.name} size={f.attrs.size} />
      ))}
    </div>
  );
}
