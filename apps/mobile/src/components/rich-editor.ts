import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Platform, useWindowDimensions, type NativeSyntheticEvent } from "react-native";
import type { EnrichedTextInputInstance, OnChangeMentionEvent, OnChangeSelectionEvent, OnChangeStateEvent, OnChangeTextEvent, OnKeyPressEvent } from "react-native-enriched-html";
import type { UploadTarget } from "@terminus/client";
import { notice } from "@/lib/confirm";
import { localPhoto, localPhotos } from "@/lib/editor-images";
import { haptics } from "@/lib/haptics";
import { caretOnEmptyLine, docHasContent, endListAtEnd, docImageSources, docToEditor as toEditor, editorToDoc, MENTION_INDICATOR, type ChipLabels, type Doc, type EditorDoc } from "@/lib/rich-html";
import { pickAndUploadImage, uploadLocalImage } from "@/lib/upload";
import { useMentionSearch, type MentionActor, type MentionSuggestions } from "@/components/mention-hooks";
import { t } from "@lingui/core/macro";

/** Ties the editor to the toolbar that rides on the iOS keyboard. */
export const FORMAT_BAR_ID = "format-bar";
/** Keep this bottom inset in editor scroll views so the caret clears the bar when a hardware keyboard leaves the automatic inset at 0 (44-point key + 4-point vertical padding on each side + hairline border, rounded up). */
export const FORMAT_BAR_HEIGHT = 53;

export type Heading = 0 | 1 | 2 | 3;
export type InlineKind = "bold" | "italic" | "strike";
export type BlockKind = "bullet" | "ordered" | "quote";
export type LineKind = "heading1" | "heading2" | "heading3" | "bullet" | "ordered" | "quote" | null;

/** Where a typed-in link address goes: a usable URL (https is assumed when no scheme), or null. */
export function normalizeUrl(input: string): string | null {
  const url = input.trim();
  if (!url) return null;
  const full = /^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith("/") ? url : url.includes("@") && !url.includes("/") ? `mailto:${url}` : `https://${url}`;
  return /^(https?:\/\/[^\s/]+|mailto:\S+@\S+|\/(?!\/))/i.test(full) && !/\s/.test(full) ? full : null;
}

/** The words on attachment chips (photos without a local copy, files, embeds, code blocks), in the app's language. */
const chipLabels = (): ChipLabels => ({
  image: t`Image`,
  file: t`Attachment`,
  embed: t`Video`,
  linkCard: t`Link`,
  codeBlock: t`Code block`,
  horizontalRule: t`Divider`,
  list: t`List`,
  blockquote: t`Quote`,
  heading: t({ message: "Heading", comment: "Chip for a heading the mobile editor cannot show" }),
  other: t`Content`,
});
const docToEditor = (doc: Parameters<typeof toEditor>[0], photos?: Parameters<typeof toEditor>[1]) => toEditor(doc, photos, chipLabels());

const lineKind = (s: OnChangeStateEvent | null): LineKind =>
  !s ? null : s.h1.isActive ? "heading1" : s.h2.isActive ? "heading2" : s.h3.isActive || s.h4.isActive || s.h5.isActive || s.h6.isActive ? "heading3" : s.unorderedList.isActive ? "bullet" : s.orderedList.isActive ? "ordered" : s.blockQuote.isActive ? "quote" : null;


/**
 * The composer's rich text, in a native WYSIWYG input (react-native-enriched-html): bold shows bold as you type,
 * lists are lists. This hook holds the input's ref and what the toolbar needs (the styles at the cursor, the
 * formatting commands, link, photo and @ mention), and converts to and from the post document (rich-html.ts).
 * Spread `inputProps` on <RichInput>. `initial` is the document being edited; its photos are fetched first (`ready`).
 */
export function useRichEditor({
  initial,
  uploadTarget,
  inset = 32,
}: {
  initial?: { content?: unknown[] } | null;
  uploadTarget: UploadTarget | null;
  /** The screen width around the text (gutters, padding): photos are drawn as wide as the text. */
  inset?: number;
}) {
  const input = useRef<EnrichedTextInputInstance>(null);
  const width = useWindowDimensions().width - inset;
  const sources = useMemo(() => docImageSources(initial), [initial]);
  const [loaded, setLoaded] = useState<EditorDoc | null>(() => (sources.length ? null : docToEditor(initial)));
  useEffect(() => {
    if (loaded) return;
    let live = true;
    void localPhotos(sources, width).then((photos) => live && setLoaded(docToEditor(initial, photos)));
    return () => {
      live = false;
    };
    // Loaded once, with the width at the start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Photos added in this session: local file → the image node.
  const added = useRef<Record<string, Doc["content"][number]>>({});
  // The input's own HTML when it was first focused: what "changed" is measured against.
  const before = useRef<string | null>(null);
  // Taken at the first focus, or before a toolbar command on text that never had it (the input answers in order).
  const remember = () => {
    if (before.current === null) void input.current?.getHTML().then((html) => (before.current ??= html));
  };
  const [styles, setStyles] = useState<OnChangeStateEvent | null>(null);
  // Until the input reports its text, a loaded document counts as written.
  const [plain, setPlain] = useState(() => (initial && docHasContent({ type: "doc", content: (initial.content ?? []) as Doc["content"] }) ? "…" : ""));
  const plainRef = useRef("");
  const stylesRef = useRef<OnChangeStateEvent | null>(null);
  const selection = useRef({ start: 0, end: 0, text: "" });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const linkAt = useRef({ start: 0, end: 0, text: "" });
  const [query, setQuery] = useState<string | null>(null);
  const suggestions = useMentionSearch(query);

  const focus = () => input.current?.focus();
  const run = (f: (i: EnrichedTextInputInstance) => void) => {
    haptics.selection();
    remember();
    if (input.current) f(input.current);
  };

  const toggle = (kind: InlineKind) => run((i) => (kind === "bold" ? i.toggleBold() : kind === "italic" ? i.toggleItalic() : i.toggleStrikeThrough()));
  const heading = (level: Heading) =>
    run((i) => {
      const at = lineKind(styles);
      const current = at === "heading1" ? 1 : at === "heading2" ? 2 : at === "heading3" ? (styles?.h3.isActive ? 3 : styles?.h4.isActive ? 4 : styles?.h5.isActive ? 5 : 6) : 0;
      if (level === current) return;
      if (level === 0) [i.toggleH1, i.toggleH2, i.toggleH3, i.toggleH4, i.toggleH5, i.toggleH6][current - 1]?.();
      else [i.toggleH1, i.toggleH2, i.toggleH3][level - 1]!();
    });
  const block = (kind: BlockKind) => run((i) => (kind === "bullet" ? i.toggleUnorderedList() : kind === "ordered" ? i.toggleOrderedList() : i.toggleBlockQuote()));
  const mention = () => run((i) => i.startMention(MENTION_INDICATOR));

  const applyLink = (typed: string) => {
    const url = normalizeUrl(typed);
    if (!url) {
      notice(t`That link address isn't valid`);
      return false;
    }
    setLinkOpen(false);
    const { start, end, text } = linkAt.current;
    const label = end > start && text.trim() ? text : url.replace(/^(https?:\/\/|mailto:)/, "");
    input.current?.setLink(start, end, label, url);
    focus();
    return true;
  };
  const askLink = () => {
    haptics.selection();
    remember();
    linkAt.current = selection.current;
    if (Platform.OS === "ios") {
      const selected = linkAt.current.text.slice(0, 20);
      Alert.prompt(t`Add link`, linkAt.current.end > linkAt.current.start ? t`Add a link to "${selected}"` : t`Enter a link address`, [{ text: t`Cancel`, style: "cancel", onPress: focus }, { text: t`OK`, isPreferred: true, onPress: (v?: string) => void applyLink(v ?? "") }], "plain-text", "https://", "url");
    } else if (Platform.OS === "web") {
      const v = globalThis.prompt?.(t`Enter a link address`, "https://");
      if (v) applyLink(v);
    } else setLinkOpen(true);
  };

  const addImage = async () => {
    if (!uploadTarget || uploading) return;
    haptics.selection();
    setUploadError(null);
    setUploading(true);
    try {
      const upload = await pickAndUploadImage(uploadTarget);
      if (upload) {
        const photo = await localPhoto(upload.url, width);
        if (!photo) throw new Error(t`The image was uploaded but can't be shown. Try again.`);
        added.current[photo.uri] = { type: "image", attrs: { src: upload.url, alt: upload.filename } };
        input.current?.setImage(photo.uri, photo.width, photo.height);
        haptics.success();
      }
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const toDoc = async (): Promise<Doc> => {
    const html = (await input.current?.getHTML()) ?? "";
    const base = loaded ?? docToEditor(null);
    return editorToDoc(html, { blocks: base.blocks, images: { ...base.images, ...added.current }, memo: base.memo });
  };

  /**
   * Upload the pictures in the text again for another space (an upload belongs to the space it was made for). All or
   * nothing: throws, and changes nothing, when one cannot be moved.
   */
  const moveImages = async (target: UploadTarget) => {
    const html = (await input.current?.getHTML()) ?? "";
    const base = loaded ?? docToEditor(null);
    // A picture shown as a chip has no local copy to upload.
    if (Object.values(base.blocks).some((node) => node.type === "image")) throw new Error(t`A picture isn't saved on this phone.`);
    const images = { ...base.images, ...added.current };
    const moved = await Promise.all(
      Object.entries(images)
        .filter(([uri]) => html.includes(`src="${uri}"`))
        .map(async ([uri, node]) => {
          const upload = await uploadLocalImage(uri, String(node.attrs?.alt || "photo.jpg"), target);
          return [uri, { ...node, attrs: { ...node.attrs, src: upload.url } }] as const;
        }),
    );
    Object.assign(added.current, Object.fromEntries(moved));
  };

  const mentions: MentionSuggestions = {
    active: query !== null,
    suggestions,
    pick: (actor: MentionActor) => {
      input.current?.setMention(MENTION_INDICATOR, `${MENTION_INDICATOR}${actor.handle}`, { id: actor.id });
      setQuery(null);
    },
  };

  return {
    ref: input,
    ready: !!loaded,
    inputProps: {
      ref: input,
      defaultValue: loaded?.html,
      onFocus: remember,
      nativeID: Platform.OS === "ios" ? FORMAT_BAR_ID : undefined,
      // The input reports its styles often (every selection change, blur): re-render only when they changed.
      onChangeState: (e: NativeSyntheticEvent<OnChangeStateEvent>) => {
        const next = e.nativeEvent;
        stylesRef.current = next;
        setStyles((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      },
      onChangeText: (e: NativeSyntheticEvent<OnChangeTextEvent>) => {
        plainRef.current = e.nativeEvent.value;
        setPlain(e.nativeEvent.value);
        // Android's soft keyboard sends no key events (onKeyPress is hardware-only), and the input answers Return on an
        // empty item with another one: two empty lines at the end of a list mean Return was pressed on an empty item.
        if (Platform.OS === "android") {
          const lines = e.nativeEvent.value.split("\n");
          const blank = (l: string | undefined) => !(l ?? "").replace(/[\u200B\uFFFC\s]/g, "");
          if (lines.length >= 3 && blank(lines.at(-1)) && blank(lines.at(-2))) {
            setTimeout(() => {
              const at = lineKind(stylesRef.current);
              if (at !== "bullet" && at !== "ordered") return;
              void input.current?.getHTML().then((html) => {
                const next = endListAtEnd(html, "<p>\u200B</p>");
                if (next) input.current?.setValue(next);
              });
            }, 60);
          }
        }
      },
      // Return on an empty list item ends the list. The native input starts a paragraph below but leaves the empty
      // item as a bullet (only checklists are tidied): drop it once the Return has landed. Mid-text the item stays
      // (resetting the text would lose the caret); the document never keeps empty items (rich-html.ts).
      onKeyPress: (e: NativeSyntheticEvent<OnKeyPressEvent>) => {
        if (e.nativeEvent.key !== "Enter") return;
        const at = lineKind(stylesRef.current);
        const { start, end } = selection.current;
        const text = plainRef.current;
        if ((at !== "bullet" && at !== "ordered") || start !== end || !caretOnEmptyLine(text, start) || text.slice(start).replace(/[\u200B\s]/g, "")) return;
        setTimeout(() => {
          void input.current?.getHTML().then((html) => {
            const next = endListAtEnd(html);
            if (next) input.current?.setValue(next);
          });
        }, 60);
      },
      onChangeSelection: (e: NativeSyntheticEvent<OnChangeSelectionEvent>) => {
        selection.current = e.nativeEvent;
      },
      onStartMention: (indicator: string) => indicator === MENTION_INDICATOR && setQuery(""),
      onChangeMention: (e: OnChangeMentionEvent) => e.indicator === MENTION_INDICATOR && setQuery(e.text),
      onEndMention: () => setQuery(null),
    },
    active: {
      bold: !!styles?.bold.isActive,
      italic: !!styles?.italic.isActive,
      strike: !!styles?.strikeThrough.isActive,
      block: lineKind(styles),
    },
    /** The plain text in the editor (photos count as a character): for "is anything written". */
    plain,
    hasContent: /[^\s\u200B]/.test(plain),
    toggle,
    heading,
    block,
    mention,
    mentions,
    askLink,
    linkOpen,
    closeLink: () => {
      setLinkOpen(false);
      focus();
    },
    applyLink,
    addImage,
    canAddImage: !!uploadTarget && !uploading,
    uploading,
    uploadError,
    moveImages,
    toDoc,
    /** Whether anything was written, formatted or added since the text was first focused. */
    changed: async () => Object.keys(added.current).length > 0 || (before.current !== null && (await input.current?.getHTML()) !== before.current),
  };
}

export type RichEditor = ReturnType<typeof useRichEditor>;
