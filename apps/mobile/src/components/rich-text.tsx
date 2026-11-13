import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Linking, Pressable, Text, View, type TextStyle } from "react-native";
import { Image } from "@/components/photo";
import { useRouter, type Href } from "expo-router";
import { embedSrc, formatBytes, safeHref, safeSrc } from "@terminus/client";
import { serif } from "@/lib/theme";
import { fileSource, fileUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { wholeLineCut } from "@/lib/line-cut";
import { Symbol } from "@/components/symbol";

const ios = process.env.EXPO_OS === "ios";

type Node = { type?: string; text?: string; content?: Node[]; attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[] };

type OpenHref = (url: string | null) => void;

/** In-app links: content pages, and the app's own pages that imported links point at (home, settings, …). */
const localRoute = /^\/(?:(?:posts|spaces|events|lessons|courses|members)\/[^/?#]+|courses|events|members|messages|notifications|leaderboard|search|settings\/(?:profile|notifications|messages))?(?:[?#].*)?$/;

function openUrl(url: string | null, push: (href: Href) => void) {
  if (!url) return;
  if (url.startsWith("/")) {
    if (localRoute.test(url)) push(url as Href);
    // A link to a file on the API (`/files/…`) opens it from there.
    else if (url.startsWith("/files/")) void Linking.openURL(fileUrl(url));
    return;
  }
  void Linking.openURL(url);
}

/** Inline content (text with marks, mentions, line breaks) as nested Text, so it wraps as one paragraph. */
function inline(nodes: Node[] | undefined, colors: ReturnType<typeof useColors>, onOpen: OpenHref): ReactNode[] {
  return (nodes ?? []).map((n, i) => {
    if (n.type === "hardBreak") return "\n";
    if (n.type === "mention")
      return (
        <Text key={i} className="bg-accent font-medium text-accent-foreground" style={ios ? { color: colors.tint, backgroundColor: colors.systemFill } : undefined}>
          @{String(n.attrs?.label ?? "")}
        </Text>
      );
    if (n.type !== "text") return inline(n.content, colors, onOpen);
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

/** An image at its own aspect ratio, full width at most; a tap opens it. `more` overlays "+N" on its corner (N more pictures follow). */
function Picture({ src, onOpen, more }: { src: string; onOpen: OpenHref; more?: number }) {
  const [ratio, setRatio] = useState(4 / 3);
  const c = useColors();
  return (
    <Pressable onPress={() => onOpen(fileUrl(src))} accessibilityLabel={more ? `图片，还有 ${more} 张` : "图片"}>
      <Image
        source={fileSource(src)}
        onLoad={(e) => e.nativeEvent.source?.width && setRatio(e.nativeEvent.source.width / e.nativeEvent.source.height)}
        className="w-full rounded-xl bg-muted"
        style={{ aspectRatio: ratio, maxHeight: 420, ...(ios ? { backgroundColor: c.systemFill, borderCurve: "continuous" } : {}) }}
        resizeMode="contain"
      />
      {!!more && (
        <View
          pointerEvents="none"
          style={{ position: "absolute", right: 8, bottom: 8, minWidth: 34, height: 26, paddingHorizontal: 9, borderRadius: 13, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.55)" }}
        >
          <Text style={{ fontSize: 14, fontWeight: "600", color: "#FFFFFF", fontVariant: ["tabular-nums"] }}>+{more}</Text>
        </View>
      )}
    </Pressable>
  );
}

function Block({ node, media, selectable, onOpen }: { node: Node; media: boolean; selectable?: boolean; onOpen: OpenHref }): ReactNode {
  const c = useColors();
  const text = "text-body leading-6 text-foreground";
  const body: TextStyle | undefined = ios ? { color: c.label, fontSize: 17, lineHeight: 24 } : undefined;
  switch (node.type) {
    case "paragraph":
      return node.content?.length ? <Text selectable={selectable} dynamicTypeRamp={ios ? "body" : undefined} className={text} style={body}>{inline(node.content, c, onOpen)}</Text> : null;
    case "heading":
      return (
        <Text selectable={selectable} dynamicTypeRamp={ios ? "headline" : undefined} className={`font-semibold text-foreground ${node.attrs?.level === 3 ? "text-h2" : "text-title-sm"}`} style={ios ? { color: c.label, fontSize: 17, fontWeight: "600" } : { fontFamily: serif }}>
          {inline(node.content, c, onOpen)}
        </Text>
      );
    case "blockquote":
      return (
        <View className="border-l-2 border-border pl-3 opacity-80" style={ios ? { borderLeftColor: c.separator } : undefined}>
          <Blocks nodes={node.content} media={media} selectable={selectable} onOpen={onOpen} />
        </View>
      );
    case "bulletList":
    case "orderedList": {
      const start = typeof node.attrs?.start === "number" ? node.attrs.start : 1;
      return (
        <View className="gap-1">
          {(node.content ?? []).map((item, i) => (
            <View key={i} className="flex-row gap-2">
              <Text className={text} style={body}>{node.type === "bulletList" ? "•" : `${start + i}.`}</Text>
              <View className="flex-1">
                <Blocks nodes={item.content} media={media} selectable={selectable} onOpen={onOpen} />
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
      return media && src ? <Picture src={src} onOpen={onOpen} /> : null;
    }
    case "file": {
      const url = safeSrc(node.attrs?.url);
      if (!media || !url) return null;
      return (
        <Pressable onPress={() => onOpen(fileUrl(url))} className="min-h-11 flex-row items-center gap-2 rounded-xl border border-border px-3 py-2" style={ios ? { borderWidth: 0, backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}>
          <Symbol name="paperclip" color={c.secondaryLabel} />
          <Text numberOfLines={1} className="flex-1 text-sm text-foreground" style={ios ? { color: c.label, fontSize: 15 } : undefined}>
            {String(node.attrs?.name ?? "附件")}
          </Text>
          {typeof node.attrs?.size === "number" && <Text className="text-xs text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontVariant: ["tabular-nums"] } : undefined}>{formatBytes(node.attrs.size)}</Text>}
        </Pressable>
      );
    }
    case "embed": {
      // Videos play in their own app or the browser (an allowed provider's link only).
      const url = embedSrc(node.attrs?.url) ? safeHref(node.attrs?.url) : null;
      if (!media || !url) return null;
      return (
        <Pressable onPress={() => onOpen(url)} className="min-h-11 flex-row items-center gap-3 rounded-xl border border-border px-3 py-3" style={ios ? { borderWidth: 0, backgroundColor: c.systemFill, borderCurve: "continuous" } : undefined}>
          <Symbol name="play.fill" color={c.tint} />
          <Text className="flex-1 font-medium text-foreground" style={ios ? { color: c.label, fontSize: 17 } : undefined}>播放视频</Text>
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
        <Pressable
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
                <Text numberOfLines={2} className="text-sm text-muted-foreground" style={ios ? { color: c.secondaryLabel, fontSize: 14 } : undefined}>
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
      return node.content ? <Text selectable={selectable} className={text} style={body}>{inline(node.content, c, onOpen)}</Text> : null;
  }
}

function Blocks({ nodes, media, selectable, onOpen }: { nodes?: Node[]; media: boolean; selectable?: boolean; onOpen: OpenHref }) {
  return (
    <>
      {(nodes ?? []).map((n, i) => (
        <Block key={i} node={n} media={media} selectable={selectable} onOpen={onOpen} />
      ))}
    </>
  );
}

/**
 * The text blocks of a feed card or comment cut at `lines` lines of body text, always between lines: each block's
 * place is measured, and the box ends after the last whole block or whole lines of the paragraph that crosses the
 * limit. `onCut` says whether anything is hidden (for 展开).
 */
function ClampedBlocks({ nodes, lines, selectable, onOpen, onCut }: { nodes: Node[]; lines: number; selectable?: boolean; onOpen: OpenHref; onCut: (cut: boolean) => void }) {
  const [lineHeight, setLineHeight] = useState(24);
  const [natural, setNatural] = useState(0);
  const [places, setPlaces] = useState<{ y: number; height: number }[]>([]);
  const limit = lines * lineHeight;
  const known = places.length === nodes.length && places.every(Boolean);
  const cut = known ? wholeLineCut(places.map((b, i) => ({ ...b, paragraph: nodes[i]?.type === "paragraph" })), limit, lineHeight) : limit;
  const hidden = natural > cut + 1;
  useEffect(() => onCut(hidden), [hidden, onCut]);
  // The blocks are laid out out of flow: a box with a height limit would measure its text at that limit (a single
  // long paragraph came back squeezed to it, clipped mid-line with no 展开), so the natural height is never known.
  return (
    <View style={{ height: natural ? Math.min(cut || limit, natural) : undefined, overflow: "hidden" }}>
      <View className="gap-2" style={{ position: "absolute", top: 0, left: 0, right: 0 }} onLayout={(e) => setNatural(e.nativeEvent.layout.height)}>
        {/* One line of the body style, unseen, so the line height follows Dynamic Type. */}
        <Text
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          dynamicTypeRamp={ios ? "body" : undefined}
          onLayout={(e) => e.nativeEvent.layout.height > 0 && setLineHeight(e.nativeEvent.layout.height)}
          style={{ position: "absolute", opacity: 0, fontSize: 17, lineHeight: 24 }}
        >
          字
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

const mediaTypes = new Set(["image", "file", "embed", "linkCard"]);

/**
 * Rich text (ProseMirror JSON) read-only: headings, lists, quotes, code, links, mentions, images, files, videos and
 * link preview cards. Supported same-origin app paths use Expo Router; absolute links open outside the app.
 * `clampLines` makes an excerpt for feed cards: the text cut at that many lines of height (a list or quote counts by
 * its height, not as one block), a "展开" under it when text is hidden, and only the first image after it, with "+N"
 * on its corner when more follow. `collapseLines` is for comments: everything cut at that many lines with a "展开"
 * that shows the rest in place.
 */
export function RichText({ doc, media = true, clampLines, collapseLines, className, selectable = ios }: { doc: { content?: unknown[] } | null | undefined; media?: boolean; clampLines?: number; collapseLines?: number; className?: string; selectable?: boolean }) {
  const router = useRouter();
  const [cut, setCut] = useState(false);
  const onCut = useCallback((v: boolean) => setCut(v), []);
  const [expanded, setExpanded] = useState(false);
  const c = useColors();
  const onOpen: OpenHref = (url) => openUrl(url, (href) => router.push(href));
  const nodes = (doc?.content ?? []) as Node[];
  const lines = clampLines ?? collapseLines;
  if (!lines || (collapseLines && expanded)) {
    return (
      <View className={`gap-2 ${className ?? ""}`}>
        <Blocks nodes={nodes} media={media} selectable={selectable} onOpen={onOpen} />
      </View>
    );
  }
  const more = (
    <Text
      accessibilityRole="button"
      onPress={collapseLines ? () => setExpanded(true) : undefined}
      className="py-1 text-sm font-medium text-accent-foreground"
      style={ios ? { color: c.tint, fontSize: 15 } : undefined}
    >
      展开
    </Text>
  );
  const text = nodes.filter((n) => !mediaTypes.has(n.type ?? ""));
  if (collapseLines) {
    // Only the text is cut; pictures and files stay whole under it, so a short comment with a picture has no 展开.
    const attachments = nodes.filter((n) => mediaTypes.has(n.type ?? ""));
    return (
      <View className={`gap-1 ${className ?? ""}`}>
        <ClampedBlocks nodes={text} lines={lines} selectable={selectable} onOpen={onOpen} onCut={onCut} />
        {cut && more}
        {attachments.length > 0 && <Blocks nodes={attachments} media={media} selectable={selectable} onOpen={onOpen} />}
      </View>
    );
  }
  const pictures = media ? nodes.filter((n) => n.type === "image") : [];
  const first = pictures[0] ? safeSrc(pictures[0].attrs?.src) : null;
  return (
    <View className={`gap-2 ${className ?? ""}`}>
      <ClampedBlocks nodes={text} lines={lines} selectable={selectable} onOpen={onOpen} onCut={onCut} />
      {first && <Picture src={first} onOpen={onOpen} more={pictures.length - 1} />}
      {cut && more}
    </View>
  );
}
