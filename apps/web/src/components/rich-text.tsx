import { Link, useNavigate } from "@tanstack/react-router";
import { embedSrc, formatBytes, safeHref, safeSrc } from "@terminus/client";
import { t } from "@lingui/core/macro";
import { Paperclip } from "lucide-react";
import { Fragment, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { RichNode } from "@/lib/richtext";
import { cn } from "@/lib/utils";
import { useViewerId } from "@/lib/viewer";

/** What every link in user content carries: no window.opener, no ranking credit, marked as user-generated. */
export const UGC_REL = "noopener nofollow ugc";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The in-app path of a safe href (a "/path" or an absolute link to this origin), or null for an external link. */
function appPath(href: string): string | null {
  if (href.startsWith("/")) return href;
  if (typeof window === "undefined") return null;
  try {
    const url = new URL(href);
    return url.origin === window.location.origin ? url.pathname + url.search + url.hash : null;
  } catch {
    return null;
  }
}

/**
 * A link in user content. In-app links navigate client-side (a plain click only, so cmd-, ctrl-, shift- and
 * middle-clicks still open a new tab or window); external links open in a new tab with the UGC rel.
 */
function UgcLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const navigate = useNavigate();
  const path = appPath(href);
  if (!path)
    return (
      <a href={href} target="_blank" rel={UGC_REL} className={className}>
        {children}
      </a>
    );
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    void navigate({ href: path });
  };
  return (
    <a href={path} onClick={onClick} className={className}>
      {children}
    </a>
  );
}

/** Text with its marks. Unsafe links stay plain text; same-origin paths open in this tab. */
function Marked({ node }: { node: RichNode }) {
  let out: ReactNode = node.text ?? "";
  for (const mark of node.marks ?? []) {
    if (mark.type === "bold") out = <strong>{out}</strong>;
    else if (mark.type === "italic") out = <em>{out}</em>;
    else if (mark.type === "strike") out = <s>{out}</s>;
    else if (mark.type === "code") out = <code>{out}</code>;
    else if (mark.type === "link") {
      const href = safeHref(mark.attrs?.href);
      if (href) out = <UgcLink href={href}>{out}</UgcLink>;
    }
  }
  return <>{out}</>;
}

function Mention({ attrs }: { attrs?: Record<string, unknown> }) {
  const viewerId = useViewerId();
  const id = typeof attrs?.id === "string" ? attrs.id : "";
  const label = `@${String(attrs?.label ?? id)}`;
  const className = cn("mention", !!viewerId && id === viewerId && "mention-me");
  return UUID.test(id) ? (
    <Link to="/members/$actorId" params={{ actorId: id }} className={className}>
      {label}
    </Link>
  ) : (
    <span className={className}>{label}</span>
  );
}

export function FileChip({ url, name, size }: { url: string; name: string; size?: number }) {
  return (
    <a href={url} target="_blank" rel={UGC_REL} className="rt-file flex max-w-sm items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm no-underline hover:bg-muted">
      <Paperclip className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-foreground">{name}</span>
      {typeof size === "number" && <span className="shrink-0 text-meta text-muted-foreground">{formatBytes(size)}</span>}
    </a>
  );
}

function Img({ attrs, grid }: { attrs?: Record<string, unknown>; grid?: boolean }) {
  const src = safeSrc(attrs?.src);
  if (!src) return null;
  const alt = typeof attrs?.alt === "string" ? attrs.alt : "";
  return (
    <a href={src} target="_blank" rel={UGC_REL} className={cn("block overflow-hidden rounded-xl border bg-muted", grid ? "" : "w-fit max-w-full")}>
      <img src={src} alt={alt} loading="lazy" className={grid ? "aspect-square w-full object-cover" : "max-h-[28rem] max-w-full"} />
    </a>
  );
}

/** A video from an allowed provider in its own player; any other link stays a link. */
function Embed({ url }: { url: unknown }) {
  const src = embedSrc(url);
  if (!src) {
    const href = safeHref(url);
    return href ? (
      <p>
        <a href={href} target="_blank" rel={UGC_REL}>
          {href}
        </a>
      </p>
    ) : null;
  }
  return (
    <div className="rt-embed">
      <iframe
        src={src}
        title={t`Video`}
        loading="lazy"
        className="aspect-video w-full rounded-xl border bg-muted"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups"
        allow="fullscreen; picture-in-picture; encrypted-media"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
    </div>
  );
}

function LinkCard({ attrs }: { attrs?: Record<string, unknown> }) {
  const href = safeHref(attrs?.url);
  if (!href) return null;
  const title = typeof attrs?.title === "string" && attrs.title.trim() ? attrs.title.trim() : href;
  const description = typeof attrs?.description === "string" ? attrs.description.trim() : "";
  const image = safeSrc(attrs?.image);
  const siteName = typeof attrs?.siteName === "string" ? attrs.siteName.trim() : "";
  let host = "";
  try {
    const url = new URL(href, "https://terminus.invalid");
    if (url.hostname !== "terminus.invalid") host = url.hostname.replace(/^www\./i, "");
  } catch {
    // `safeHref` already rejects malformed links; keep the card useful if URL parsing still fails.
  }
  const site = siteName || host;
  return (
    <UgcLink
      href={href}
      className="rt-link-card flex max-w-xl overflow-hidden rounded-xl border bg-card text-card-foreground no-underline transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      {image && <img src={image} alt="" loading="lazy" className="h-24 w-28 shrink-0 self-center object-cover sm:h-28 sm:w-36" />}
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 px-3 py-2.5">
        {site && <span className="truncate text-meta text-muted-foreground">{site}</span>}
        <span className="line-clamp-1 font-medium">{title}</span>
        {description && <span className="rt-link-card-description text-sm text-muted-foreground">{description}</span>}
      </span>
    </UgcLink>
  );
}

const headingTag = (level: unknown) => (level === 1 || level === 2 ? "h2" : level === 3 ? "h3" : "h4");

function Nodes({ nodes, media }: { nodes: RichNode[]; media: boolean }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    // Two or more images in a row: a grid, as in the post composer's old attachment strip.
    if (node.type === "image" && nodes[i + 1]?.type === "image") {
      const run: RichNode[] = [];
      while (nodes[i]?.type === "image") run.push(nodes[i++]!);
      i--;
      if (media)
        out.push(
          <div key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {run.map((img, j) => (
              <Img key={j} attrs={img.attrs} grid />
            ))}
          </div>,
        );
      continue;
    }
    out.push(<Fragment key={i}>{renderNode(node, media)}</Fragment>);
  }
  return <>{out}</>;
}

function renderNode(node: RichNode, media: boolean): ReactNode {
  const children = node.content ? <Nodes nodes={node.content} media={media} /> : null;
  switch (node.type) {
    case "text":
      return <Marked node={node} />;
    case "paragraph":
      return <p>{children}</p>;
    case "heading": {
      const Tag = headingTag(node.attrs?.level);
      return <Tag>{children}</Tag>;
    }
    case "blockquote":
      return <blockquote>{children}</blockquote>;
    case "bulletList":
      return <ul>{children}</ul>;
    case "orderedList":
      return <ol start={typeof node.attrs?.start === "number" && node.attrs.start !== 1 ? node.attrs.start : undefined}>{children}</ol>;
    case "listItem":
      return <li>{children}</li>;
    case "codeBlock":
      return (
        <pre>
          <code>{(node.content ?? []).map((t) => t.text ?? "").join("")}</code>
        </pre>
      );
    case "horizontalRule":
      return <hr />;
    case "hardBreak":
      return <br />;
    case "mention":
      return <Mention attrs={node.attrs} />;
    case "image":
      return media ? <Img attrs={node.attrs} /> : null;
    case "file": {
      const url = safeSrc(node.attrs?.url);
      return media && url ? <FileChip url={url} name={String(node.attrs?.name ?? t`Attachment`)} size={typeof node.attrs?.size === "number" ? node.attrs.size : undefined} /> : null;
    }
    case "embed":
      return media ? <Embed url={node.attrs?.url} /> : null;
    case "linkCard":
      return <LinkCard attrs={node.attrs} />;
    default:
      // A node this app does not know (a newer editor): its text, never its markup.
      return children;
  }
}

/**
 * The read-only view of rich text (posts, comments, messages, lessons, rules, About). Renders only the allowed nodes
 * as React elements, never HTML from the document. `media={false}` leaves images, files and videos out (feed cards
 * show them below); `clamp` cuts long text with a fade, as feed cards do.
 */
export function RichText({
  doc,
  className,
  media = true,
  clamp,
  onCut,
  compact,
}: {
  doc: { content?: unknown[] } | null | undefined;
  className?: string;
  media?: boolean;
  clamp?: boolean;
  /** Called with whether the clamp hides text, for a "see more" link. */
  onCut?: (cut: boolean) => void;
  /** Tighter spacing, for chat messages and comments. */
  compact?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    if (!clamp || !ref.current) return;
    const next = ref.current.scrollHeight > ref.current.clientHeight + 1;
    setCut(next);
    onCut?.(next);
  }, [clamp, doc, onCut]);
  return (
    <div ref={ref} className={cn("rich-text", compact && "rich-text-compact", clamp && "max-h-[5.5rem] overflow-hidden", cut && "rich-text-cut", className)}>
      <Nodes nodes={(doc?.content ?? []) as RichNode[]} media={media} />
    </div>
  );
}
