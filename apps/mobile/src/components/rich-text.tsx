import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Linking, Pressable, Text, useWindowDimensions, View, type TextStyle } from "react-native";
import { Image } from "@/components/photo";
import { useQuery } from "@tanstack/react-query";
import { useRouter, type Href } from "expo-router";
import { embedSrc, formatBytes, safeHref, safeSrc } from "@terminus/client";
import { baseUrl, fileSource, orpc } from "@/lib/api";
import { usePictureRatio } from "@/lib/picture-ratio";
import { docPictures, isPictureName, ownFilePath, pictureHref } from "@/lib/files";
import { openFile } from "@/lib/open-file";
import { FileRow } from "@/components/file-row";
import { useColors } from "@/lib/colors";
import { wholeLineCut } from "@/lib/line-cut";
import { RADIUS, RIPPLE } from "@/lib/style";
import { Symbol } from "@/components/symbol";
import { Trans, useLingui } from "@lingui/react/macro";
import { plural } from "@lingui/core/macro";

const ios = process.env.EXPO_OS === "ios";

type Node = { type?: string; text?: string; content?: Node[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

type OpenHref = (url: string | null) => void;
/** Opens a picture of the document full screen; absent in previews, where a tap belongs to the card. */
type OpenPicture = ((src: string) => void) | undefined;

/** In-app links: content pages, and the app's own pages that imported links point at (home, settings, …). */
const localRoute = /^\/(?:(?:posts|spaces|events|lessons|courses|members|videos)\/[^/?#]+|courses|events|members|messages|notifications|leaderboard|search|settings\/(?:profile|notifications|messages))?(?:[?#].*)?$/;

function openUrl(url: string | null, push: (href: Href) => void) {
  if (!url) return;
  // An upload (`/files/…`, or its address on the API) opens here, with the session: a browser would not have it.
  const file = ownFilePath(url, baseUrl);
  if (file) {
    if (isPictureName(file)) push(pictureHref([{ src: file }], file) as Href);
    else void openFile(file);
  } else if (url.startsWith("/")) {
    if (localRoute.test(url)) push(url as Href);
  } else void Linking.openURL(url);
}

/** What inline content needs from its screen: system colours, who the viewer is, and where a link goes. */
type Inline = { colors: ReturnType<typeof useColors>; meId?: string; onOpen: OpenHref };

/** Inline content (text with marks, mentions, line breaks) as nested Text, so it wraps as one paragraph. */
function inline(nodes: Node[] | undefined, ctx: Inline): ReactNode[] {
  const { colors, meId, onOpen } = ctx;
  return (nodes ?? []).map((n, i) => {
    if (n.type === "hardBreak") return "\n";
    if (n.type === "mention") {
      // A mention is ink; a mention of the viewer is waiting for them, so it takes the brand fill.
      const mine = !!meId && n.attrs?.id === meId;
      return (
        <Text key={i} className={mine ? "bg-accent font-semibold text-accent-foreground" : "font-semibold"}>
          @{String(n.attrs?.label ?? "")}
        </Text>
      );
    }
    if (n.type !== "text") return inline(n.content, ctx);
    let className = "";
    let href: string | null = null;
    for (const m of n.marks ?? []) {
      if (m.type === "bold") className += " font-semibold";
      if (m.type === "italic") className += " italic";
      if (m.type === "strike") className += " line-through";
      if (m.type === "code") className += " bg-muted font-mono text-sm";
      if (m.type === "link") href = safeHref(m.attrs?.href);
    }
    return (
      <Text key={i} className={href ? `${className} text-accent-foreground underline` : className || undefined} style={ios && href ? { color: colors.tint } : undefined} onPress={href ? () => onOpen(href) : undefined}>
        {n.text}
      </Text>
    );
  });
}

/**
 * An image at its own aspect ratio, full width at most; a tap opens it full screen (in a preview there is nothing to
 * tap: the card opens the post). `more` overlays "+N" on its corner (N more pictures follow).
 */
function Picture({ src, alt, onPicture, more, frame }: { src: string; alt?: string; onPicture?: OpenPicture; more?: number; /** A fixed shape (feed cards), so nothing moves when it arrives. */ frame?: number }) {
  const { t } = useLingui();
  const [natural, setNatural] = usePictureRatio(src);
  const ratio = frame ?? natural;
  const c = useColors();
  const label = more ? plural(more, { one: "Image, # more", other: "Image, # more" }) : (alt ?? t`Image`);
  const picture = (
    <>
      <Image
        source={fileSource(src)}
        onLoad={(e) => e.nativeEvent.source?.width && setNatural(e.nativeEvent.source.width / e.nativeEvent.source.height)}
        style={{ width: "100%", aspectRatio: ratio, maxHeight: 420, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}
        // A wider picture than the frame (a chart, a screenshot) is shown whole: its edges carry the data.
        resizeMode={frame && natural > frame + 0.01 ? "contain" : "cover"}
      />
      {!!more && (
        <View
          pointerEvents="none"
          style={{ position: "absolute", right: 8, bottom: 8, minWidth: 34, height: 26, paddingHorizontal: 9, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.55)" }}
        >
          <Text style={{ fontSize: 13, fontWeight: "600", color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>+{more}</Text>
        </View>
      )}
    </>
  );
  return onPicture ? (
    <Pressable android_ripple={RIPPLE} onPress={() => onPicture(src)} accessibilityRole="imagebutton" accessibilityLabel={label}>
      {picture}
    </Pressable>
  ) : (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      {picture}
    </View>
  );
}

function useInline(onOpen: OpenHref): Inline {
  const colors = useColors();
  return { colors, meId: useQuery(orpc.me.get.queryOptions()).data?.id, onOpen };
}

function Block({ node, media, selectable, onOpen, onPicture }: { node: Node; media: boolean; selectable?: boolean; onOpen: OpenHref; onPicture?: OpenPicture }): ReactNode {
  const { t } = useLingui();
  const ctx = useInline(onOpen);
  const c = ctx.colors;
  const body: TextStyle = { color: c.label, fontSize: 17, lineHeight: 24 };
  switch (node.type) {
    case "paragraph":
      return node.content?.length ? <Text selectable={selectable} allowFontScaling dynamicTypeRamp={ios ? "body" : undefined} style={body}>{inline(node.content, ctx)}</Text> : null;
    case "heading":
      return (
        <Text selectable={selectable} allowFontScaling dynamicTypeRamp={ios ? "headline" : undefined} style={{ color: c.label, fontSize: node.attrs?.level === 3 ? 17 : 20, lineHeight: node.attrs?.level === 3 ? 24 : 28, fontWeight: "600" }}>
          {inline(node.content, ctx)}
        </Text>
      );
    case "blockquote":
      return (
        <View className="border-l-2 border-border pl-3 opacity-80" style={ios ? { borderLeftColor: c.separator } : undefined}>
          <Blocks nodes={node.content} media={media} selectable={selectable} onOpen={onOpen} onPicture={onPicture} />
        </View>
      );
    case "bulletList":
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      return (
        <View className="gap-1">
          {(node.content ?? []).map((item, i) => (
            <View key={i} className="flex-row gap-2">
              <Text style={body}>{node.type === "bulletList" ? "•" : `${start + i}.`}</Text>
              <View className="flex-1">
                <Blocks nodes={item.content} media={media} selectable={selectable} onOpen={onOpen} onPicture={onPicture} />
              </View>
            </View>
          ))}
        </View>
      );
    }
    case "codeBlock":
      return (
        <View className="rounded-lg bg-muted p-3" style={ios ? { backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}>
          <Text selectable={selectable} className="font-mono text-sm text-foreground" style={ios ? { color: c.label, fontSize: 15 } : undefined}>{(node.content ?? []).map((t) => t.text ?? "").join("")}</Text>
        </View>
      );
    case "horizontalRule":
      return <View className="h-px bg-border" style={ios ? { backgroundColor: c.separator } : undefined} />;
    case "image": {
      const src = safeSrc(node.attrs?.src);
      return media && src ? <Picture src={src} alt={typeof node.attrs?.alt === "string" && node.attrs.alt ? node.attrs.alt : undefined} onPicture={onPicture} /> : null;
    }
    case "file": {
      const url = safeSrc(node.attrs?.url);
      if (!media || !url) return null;
      const name = String(node.attrs?.name ?? t`Attachment`);
      return (
        <FileRow url={url} name={name} className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border px-3 py-2" style={ios ? { borderWidth: 0, backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}>
          {(progress) => (
            <>
              <Symbol name="paperclip" color={c.secondaryLabel} />
              <Text numberOfLines={1} className="flex-1 text-sm text-foreground" style={ios ? { color: c.label, fontSize: 15 } : undefined}>
                {name}
              </Text>
              {progress ?? (typeof node.attrs?.size === "number" && <Text className="text-xs text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>{formatBytes(node.attrs.size)}</Text>)}
            </>
          )}
        </FileRow>
      );
    }
    case "embed": {
      // Videos play in their own app or the browser (an allowed provider's link only).
      const url = embedSrc(node.attrs?.url) ? safeHref(node.attrs?.url) : null;
      if (!media || !url) return null;
      return (
        <Pressable android_ripple={RIPPLE} hitSlop={2} onPress={() => onOpen(url)} className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border px-3 py-3" style={ios ? { borderWidth: 0, backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}>
          <Symbol name="play.fill" color={c.label} />
          <Text className="flex-1 font-medium text-foreground" style={ios ? { color: c.label, fontSize: 17 } : undefined}>
            <Trans>Play video</Trans>
          </Text>
        </Pressable>
      );
    }
    case "linkCard": {
      const url = safeHref(node.attrs?.url);
      if (!url) return null;
      const image = media ? safeSrc(node.attrs?.image) : null;
      const host = (() => {
        try {
          return new URL(url).hostname.replace(/^www\./i, "");
        } catch {
          return "";
        }
      })();
      const title = typeof node.attrs?.title === "string" && node.attrs.title ? node.attrs.title : host || url;
      const description = typeof node.attrs?.description === "string" ? node.attrs.description : "";
      const siteName = typeof node.attrs?.siteName === "string" ? node.attrs.siteName : "";
      const site = siteName || host;
      return (
        <Pressable android_ripple={RIPPLE}
          accessibilityRole="link"
          accessibilityLabel={description ? `${title}. ${description}` : title}
          onPress={() => onOpen(url)}
          className="overflow-hidden rounded-xl border border-border bg-card"
          style={ios ? { borderWidth: 0, backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}
        >
          <View className="flex-row items-center gap-3 p-3">
            {image ? (
              <Image
                source={fileSource(image)}
                className="rounded-lg bg-muted"
                style={{ width: 88, height: 72, ...(ios ? { backgroundColor: c.secondarySystemFill, borderCurve: "continuous" } : {}) }}
                resizeMode="cover"
              />
            ) : null}
            <View className="min-w-0 flex-1 gap-1">
              <Text numberOfLines={2} className="font-medium text-foreground" style={ios ? { color: c.label, fontSize: 16 } : undefined}>
                {title}
              </Text>
              {description ? (
                <Text numberOfLines={2} className="text-sm text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontSize: 15 } : undefined}>
                  {description}
                </Text>
              ) : null}
              {site ? <Text numberOfLines={1} className="text-xs text-muted-foreground" style={ios ? { color: c.tertiaryLabel } : undefined}>{site}</Text> : null}
            </View>
            <Symbol name="link" size={16} color={c.secondaryLabel} />
          </View>
        </Pressable>
      );
    }
    default:
      return node.content ? <Text selectable={selectable} allowFontScaling style={body}>{inline(node.content, ctx)}</Text> : null;
  }
}

function Blocks({ nodes, media, selectable, onOpen, onPicture }: { nodes?: Node[]; media: boolean; selectable?: boolean; onOpen: OpenHref; onPicture?: OpenPicture }) {
  return (
    <>
      {(nodes ?? []).map((n, i) => (
        <Block key={i} node={n} media={media} selectable={selectable} onOpen={onOpen} onPicture={onPicture} />
      ))}
    </>
  );
}

/** The words of each text block in reading order: list items keep their mark, quotes and code their text. */
function excerptRuns(nodes: Node[] | undefined, ctx: Inline, mark = "", path = ""): ReactNode[] {
  return (nodes ?? []).flatMap((n, i): ReactNode[] => {
    if (n.type === "bulletList" || n.type === "orderedList") {
      const start = typeof n.attrs?.start === "number" ? n.attrs.start : 1;
      return (n.content ?? []).flatMap((item, k) => excerptRuns(item.content, ctx, n.type === "bulletList" ? "• " : `${start + k}. `, `${path}${i}.${k}.`));
    }
    if (n.type === "blockquote") return excerptRuns(n.content, ctx, mark, `${path}${i}.`);
    if (mediaTypes.has(n.type ?? "") || !n.content?.length) return [];
    return [
      <Text key={`${path}${i}`}>
        {mark}
        {inline(n.content, ctx)}
      </Text>,
    ];
  });
}

/**
 * Whether each excerpt measured so far was cut, by screen width and text size. A card scrolled back into view draws
 * "Read more" at once, so it keeps its height and the list does not move.
 */
const measuredCuts = new WeakMap<Node[], Map<string, boolean>>();

function useExcerptCut(nodes: Node[], lines: number, onCut: (cut: boolean) => void) {
  const { width, fontScale } = useWindowDimensions();
  const key = `${width}:${fontScale}:${lines}`;
  const [measured, setMeasured] = useState<{ key: string; cut: boolean }>();
  // A new width that breaks no line differently reports nothing: the last answer holds until one does.
  const cut = measured?.key === key ? measured.cut : (measuredCuts.get(nodes)?.get(key) ?? measured?.cut ?? false);
  useEffect(() => onCut(cut), [cut, onCut]);
  const measure = (cut: boolean) => {
    measuredCuts.set(nodes, (measuredCuts.get(nodes) ?? new Map()).set(key, cut));
    setMeasured({ key, cut });
  };
  return [cut, measure] as const;
}

/**
 * A feed card's excerpt: the post's words as one paragraph cut at `lines` lines, ending in an ellipsis and "Read more"
 * when more follows, then the first picture with "+N" when more follow. It is part of the card's one link, so "Read
 * more" takes no touch or focus of its own; `onCut` lets the card say it to screen readers.
 */
function Excerpt({ nodes, lines, media, onOpen, onCut }: { nodes: Node[]; lines: number; media: boolean; onOpen: OpenHref; onCut: (cut: boolean) => void }) {
  const ctx = useInline(onOpen);
  const c = ctx.colors;
  const runs = excerptRuns(nodes, ctx);
  const pictures = media ? nodes.filter((n) => n.type === "image") : [];
  const first = pictures[0] ? safeSrc(pictures[0].attrs?.src) : null;
  const [cut, measure] = useExcerptCut(nodes, lines, onCut);
  const words = runs.flatMap((run, i) => (i ? [" ", run] : [run]));
  const type: TextStyle = { fontSize: 15, lineHeight: 21 };
  const ramp = ios ? "subheadline" : undefined;
  return (
    <View style={{ gap: 12 }}>
      {runs.length > 0 && (
        <View>
          <Text numberOfLines={lines} dynamicTypeRamp={ramp} style={[type, { color: c.excerpt }]}>
            {words}
          </Text>
          {/* The same words, unseen, with room for one line more: a line there means the text above is cut. */}
          <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: "absolute", top: 0, left: 0, right: 0, opacity: 0 }}>
            <Text numberOfLines={lines + 1} dynamicTypeRamp={ramp} style={type} onTextLayout={(e) => measure(e.nativeEvent.lines.length > lines)}>
              {words}
            </Text>
          </View>
          {cut && (
            <Text dynamicTypeRamp={ramp} style={[type, { fontWeight: "600", color: c.tint, paddingTop: 2 }]}>
              <Trans>Read more</Trans>
            </Text>
          )}
        </View>
      )}
      {first && <Picture src={first} more={pictures.length - 1} frame={16 / 9} />}
    </View>
  );
}

/**
 * The text blocks of a comment cut at `lines` lines of body text, always between lines: each block's place is measured,
 * and the box ends after the last whole block or whole lines of the paragraph that crosses the limit. `onCut` says
 * whether anything is hidden (for "Show more").
 */
function ClampedBlocks({ nodes, lines, selectable, onOpen, onCut }: { nodes: Node[]; lines: number; selectable?: boolean; onOpen: OpenHref; onCut: (cut: boolean) => void }) {
  const defaultLineHeight = 24;
  const [lineHeight, setLineHeight] = useState(defaultLineHeight);
  const [natural, setNatural] = useState(0);
  const [places, setPlaces] = useState<{ y: number; height: number }[]>([]);
  const limit = lines * lineHeight;
  const known = places.length === nodes.length && places.every(Boolean);
  const cut = known ? wholeLineCut(places.map((b, i) => ({ ...b, paragraph: nodes[i]?.type === "paragraph" })), limit, lineHeight) : limit;
  const hidden = natural > cut + 1;
  useEffect(() => onCut(hidden), [hidden, onCut]);
  return (
    <View style={{ height: natural ? Math.min(cut || limit, natural) : undefined, overflow: "hidden" }}>
      <View style={{ gap: 8, position: "absolute", top: 0, left: 0, right: 0 }} onLayout={(e) => setNatural(e.nativeEvent.layout.height)}>
        {/* One line of the body style, unseen, so the line height follows Dynamic Type / font scale. */}
        <Text
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          allowFontScaling
          dynamicTypeRamp={ios ? "body" : undefined}
          onLayout={(e) => e.nativeEvent.layout.height > 0 && setLineHeight(e.nativeEvent.layout.height)}
          style={{ position: "absolute", opacity: 0, fontSize: 17, lineHeight: defaultLineHeight }}
        >
          Ag
        </Text>
        {nodes.map((n, i) => (
          <View
            key={i}
            onLayout={(e) => {
              const { y, height } = e.nativeEvent.layout;
              setPlaces((prev) => {
                if (prev[i] && prev[i]!.y === y && prev[i]!.height === height && prev.length === nodes.length) return prev;
                const next = prev.length === nodes.length ? [...prev] : Array.from({ length: nodes.length }, (_, k) => prev[k]!);
                next[i] = { y, height };
                return next;
              });
            }}
          >
            <Block node={n} media={false} selectable={selectable} onOpen={onOpen} />
          </View>
        ))}
      </View>
    </View>
  );
}

const ignore = () => {};
const mediaTypes = new Set(["image", "file", "embed", "linkCard"]);

/**
 * Rich text (ProseMirror JSON) read-only: headings, lists, quotes, code, links, mentions, images, files, videos and
 * link preview cards. Supported same-origin app paths use Expo Router; absolute links open outside the app.
 * `excerptLines` makes a feed card's excerpt (see `Excerpt`). `collapseLines` is for comments: everything cut at that
 * many lines with a "Show more" that shows the rest in place.
 */
export function RichText({
  doc,
  media = true,
  excerptLines,
  collapseLines,
  className,
  selectable = ios,
  onExcerptCut,
}: {
  doc: { content?: unknown[] } | null | undefined;
  media?: boolean;
  excerptLines?: number;
  collapseLines?: number;
  className?: string;
  selectable?: boolean;
  onExcerptCut?: (cut: boolean) => void;
}) {
  const router = useRouter();
  const [cut, setCut] = useState(false);
  const onCut = useCallback((v: boolean) => setCut(v), []);
  const [expanded, setExpanded] = useState(false);
  const c = useColors();
  const onOpen: OpenHref = (url) => openUrl(url, (href) => router.push(href));
  const onPicture = (src: string) => router.push(pictureHref(docPictures(doc, safeSrc), src) as Href);
  const nodes = (doc?.content ?? []) as Node[];
  if (excerptLines) return <Excerpt nodes={nodes} lines={excerptLines} media={media} onOpen={onOpen} onCut={onExcerptCut ?? ignore} />;
  if (!collapseLines || expanded) {
    return (
      <View className={className} style={{ gap: 12 }}>
        <Blocks nodes={nodes} media={media} selectable={selectable} onOpen={onOpen} onPicture={onPicture} />
      </View>
    );
  }
  // Only the text is cut; pictures and files stay whole under it, so a short comment with a picture has no "Show more".
  const text = nodes.filter((n) => !mediaTypes.has(n.type ?? ""));
  const attachments = nodes.filter((n) => mediaTypes.has(n.type ?? ""));
  return (
    <View className={className} style={{ gap: 6 }}>
      <ClampedBlocks nodes={text} lines={collapseLines} selectable={selectable} onOpen={onOpen} onCut={onCut} />
      {cut && (
        <Text accessibilityRole="button" onPress={() => setExpanded(true)} style={{ paddingVertical: 4, color: c.label, fontSize: 15, fontWeight: "600" }}>
          <Trans>Show more</Trans>
        </Text>
      )}
      {attachments.length > 0 && <Blocks nodes={attachments} media={media} selectable={selectable} onOpen={onOpen} onPicture={onPicture} />}
    </View>
  );
}
