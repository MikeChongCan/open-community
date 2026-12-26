import { useLingui } from "@lingui/react/macro";
import { useColorScheme, View } from "react-native";
import { EnrichedTextInput, type EnrichedInputStyle, type HtmlStyle, type TextShortcut } from "react-native-enriched-html";
import { useColors } from "@/lib/colors";
import { BLOCK_INDICATOR, MENTION_INDICATOR } from "@/lib/rich-html";
import { RADIUS } from "@/lib/style";
import type { RichEditor } from "@/components/rich-editor";

const ios = process.env.EXPO_OS === "ios";

/** Markdown habits turn into formatting as they are typed at the start of a line, as in Notes and Docs. */
const SHORTCUTS: TextShortcut[] = [
  { trigger: "- ", style: "unordered_list" },
  { trigger: "* ", style: "unordered_list" },
  { trigger: "1. ", style: "ordered_list" },
  { trigger: "> ", style: "blockquote" },
  { trigger: "# ", style: "h1" },
  { trigger: "## ", style: "h2" },
  { trigger: "### ", style: "h3" },
];
const INDICATORS = [MENTION_INDICATOR, BLOCK_INDICATOR];

/**
 * The native rich-text field (UITextView on iOS, EditText on Android) for posts: what you write shows as it will be
 * posted. System text colors and sizes; headings in the sizes of Notes' Title / Heading / Subheading; mentions in the
 * tint color; attachments it cannot show (files, videos…) as gray chips. A skeleton while a post's photos are fetched.
 */
export function RichInput({ editor, placeholder, autoFocus, editable = true, style }: { editor: RichEditor; placeholder?: string; autoFocus?: boolean; editable?: boolean; style?: EnrichedInputStyle }) {
  const c = useColors();
  const { t } = useLingui();
  const dark = useColorScheme() === "dark";
  const fontSize = (style?.fontSize as number | undefined) ?? (ios ? 17 : 16);
  if (!editor.ready) {
    return (
      <View accessible accessibilityLabel={t`Loading`} style={{ minHeight: style?.minHeight ?? 160, gap: 10, paddingTop: 10 }}>
        {(["100%", "92%", "60%"] as const).map((width) => (
          <View key={width} style={{ width, height: 14, borderRadius: RADIUS.label, backgroundColor: c.tertiarySystemFill }} />
        ))}
      </View>
    );
  }
  const htmlStyle: HtmlStyle = {
    h1: { fontSize: 28, bold: true },
    h2: { fontSize: 22, bold: true },
    h3: { fontSize: ios ? 20 : 18, bold: true },
    h4: { fontSize: fontSize + 1, bold: true },
    h5: { fontSize, bold: true },
    h6: { fontSize, bold: true },
    blockquote: { borderColor: c.separator, borderWidth: 3, gapWidth: 12, color: c.secondaryLabel },
    code: { color: c.label, backgroundColor: c.tertiarySystemFill },
    codeblock: { color: c.label, backgroundColor: c.tertiarySystemFill, borderRadius: RADIUS.control },
    a: { color: c.tint, textDecorationLine: ios ? "none" : "underline" },
    mention: {
      [MENTION_INDICATOR]: { color: c.label, backgroundColor: "transparent", textDecorationLine: "none" },
      // Mention styles reach the native side unprocessed: plain color strings only (no PlatformColor).
      [BLOCK_INDICATOR]: { color: "#8E8E93", backgroundColor: dark ? "#7676803D" : "#7676801F", textDecorationLine: "none" },
    },
    ul: { bulletColor: c.label, bulletSize: 6, marginLeft: 6, gapWidth: 12 },
    ol: { markerColor: c.label, marginLeft: 6, gapWidth: 12 },
  };
  return (
    <EnrichedTextInput
      {...editor.inputProps}
      autoFocus={autoFocus}
      editable={editable}
      placeholder={placeholder}
      placeholderTextColor={c.placeholderText}
      cursorColor={c.tint}
      selectionColor={c.tint}
      mentionIndicators={INDICATORS}
      textShortcuts={SHORTCUTS}
      htmlStyle={htmlStyle}
      scrollEnabled={false}
      style={{ fontSize, lineHeight: 24, color: c.label, ...style }}
    />
  );
}
