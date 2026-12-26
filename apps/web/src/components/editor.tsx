import { Extension, Node as TiptapNode } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Mention from "@tiptap/extension-mention";
import { AllSelection, PluginKey, Selection } from "@tiptap/pm/state";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, ReactRenderer, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { acceptFor, EMBED_PROVIDERS, embedSrc, formatBytes, intlTag, isImageType, safeHref, safeSrc, uploadFile, type UploadTarget } from "@terminus/client";
import {
  AtSign,
  Bold,
  Code,
  Film,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Paperclip,
  Quote,
  Smile,
  SquareCode,
  Strikethrough,
} from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import type { TrackUpload } from "@/components/uploads";
import { client } from "@/lib/api";
import { cleanDoc, EMPTY_DOC, type Doc, type RichNode } from "@/lib/richtext";
import { cn } from "@/lib/utils";
import { selectedClass } from "@/components/ui/selected";

type MentionActor = { id: string; kind: "human" | "agent"; handle: string; displayName: string; avatarUrl: string | null };

/** An uploaded file, shown in the editor as a chip (the read-only view links it with its size). */
const FileNode = TiptapNode.create({
  name: "file",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({ url: { default: null }, name: { default: null }, size: { default: null }, contentType: { default: null } }),
  parseHTML: () => [
    {
      tag: "div[data-file]",
      getAttrs: (el) => ({
        url: el.getAttribute("data-url"),
        name: el.getAttribute("data-name"),
        size: Number(el.getAttribute("data-size")) || null,
        contentType: el.getAttribute("data-content-type"),
      }),
    },
  ],
  renderHTML: ({ node }) => [
    "div",
    { "data-file": "", "data-url": node.attrs.url, "data-name": node.attrs.name, "data-size": node.attrs.size, "data-content-type": node.attrs.contentType },
    ["span", { class: "rt-file" }, `📎 ${node.attrs.name ?? t`Attachment`}${node.attrs.size ? ` · ${formatBytes(node.attrs.size)}` : ""}`],
  ],
});

/** A video from an allowed provider; the player URL always comes from `embedSrc`, never from the document. */
const EmbedNode = TiptapNode.create({
  name: "embed",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({ url: { default: null } }),
  parseHTML: () => [{ tag: "div[data-embed]", getAttrs: (el) => ({ url: el.getAttribute("data-embed") }) }],
  renderHTML: ({ node }) => [
    "div",
    { "data-embed": node.attrs.url, class: "rt-embed" },
    ["iframe", { src: embedSrc(node.attrs.url) ?? "about:blank", sandbox: "allow-scripts allow-same-origin allow-presentation", title: t`Video`, frameborder: "0" }],
  ],
});

/** An imported preview card. It is an atom so editing surrounding text does not flatten its metadata. */
const LinkCardNode = TiptapNode.create({
  name: "linkCard",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    url: { default: null },
    title: { default: null },
    description: { default: null },
    image: { default: null },
    siteName: { default: null },
  }),
  parseHTML: () => [
    {
      tag: "div[data-link-card]",
      getAttrs: (el) => ({
        url: el.getAttribute("data-url"),
        title: el.getAttribute("data-title"),
        description: el.getAttribute("data-description"),
        image: el.getAttribute("data-image"),
        siteName: el.getAttribute("data-site-name"),
      }),
    },
  ],
  renderHTML: ({ node }) => {
    const url = typeof node.attrs.url === "string" ? node.attrs.url : "";
    const title = typeof node.attrs.title === "string" && node.attrs.title ? node.attrs.title : url;
    const description = typeof node.attrs.description === "string" ? node.attrs.description : "";
    const image = typeof node.attrs.image === "string" ? node.attrs.image : "";
    const siteName = typeof node.attrs.siteName === "string" ? node.attrs.siteName : "";
    let host = "";
    try {
      const parsed = new URL(url, "https://terminus.invalid");
      if (parsed.hostname !== "terminus.invalid") host = parsed.hostname.replace(/^www\./i, "");
    } catch {
      // The rendered URL itself is still kept in the atom attributes.
    }
    const site = siteName || host;
    const children: (string | [string, Record<string, unknown>, ...(string | [string, Record<string, unknown>, string])[]])[] = [];
    const safeImage = safeSrc(image);
    if (safeImage) children.push(["img", { src: safeImage, alt: "", class: "h-24 w-28 shrink-0 self-center object-cover sm:h-28 sm:w-36" }]);
    const body: [string, Record<string, unknown>, ...(string | [string, Record<string, unknown>, string])[]] = [
      "span",
      { class: "flex min-w-0 flex-1 flex-col justify-center gap-1 px-3 py-2.5" },
    ];
    if (site) body.push(["span", { class: "truncate text-meta text-muted-foreground" }, site]);
    body.push(["span", { class: "line-clamp-1 font-medium" }, title]);
    if (description) body.push(["span", { class: "rt-link-card-description text-sm text-muted-foreground" }, description]);
    children.push(body);
    return [
      "div",
      {
        "data-link-card": "",
        "data-url": url,
        "data-title": title,
        "data-description": description,
        "data-image": image,
        "data-site-name": siteName,
        class: "rt-link-card flex max-w-xl overflow-hidden rounded-xl border bg-card text-card-foreground no-underline",
      },
      ...children,
    ];
  },
});

function editorLinkHref(value: string) {
  const raw = value.trim();
  if (raw.startsWith("/")) return safeHref(raw);
  return safeHref(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
}

/** Enter sends (chat); Shift+Enter, lists, code blocks and an open @ list keep their own Enter. */
const SubmitOnEnter = Extension.create<{ submit: () => (() => void) | null }>({
  name: "submitOnEnter",
  priority: 1000,
  // A getter, not the ref: TipTap copies option objects, which would keep the first render's callback.
  addOptions: () => ({ submit: () => null }),
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const submit = this.options.submit();
        if (!submit || editor.view.composing || mentionKey.getState(editor.state)?.active) return false;
        if (editor.isActive("codeBlock") || editor.isActive("listItem")) return false;
        submit();
        return true;
      },
    };
  },
});

/** Selects the last `match` in the document and focuses, without scrolling: typing replaces it. */
function selectLast(editor: Editor, match: string) {
  let range: { from: number; to: number } | undefined;
  editor.state.doc.descendants((node, pos) => {
    const at = node.text?.lastIndexOf(match) ?? -1;
    if (at >= 0) range = { from: pos + at, to: pos + at + match.length };
  });
  if (!range) return;
  editor.commands.setTextSelection(range);
  editor.view.focus();
}

function caretIfAll(editor: Editor) {
  if (editor.state.selection instanceof AllSelection) editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
}

type MentionListHandle = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

/** The @ list: members and agents from the directory (agents marked), picked with the arrows and Enter or a click. */
function MentionList({ items, command, clientRect, editor, ref }: SuggestionProps<MentionActor> & { ref?: Ref<MentionListHandle> }) {
  const [index, setIndex] = useState(0);
  const [height, setHeight] = useState(0);
  const measure = useCallback((el: HTMLDivElement | null) => setHeight(el?.offsetHeight ?? 0), [items]);
  useEffect(() => setIndex(0), [items]);
  const pick = (i: number) => {
    const a = items[i];
    if (a) command({ id: a.id, label: a.handle });
  };
  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (event.key === "ArrowDown") return setIndex((i) => (i + 1) % Math.max(items.length, 1)), true;
      if (event.key === "ArrowUp") return setIndex((i) => (i + items.length - 1) % Math.max(items.length, 1)), true;
      if (event.key === "Enter" || event.key === "Tab") return pick(index), true;
      return false;
    },
  }));
  // Positioned inside the editor's box (dialogs move with a transform, so fixed positions would drift).
  const rect = clientRect?.();
  const box = (editor.view.dom.closest("[data-editor-box]") as HTMLElement | null)?.getBoundingClientRect();
  if (!rect || !box) return null;
  const visibleBottom = window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight;
  const above = rect.bottom + 4 + height > visibleBottom && rect.top - 4 - height > 0;
  return (
    <div
      ref={measure}
      role="listbox"
      aria-label={t`Mention a member`}
      className="absolute z-50 w-64 overflow-hidden rounded-xl border bg-popover p-1 shadow-float"
      style={{ left: Math.max(0, Math.min(rect.left - box.left, box.width - 256)), top: above ? rect.top - box.top - 4 - height : rect.bottom - box.top + 4 }}
    >
      {items.length === 0 ? (
        <p className="px-2.5 py-2 text-sm text-muted-foreground">{t`No members found`}</p>
      ) : (
        items.map((a, i) => (
          <button
            key={a.id}
            type="button"
            role="option"
            aria-selected={i === index}
            className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm", i === index && "bg-foreground/8")}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setIndex(i)}
            onClick={() => pick(i)}
          >
            <ActorAvatar actor={a} size={24} />
            <span className="min-w-0 flex-1 truncate font-medium">{a.displayName}</span>
            {a.kind === "agent" ? <AgentBadge /> : <span className="truncate text-meta text-muted-foreground">@{a.handle}</span>}
          </button>
        ))
      )}
    </div>
  );
}

const mentionKey = new PluginKey("mention");

const mentionSuggestion: Omit<SuggestionOptions<MentionActor>, "editor"> = {
  char: "@",
  pluginKey: mentionKey,
  // Chinese is written without spaces, so an @ right after a character (no space before it) opens the list too.
  allowedPrefixes: null,
  items: async ({ query }) => {
    try {
      const page = await client.directory.list({ q: query.trim() || undefined, limit: 8, claimedOnly: "true" });
      return page.items.map((m) => m.actor);
    } catch {
      return [];
    }
  },
  render: () => {
    let list: ReactRenderer<MentionListHandle, SuggestionProps<MentionActor>> | null = null;
    const mount = (props: SuggestionProps<MentionActor>) => {
      list = new ReactRenderer(MentionList, { props, editor: props.editor });
      props.editor.view.dom.closest("[data-editor-box]")?.appendChild(list.element);
    };
    return {
      onStart: mount,
      onUpdate: (props) => list?.updateProps(props),
      onKeyDown: (props) => {
        if (props.event.key === "Escape") {
          list?.destroy();
          list?.element.remove();
          list = null;
          return true;
        }
        return list?.ref?.onKeyDown(props) ?? false;
      },
      onExit: () => {
        list?.destroy();
        list?.element.remove();
        list = null;
      },
    };
  },
};

const EMOJI = ["😀", "😂", "🥹", "😊", "😍", "🤔", "😅", "😭", "👍", "👏", "🙏", "💪", "🎉", "🔥", "✨", "❤️", "👀", "✅", "🚀", "💡", "📌", "☕", "🌱", "🤝"];

export type EditorUploads = {
  /** Where images go (pasted, dropped or picked); none: no images here. */
  image?: UploadTarget;
  /** Where other files go; none: no attachments here. */
  file?: UploadTarget;
};

export type RichTextEditorHandle = { clear: () => void; focus: () => void; setContent: (doc: Doc) => void };

/**
 * The rich-text editor (TipTap) for everything people write: posts, comments, chat, lessons, the rules, the About
 * text, events and assignment submissions. It writes the ProseMirror JSON the API checks and `RichText` renders:
 * headings, bold / italic / strike, lists, quotes, code, links, @mentions (members and agents from the directory),
 * emoji, images and files through the upload API (also pasted or dropped) and videos from allowed providers.
 * `compact` (chat, comments) has a lighter toolbar; with `onSubmit`, Enter sends and Shift+Enter starts a new line.
 */
export function RichTextEditor({
  value,
  onChange,
  placeholder,
  compact,
  bare,
  uploads,
  onSubmit,
  onUploadingChange,
  onUploaded,
  track,
  noUploads,
  autoFocus,
  autoSelect,
  label,
  className,
  contentClassName,
  tools,
  actions,
  ref,
}: {
  /** The starting document (later changes come from the editor). */
  value?: Doc | null;
  onChange: (doc: Doc) => void;
  placeholder?: string;
  compact?: boolean;
  /** No border of its own (the post composer's card is the box). */
  bare?: boolean;
  uploads?: EditorUploads;
  onSubmit?: () => void;
  onUploadingChange?: (uploading: boolean) => void;
  /** A file that is now in the document at `url`; `unplaced` is its node when the editor closed before it arrived. */
  onUploaded?: (url: string, file: File, target: UploadTarget, unplaced?: RichNode) => void;
  /** For a caller whose own draft the files belong to. */
  track?: TrackUpload;
  /** Why a pasted or dropped file cannot be added while there is nowhere to upload to. */
  noUploads?: string;
  autoFocus?: boolean;
  /** A placeholder part of the starting document: selected once the editor is ready, so typing replaces it. */
  autoSelect?: string;
  label?: string;
  className?: string;
  contentClassName?: string;
  /** More buttons at the end of the full toolbar. */
  tools?: ReactNode;
  /** Next to the toolbar (the send button). */
  actions?: ReactNode;
  ref?: Ref<RichTextEditorHandle>;
}) {
  const { t } = useLingui();
  const placeholderText = placeholder ?? t`Write something…`;
  const submit = useRef<(() => void) | null>(null);
  submit.current = onSubmit ?? null;
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const uploadedRef = useRef(onUploaded);
  uploadedRef.current = onUploaded;
  const trackRef = useRef(track);
  trackRef.current = track;
  const noUploadsRef = useRef(noUploads);
  noUploadsRef.current = noUploads;
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "link" | "embed">(null);

  const uploadInto = async (editor: Editor, files: File[]) => {
    const targets = uploadsRef.current;
    setError(null);
    const wanted: { file: File; target: UploadTarget }[] = [];
    for (const file of files) {
      const image = isImageType(file.type);
      const target = image ? (targets?.image ?? targets?.file) : targets?.file;
      if (target) wanted.push({ file, target });
      else setError(noUploadsRef.current ?? (image ? t`Images can't be added here` : t`Only images can be added here`));
    }
    // All counted before the first is sent, so none of them can join a later draft.
    const ends = wanted.map(() => trackRef.current?.());
    for (const [i, { file, target }] of wanted.entries()) {
      setPending((n) => n + 1);
      try {
        const u = await uploadFile(client, { body: file, contentType: file.type, size: file.size, name: file.name }, target).catch((e: unknown) => {
          ends[i]?.(false);
          throw e;
        });
        if (ends[i]?.(true) === false) continue;
        const node = isImageType(u.contentType)
          ? { type: "image", attrs: { src: u.url, alt: u.filename } }
          : { type: "file", attrs: { url: u.url, name: u.filename, size: u.size, contentType: u.contentType } };
        uploadedRef.current?.(u.url, file, target, editor.isDestroyed ? node : undefined);
        if (!editor.isDestroyed) editor.chain().focus().insertContent(node).run();
      } catch (e) {
        setError(e instanceof Error ? e.message : t`Upload failed. Please try again.`);
      } finally {
        setPending((n) => n - 1);
      }
    }
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        underline: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: "https",
          HTMLAttributes: { target: "_blank", rel: "noopener nofollow ugc", class: null },
          isAllowedUri: (url, ctx) => {
            if (url.startsWith("/")) return !!safeHref(url);
            return ctx.defaultValidate(url) && !!editorLinkHref(url);
          },
        },
      }),
      Image.configure({ inline: false, allowBase64: false }),
      FileNode,
      EmbedNode,
      LinkCardNode,
      Mention.configure({ HTMLAttributes: { class: "mention" }, suggestion: mentionSuggestion }),
      Placeholder.configure({ placeholder: placeholderText }),
      SubmitOnEnter.configure({ submit: () => submit.current }),
    ],
    content: (value ?? EMPTY_DOC) as JSONContent,
    autofocus: autoFocus ? "end" : false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: cn("rich-text", compact && "rich-text-compact", contentClassName), ...(label ? { "aria-label": label } : {}), role: "textbox", "aria-multiline": "true" },
      handlePaste: (view, event) => {
        const files = [...(event.clipboardData?.files ?? [])];
        if (!files.length || !editor) return false;
        void uploadInto(editor, files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (moved || !files.length || !editor) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
        if (at) editor.commands.setTextSelection(at.pos);
        void uploadInto(editor, files);
        return true;
      },
    },
    // The editor can start with the whole (empty) document selected; a caret at the end lets Ctrl+B before typing work.
    onCreate: ({ editor }) => {
      caretIfAll(editor);
      if (autoSelect) selectLast(editor, autoSelect);
    },
    onFocus: ({ editor }) => caretIfAll(editor),
    onUpdate: ({ editor }) => changeRef.current(cleanDoc(editor.getJSON() as Doc)),
  });

  useEffect(() => onUploadingChange?.(pending > 0), [pending, onUploadingChange]);

  useImperativeHandle(
    ref,
    () => ({
      clear: () => editor?.commands.clearContent(true),
      focus: () => editor?.commands.focus("end"),
      setContent: (doc) => editor?.commands.setContent(doc as JSONContent, { emitUpdate: true }),
    }),
    [editor],
  );

  return (
    <div
      data-editor-box
      className={cn(
        "relative min-w-0",
        !bare && "rounded-lg border border-input bg-transparent focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background",
        className,
      )}
    >
      {!compact && editor && <Toolbar editor={editor} uploads={uploads} onFiles={(f) => uploadInto(editor, f)} panel={panel} setPanel={setPanel} pending={pending} bare={bare} tools={tools} />}
      {!compact && editor && panel && <UrlPanel editor={editor} kind={panel} onClose={() => setPanel(null)} />}
      <EditorContent editor={editor} className={cn(bare ? "py-1" : "px-3 py-2.5", compact ? "max-h-60 overflow-y-auto short-window:max-h-16 short-window:py-1.5" : "")} />
      {compact && editor && panel && <UrlPanel editor={editor} kind={panel} onClose={() => setPanel(null)} />}
      {compact && editor && (
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <CompactTools editor={editor} uploads={uploads} onFiles={(f) => uploadInto(editor, f)} setPanel={setPanel} pending={pending} />
          <span className="ml-auto" />
          {actions}
        </div>
      )}
      {error && <p className="px-3 pb-2 text-meta text-destructive">{error}</p>}
    </div>
  );
}

function ToolButton({ label, active, onClick, children, disabled }: { label: string; active?: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
      className={cn(
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 [&_svg]:size-4",
        active && cn(selectedClass, "hover:text-control-selected-foreground"),
      )}
    >
      {children}
    </button>
  );
}

/** Opens the file picker; picked files are uploaded into the editor. */
function PickFiles({ target, label, onFiles, children, multiple = true }: { target: UploadTarget; label: string; onFiles: (files: File[]) => void; children: ReactNode; multiple?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple={multiple}
        accept={acceptFor(target.purpose)}
        aria-label={label}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) onFiles(files);
        }}
      />
      <ToolButton label={label} onClick={() => input.current?.click()}>
        {children}
      </ToolButton>
    </>
  );
}

function EmojiMenu({ editor }: { editor: Editor }) {
  const { t } = useLingui();
  return (
    <Menu label={t`Insert emoji`} trigger={<Smile className="size-4" />}>
      <div className="grid grid-cols-8 gap-0.5 p-1">
        {EMOJI.map((e) => (
          <button key={e} type="button" className="size-8 rounded-md text-lg hover:bg-muted" onClick={() => editor.chain().focus().insertContent(e).run()}>
            {e}
          </button>
        ))}
      </div>
    </Menu>
  );
}

const Divider = () => <span role="separator" aria-orientation="vertical" className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** Fades the side of a one-row toolbar that has more beyond it. */
function useScrollEdges() {
  const [edges, setEdges] = useState({ start: false, end: false });
  const ref = useCallback((row: HTMLDivElement | null) => {
    if (!row) return;
    const measure = () => {
      const start = row.scrollLeft > 1;
      const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
      setEdges((old) => (old.start === start && old.end === end ? old : { start, end }));
    };
    const resized = new ResizeObserver(measure);
    resized.observe(row);
    row.addEventListener("scroll", measure, { passive: true });
    return () => {
      resized.disconnect();
      row.removeEventListener("scroll", measure);
    };
  }, []);
  const mask = edges.start || edges.end ? `linear-gradient(to right, ${edges.start ? "rgb(0 0 0 / 0.2), black 1.5rem" : "black"}, ${edges.end ? "black calc(100% - 1.5rem), rgb(0 0 0 / 0.2)" : "black"})` : undefined;
  return { ref, mask };
}

function useMarks(editor: Editor) {
  return useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      code: e.isActive("code"),
      codeBlock: e.isActive("codeBlock"),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
    }),
  });
}

function Toolbar({
  editor,
  uploads,
  onFiles,
  panel,
  setPanel,
  pending,
  bare,
  tools,
}: {
  editor: Editor;
  uploads?: EditorUploads;
  onFiles: (files: File[]) => void;
  panel: null | "link" | "embed";
  setPanel: (p: null | "link" | "embed") => void;
  pending: number;
  bare?: boolean;
  tools?: ReactNode;
}) {
  const { t } = useLingui();
  const s = useMarks(editor);
  const chain = () => editor.chain().focus();
  const row = useScrollEdges();
  return (
    <div
      ref={bare ? row.ref : undefined}
      role="toolbar"
      aria-label={t`Formatting`}
      className={cn(
        "flex items-center gap-0.5",
        // The composer's is always one row: what does not fit is reached sideways, and fades out to say so.
        bare
          ? "-mx-1.5 overflow-x-auto pb-1 [scrollbar-width:none] *:shrink-0 max-shell:sticky max-shell:-top-3 max-shell:z-10 max-shell:bg-popover max-shell:pt-1 max-shell:[&_button]:size-11 [&_[role=separator]]:mx-0.5"
          : "flex-wrap border-b px-1.5 py-1",
      )}
      style={bare ? { maskImage: row.mask } : undefined}
    >
      <ToolButton label={t`Heading`} active={s.h2} onClick={() => chain().toggleHeading({ level: 2 }).run()}>
        <Heading2 />
      </ToolButton>
      <ToolButton label={t`Subheading`} active={s.h3} onClick={() => chain().toggleHeading({ level: 3 }).run()}>
        <Heading3 />
      </ToolButton>
      <Divider />
      <ToolButton label={t`Bold`} active={s.bold} onClick={() => chain().toggleBold().run()}>
        <Bold />
      </ToolButton>
      <ToolButton label={t`Italic`} active={s.italic} onClick={() => chain().toggleItalic().run()}>
        <Italic />
      </ToolButton>
      <ToolButton label={t`Strikethrough`} active={s.strike} onClick={() => chain().toggleStrike().run()}>
        <Strikethrough />
      </ToolButton>
      <Divider />
      <ToolButton label={t`Bulleted list`} active={s.bullet} onClick={() => chain().toggleBulletList().run()}>
        <List />
      </ToolButton>
      <ToolButton label={t`Numbered list`} active={s.ordered} onClick={() => chain().toggleOrderedList().run()}>
        <ListOrdered />
      </ToolButton>
      <ToolButton label={t`Quote`} active={s.quote} onClick={() => chain().toggleBlockquote().run()}>
        <Quote />
      </ToolButton>
      <ToolButton label={t`Inline code`} active={s.code} onClick={() => chain().toggleCode().run()}>
        <Code />
      </ToolButton>
      <ToolButton label={t`Code block`} active={s.codeBlock} onClick={() => chain().toggleCodeBlock().run()}>
        <SquareCode />
      </ToolButton>
      <Divider />
      <ToolButton label={t`Link`} active={s.link || panel === "link"} onClick={() => setPanel(panel === "link" ? null : "link")}>
        <Link2 />
      </ToolButton>
      <ToolButton label={t`Mention a member`} onClick={() => chain().insertContent(" @").run()}>
        <AtSign />
      </ToolButton>
      <EmojiMenu editor={editor} />
      {uploads?.image && (
        <PickFiles target={uploads.image} label={t`Insert image`} onFiles={onFiles}>
          <ImagePlus />
        </PickFiles>
      )}
      {uploads?.file && (
        <PickFiles target={uploads.file} label={t`Add attachment`} onFiles={onFiles}>
          <Paperclip />
        </PickFiles>
      )}
      <ToolButton label={t`Embed video`} active={panel === "embed"} onClick={() => setPanel(panel === "embed" ? null : "embed")}>
        <Film />
      </ToolButton>
      {tools}
      {pending > 0 && (
        <span className="ml-1 inline-flex items-center gap-1 text-meta text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> <Trans>Uploading…</Trans>
        </span>
      )}
    </div>
  );
}

function CompactTools({ editor, uploads, onFiles, setPanel, pending }: { editor: Editor; uploads?: EditorUploads; onFiles: (files: File[]) => void; setPanel: (p: null | "link") => void; pending: number }) {
  const { t } = useLingui();
  const s = useMarks(editor);
  const chain = () => editor.chain().focus();
  return (
    // One row when the window is short: a second row of tools would cost a line of the conversation.
    <div role="toolbar" aria-label={t`Formatting`} className="flex min-w-0 flex-wrap items-center gap-0.5 short-window:flex-nowrap short-window:overflow-x-auto">
      {(uploads?.file ?? uploads?.image) && (
        <PickFiles target={(uploads.file ?? uploads.image)!} label={uploads.file ? t`Add attachment` : t`Insert image`} onFiles={onFiles}>
          {pending > 0 ? <Loader2 className="animate-spin" /> : uploads.file ? <Paperclip /> : <ImagePlus />}
        </PickFiles>
      )}
      <EmojiMenu editor={editor} />
      <ToolButton label={t`Mention a member`} onClick={() => chain().insertContent(" @").run()}>
        <AtSign />
      </ToolButton>
      <ToolButton label={t`Bold`} active={s.bold} onClick={() => chain().toggleBold().run()}>
        <Bold />
      </ToolButton>
      <ToolButton label={t`Italic`} active={s.italic} onClick={() => chain().toggleItalic().run()}>
        <Italic />
      </ToolButton>
      <ToolButton label={t`Inline code`} active={s.code} onClick={() => chain().toggleCode().run()}>
        <Code />
      </ToolButton>
      <ToolButton label={t`Link`} active={s.link} onClick={() => setPanel("link")}>
        <Link2 />
      </ToolButton>
    </div>
  );
}

/** Add or change a link on the selection (or insert the link itself), or embed a video link. */
function UrlPanel({ editor, kind, onClose }: { editor: Editor; kind: "link" | "embed"; onClose: () => void }) {
  const { t } = useLingui();
  const providers = new Intl.ListFormat(intlTag(), { type: "disjunction" }).format(EMBED_PROVIDERS);
  const [url, setUrl] = useState(() => (kind === "link" ? String(editor.getAttributes("link").href ?? "") : ""));
  const [problem, setProblem] = useState<string | null>(null);
  const apply = () => {
    const raw = url.trim();
    if (kind === "embed") {
      if (!embedSrc(raw)) return setProblem(t`Only video links from ${providers} are supported`);
      editor.chain().focus().insertContent({ type: "embed", attrs: { url: raw } }).run();
      return onClose();
    }
    if (!raw) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return onClose();
    }
    const href = editorLinkHref(raw);
    if (!href) return setProblem(t`Links must use http://, https://, mailto: or a path on this site (/…)`);
    if (editor.state.selection.empty && !editor.isActive("link")) {
      // What is typed next is not part of the link.
      editor.chain().focus().insertContent({ type: "text", text: raw, marks: [{ type: "link", attrs: { href } }] }).unsetMark("link").run();
    } else {
      editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    }
    onClose();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
      <input
        autoFocus
        className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        placeholder={kind === "link" ? "https://…" : t`${EMBED_PROVIDERS.join(" / ")} video link`}
        aria-label={kind === "link" ? t`Link address` : t`Video link`}
        value={url}
        onChange={(e) => (setUrl(e.target.value), setProblem(null))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            apply();
          }
          if (e.key === "Escape") onClose();
        }}
      />
      <Button size="sm" variant="outline" type="button" onClick={apply}>
        {kind === "link" ? t`OK` : t`Insert`}
      </Button>
      {kind === "link" && editor.isActive("link") && (
        <Button size="sm" variant="ghost" type="button" onClick={() => (editor.chain().focus().extendMarkRange("link").unsetLink().run(), onClose())}>
          <Trans>Remove link</Trans>
        </Button>
      )}
      <Button size="sm" variant="ghost" type="button" onClick={onClose}>
        <Trans>Cancel</Trans>
      </Button>
      {problem && <p className="w-full text-meta text-destructive">{problem}</p>}
    </div>
  );
}

