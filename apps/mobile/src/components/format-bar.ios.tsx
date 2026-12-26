import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { ActionSheetIOS, ActivityIndicator, InputAccessoryView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { FORMAT_BAR_ID, type Heading, type RichEditor } from "@/components/rich-editor";
import { Symbol } from "@/components/symbol";

type Item = { icon: string; label: string; onPress: () => void; on?: boolean; busy?: boolean; disabled?: boolean };

function Key({ icon, label, onPress, on, busy, disabled }: Item) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!on, disabled: !!disabled, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      hitSlop={{ top: 4, bottom: 4 }}
      style={({ pressed }) => ({ flex: 1, minWidth: 34, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <View style={{ width: 32, height: 34, borderRadius: RADIUS.control, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: on ? c.systemFill : undefined }}>
        {busy ? <ActivityIndicator color={c.secondaryLabel} /> : <Symbol name={icon} size={20} color={disabled ? c.tertiaryLabel : on ? c.tint : c.label} />}
      </View>
    </Pressable>
  );
}

const LEVELS: { label: MessageDescriptor; level: Heading }[] = [
  { label: msg`Large heading`, level: 1 },
  { label: msg`Heading`, level: 2 },
  { label: msg`Subheading`, level: 3 },
  { label: msg`Body text`, level: 0 },
];

/**
 * The formatting toolbar on the iOS keyboard, as in Notes and Mail: bold, italic, heading style (an action sheet),
 * lists, quote, link, photo and @. It is the keyboard's own accessory view, so it rides the keyboard exactly and the
 * text field keeps its cursor while a key is tapped. `extra` adds more keys at the end (the composer's poll).
 */
export function FormatBar({ editor, extra }: { editor: RichEditor; extra?: Item[] }) {
  const c = useColors();
  const { t } = useLingui();
  const a = editor.active;
  // The accessory view finds its field when it mounts: wait for the editor (a post's photos load first).
  if (!editor.ready) return null;
  const heading = a.block === "heading1" || a.block === "heading2" || a.block === "heading3";
  const chooseHeading = () =>
    ActionSheetIOS.showActionSheetWithOptions({ options: [...LEVELS.map((l) => t(l.label)), t`Cancel`], cancelButtonIndex: LEVELS.length }, (i) => {
      const pick = LEVELS[i];
      if (pick) editor.heading(pick.level);
    });
  const items: Item[] = [
    { icon: "bold", label: t`Bold`, on: a.bold, onPress: () => editor.toggle("bold") },
    { icon: "italic", label: t`Italic`, on: a.italic, onPress: () => editor.toggle("italic") },
    { icon: "strikethrough", label: t`Strikethrough`, on: a.strike, onPress: () => editor.toggle("strike") },
    { icon: "h.square", label: t`Heading style`, on: heading, onPress: chooseHeading },
    { icon: "list.bullet", label: t`Bulleted list`, on: a.block === "bullet", onPress: () => editor.block("bullet") },
    { icon: "list.number", label: t`Numbered list`, on: a.block === "ordered", onPress: () => editor.block("ordered") },
    { icon: "quote.opening", label: t`Quote`, on: a.block === "quote", onPress: () => editor.block("quote") },
    { icon: "link", label: t`Link`, onPress: editor.askLink },
    { icon: "photo", label: t`Insert picture`, busy: editor.uploading, disabled: !editor.canAddImage && !editor.uploading, onPress: () => void editor.addImage() },
    { icon: "at", label: t`Mention a member`, onPress: editor.mention },
    ...(extra ?? []),
  ];
  return (
    // The bar lives on the keyboard; this view is only where React keeps it. React Native draws a recycled accessory
    // view in place (an empty grey band over "Post to" the second time the composer opens), so its place has no size.
    <View collapsable={false} style={{ position: "absolute", width: 0, height: 0, overflow: "hidden" }}>
      <InputAccessoryView nativeID={FORMAT_BAR_ID} backgroundColor={c.secondarySystemBackground as string}>
        <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.separator, backgroundColor: c.secondarySystemBackground }}>
          <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 6, paddingVertical: 4 }}>
            {items.map((it) => (
              <Key key={it.icon} {...it} />
            ))}
          </ScrollView>
        </View>
      </InputAccessoryView>
    </View>
  );
}
