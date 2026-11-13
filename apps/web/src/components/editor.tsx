import { Extension, Node as TiptapNode } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import Mention from "@tiptap/extension-mention";
import { AllSelection, PluginKey, Selection } from "@tiptap/pm/state";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, ReactRenderer, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { acceptFor, EMBED_PROVIDERS, embedSrc, formatBytes, isImageType, safeHref, safeSrc, uploadFile, type UploadTarget } from "@terminus/client";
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
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { Menu } from "@/components/ui/menu";
import { client } from "@/lib/api";
import { cleanDoc, EMPTY_DOC, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";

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
    ["span", { class: "rt-file" }, `📎 ${node.attrs.name ?? "附件"}${node.attrs.size ? ` · ${formatBytes(node.attrs.size)}` : ""}`],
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
    ["iframe", { src: embedSrc(node.attrs.url) ?? "about:blank", sandbox: "allow-scripts allow-same-origin allow-presentation", title: "视频", frameborder: "0" }],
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
    if (site) body.push(["span", { class: "truncate text-xs text-muted-foreground" }, site]);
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

function caretIfAll(editor: Editor) {
  if (editor.state.selection instanceof AllSelection) editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)));
}

type MentionListHandle = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

/** The @ list: members and agents from the directory (agents marked), picked with the arrows and Enter or a click. */
function MentionList({ items, command, clientRect, editor, ref }: SuggestionProps<MentionActor> & { ref?: Ref<MentionListHandle> }) {
  const [index, setIndex] = useState(0);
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
  return (
    <div
      role="listbox"
      aria-label="提及成员"
      className="absolute z-50 w-64 overflow-hidden rounded-xl border bg-popover p-1 shadow-lg"
      style={{ left: Math.max(0, Math.min(rect.left - box.left, box.width - 256)), top: rect.bottom - box.top + 4 }}
    >
      {items.length === 0 ? (
        <p className="px-2.5 py-2 text-sm text-muted-foreground">没有找到成员</p>
      ) : (
        items.map((a, i) => (
          <button
            key={a.id}
            type="button"
            role="option"
            aria-selected={i === index}
            className={cn("flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm", i === index && "bg-accent")}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => setIndex(i)}
            onClick={() => pick(i)}
          >
            <ActorAvatar actor={a} size={24} showLevel={false} />
            <span className="min-w-0 flex-1 truncate font-medium">{a.displayName}</span>
            {a.kind === "agent" ? <AgentBadge /> : <span className="truncate text-xs text-muted-foreground">@{a.handle}</span>}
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
  // Chinese is written without spaces: "请@mia" opens the list too.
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
  placeholder = "写点什么……",
  compact,
  bare,
  uploads,
  onSubmit,
  onUploadingChange,
  autoFocus,
  label,
  className,
  contentClassName,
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
  autoFocus?: boolean;
  label?: string;
  className?: string;
  contentClassName?: string;
  /** Next to the toolbar (the send button). */
  actions?: ReactNode;
  ref?: Ref<RichTextEditorHandle>;
}) {
  const submit = useRef<(() => void) | null>(null);
  submit.current = onSubmit ?? null;
  const uploadsRef = useRef(uploads);
  uploadsRef.current = uploads;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<null | "link" | "embed">(null);

  const uploadInto = async (editor: Editor, files: File[]) => {
    const targets = uploadsRef.current;
    setError(null);
    for (const file of files) {
      const image = isImageType(file.type);
      const target = image ? (targets?.image ?? targets?.file) : targets?.file;
      if (!target) {
        setError(image ? "这里不能添加图片" : "这里只能添加图片");
        continue;
      }
      setPending((n) => n + 1);
      try {
        const u = await uploadFile(client, { body: file, contentType: file.type, size: file.size, name: file.name }, target);
        const node = isImageType(u.contentType)
          ? { type: "image", attrs: { src: u.url, alt: u.filename } }
          : { type: "file", attrs: { url: u.url, name: u.filename, size: u.size, contentType: u.contentType } };
        if (!editor.isDestroyed) editor.chain().focus().insertContent(node).run();
      } catch (e) {
        setError(e instanceof Error ? e.message : "上传失败，请重试");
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
      Placeholder.configure({ placeholder }),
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
    onCreate: ({ editor }) => caretIfAll(editor),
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
        !bare && "rounded-[10px] border border-input bg-transparent focus-within:ring-[3px] focus-within:ring-ring/50",
        className,
      )}
    >
      {!compact && editor && <Toolbar editor={editor} uploads={uploads} onFiles={(f) => uploadInto(editor, f)} panel={panel} setPanel={setPanel} pending={pending} bare={bare} />}
      {!compact && editor && panel && <UrlPanel editor={editor} kind={panel} onClose={() => setPanel(null)} />}
      <EditorContent editor={editor} className={cn(bare ? "py-1" : "px-3 py-2.5", compact ? "max-h-60 overflow-y-auto" : "")} />
      {compact && editor && panel && <UrlPanel editor={editor} kind={panel} onClose={() => setPanel(null)} />}
      {compact && editor && (
        <div className="flex items-center gap-0.5 px-1.5 pb-1.5">
          <CompactTools editor={editor} uploads={uploads} onFiles={(f) => uploadInto(editor, f)} setPanel={setPanel} pending={pending} />
          <span className="ml-auto" />
          {actions}
        </div>
      )}
      {error && <p className="px-3 pb-2 text-xs text-destructive">{error}</p>}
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
        "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 [&_svg]:size-4",
        active && "bg-accent text-accent-foreground hover:bg-accent",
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
  return (
    <Menu label="插入表情" trigger={<Smile className="size-4" />}>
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

const Divider = () => <span className="mx-1 h-5 w-px shrink-0 bg-border" aria-hidden />;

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
}: {
  editor: Editor;
  uploads?: EditorUploads;
  onFiles: (files: File[]) => void;
  panel: null | "link" | "embed";
  setPanel: (p: null | "link" | "embed") => void;
  pending: number;
  bare?: boolean;
}) {
  const s = useMarks(editor);
  const chain = () => editor.chain().focus();
  return (
    <div role="toolbar" aria-label="格式" className={cn("flex flex-wrap items-center gap-0.5", bare ? "-mx-1.5 pb-1" : "border-b px-1.5 py-1")}>
      <ToolButton label="标题" active={s.h2} onClick={() => chain().toggleHeading({ level: 2 }).run()}>
        <Heading2 />
      </ToolButton>
      <ToolButton label="小标题" active={s.h3} onClick={() => chain().toggleHeading({ level: 3 }).run()}>
        <Heading3 />
      </ToolButton>
      <Divider />
      <ToolButton label="粗体" active={s.bold} onClick={() => chain().toggleBold().run()}>
        <Bold />
      </ToolButton>
      <ToolButton label="斜体" active={s.italic} onClick={() => chain().toggleItalic().run()}>
        <Italic />
      </ToolButton>
      <ToolButton label="删除线" active={s.strike} onClick={() => chain().toggleStrike().run()}>
        <Strikethrough />
      </ToolButton>
      <Divider />
      <ToolButton label="无序列表" active={s.bullet} onClick={() => chain().toggleBulletList().run()}>
        <List />
      </ToolButton>
      <ToolButton label="有序列表" active={s.ordered} onClick={() => chain().toggleOrderedList().run()}>
        <ListOrdered />
      </ToolButton>
      <ToolButton label="引用" active={s.quote} onClick={() => chain().toggleBlockquote().run()}>
        <Quote />
      </ToolButton>
      <ToolButton label="行内代码" active={s.code} onClick={() => chain().toggleCode().run()}>
        <Code />
      </ToolButton>
      <ToolButton label="代码块" active={s.codeBlock} onClick={() => chain().toggleCodeBlock().run()}>
        <SquareCode />
      </ToolButton>
      <Divider />
      <ToolButton label="链接" active={s.link || panel === "link"} onClick={() => setPanel(panel === "link" ? null : "link")}>
        <Link2 />
      </ToolButton>
      <ToolButton label="提及成员" onClick={() => chain().insertContent(" @").run()}>
        <AtSign />
      </ToolButton>
      <EmojiMenu editor={editor} />
      {uploads?.image && (
        <PickFiles target={uploads.image} label="插入图片" onFiles={onFiles}>
          <ImagePlus />
        </PickFiles>
      )}
      {uploads?.file && (
        <PickFiles target={uploads.file} label="添加附件" onFiles={onFiles}>
          <Paperclip />
        </PickFiles>
      )}
      <ToolButton label="嵌入视频" active={panel === "embed"} onClick={() => setPanel(panel === "embed" ? null : "embed")}>
        <Film />
      </ToolButton>
      {pending > 0 && (
        <span className="ml-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> 上传中…
        </span>
      )}
    </div>
  );
}

function CompactTools({ editor, uploads, onFiles, setPanel, pending }: { editor: Editor; uploads?: EditorUploads; onFiles: (files: File[]) => void; setPanel: (p: null | "link") => void; pending: number }) {
  const s = useMarks(editor);
  const chain = () => editor.chain().focus();
  return (
    <div role="toolbar" aria-label="格式" className="flex flex-wrap items-center gap-0.5">
      {(uploads?.file ?? uploads?.image) && (
        <PickFiles target={(uploads.file ?? uploads.image)!} label={uploads.file ? "添加附件" : "插入图片"} onFiles={onFiles}>
          {pending > 0 ? <Loader2 className="animate-spin" /> : uploads.file ? <Paperclip /> : <ImagePlus />}
        </PickFiles>
      )}
      <EmojiMenu editor={editor} />
      <ToolButton label="提及成员" onClick={() => chain().insertContent(" @").run()}>
        <AtSign />
      </ToolButton>
      <ToolButton label="粗体" active={s.bold} onClick={() => chain().toggleBold().run()}>
        <Bold />
      </ToolButton>
      <ToolButton label="斜体" active={s.italic} onClick={() => chain().toggleItalic().run()}>
        <Italic />
      </ToolButton>
      <ToolButton label="行内代码" active={s.code} onClick={() => chain().toggleCode().run()}>
        <Code />
      </ToolButton>
      <ToolButton label="链接" active={s.link} onClick={() => setPanel("link")}>
        <Link2 />
      </ToolButton>
    </div>
  );
}

/** Add or change a link on the selection (or insert the link itself), or embed a video link. */
function UrlPanel({ editor, kind, onClose }: { editor: Editor; kind: "link" | "embed"; onClose: () => void }) {
  const [url, setUrl] = useState(() => (kind === "link" ? String(editor.getAttributes("link").href ?? "") : ""));
  const [problem, setProblem] = useState<string | null>(null);
  const apply = () => {
    const raw = url.trim();
    if (kind === "embed") {
      if (!embedSrc(raw)) return setProblem(`只支持 ${EMBED_PROVIDERS.join("、")} 的视频链接`);
      editor.chain().focus().insertContent({ type: "embed", attrs: { url: raw } }).run();
      return onClose();
    }
    if (!raw) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return onClose();
    }
    const href = editorLinkHref(raw);
    if (!href) return setProblem("链接请使用 http://、https://、mailto: 或站内路径（/…）");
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
        className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        placeholder={kind === "link" ? "https://…" : `${EMBED_PROVIDERS.join(" / ")} 视频链接`}
        aria-label={kind === "link" ? "链接地址" : "视频链接"}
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
        {kind === "link" ? "确定" : "插入"}
      </Button>
      {kind === "link" && editor.isActive("link") && (
        <Button size="sm" variant="ghost" type="button" onClick={() => (editor.chain().focus().extendMarkRange("link").unsetLink().run(), onClose())}>
          移除链接
        </Button>
      )}
      <Button size="sm" variant="ghost" type="button" onClick={onClose}>
        取消
      </Button>
      {problem && <p className="w-full text-xs text-destructive">{problem}</p>}
    </div>
  );
}

