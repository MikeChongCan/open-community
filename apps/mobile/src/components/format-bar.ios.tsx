import { ActionSheetIOS, ActivityIndicator, InputAccessoryView, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useColors } from "@/lib/colors";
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
      style={({ pressed }) => ({ flex: 1, minWidth: 34, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.5 : 1 })}
    >
      <View style={{ width: 32, height: 34, borderRadius: 8, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: on ? c.systemFill : undefined }}>
        {busy ? <ActivityIndicator color={c.secondaryLabel} /> : <Symbol name={icon} size={20} color={disabled ? c.tertiaryLabel : on ? c.tint : c.label} />}
      </View>
    </Pressable>
  );
}

const LEVELS: { label: string; level: Heading }[] = [
  { label: "大标题", level: 1 },
  { label: "标题", level: 2 },
  { label: "小标题", level: 3 },
  { label: "正文", level: 0 },
];

/**
 * The formatting toolbar on the iOS keyboard, as in Notes and Mail: bold, italic, heading style (an action sheet),
 * lists, quote, link, photo and @. It is the keyboard's own accessory view, so it rides the keyboard exactly and the
 * text field keeps its cursor while a key is tapped. `extra` adds more keys at the end (the composer's poll).
 */
export function FormatBar({ editor, extra }: { editor: RichEditor; extra?: Item[] }) {
  const c = useColors();
  const a = editor.active;
  // The accessory view finds its field when it mounts: wait for the editor (a post's photos load first).
  if (!editor.ready) return null;
  const heading = a.block === "heading1" || a.block === "heading2" || a.block === "heading3";
  const chooseHeading = () =>
    ActionSheetIOS.showActionSheetWithOptions({ options: [...LEVELS.map((l) => l.label), "取消"], cancelButtonIndex: LEVELS.length }, (i) => {
      const pick = LEVELS[i];
      if (pick) editor.heading(pick.level);
    });
  const items: Item[] = [
    { icon: "bold", label: "加粗", on: a.bold, onPress: () => editor.toggle("bold") },
    { icon: "italic", label: "斜体", on: a.italic, onPress: () => editor.toggle("italic") },
    { icon: "strikethrough", label: "删除线", on: a.strike, onPress: () => editor.toggle("strike") },
    { icon: "h.square", label: "标题样式", on: heading, onPress: chooseHeading },
    { icon: "list.bullet", label: "项目符号", on: a.block === "bullet", onPress: () => editor.block("bullet") },
    { icon: "list.number", label: "编号列表", on: a.block === "ordered", onPress: () => editor.block("ordered") },
    { icon: "quote.opening", label: "引用", on: a.block === "quote", onPress: () => editor.block("quote") },
    { icon: "link", label: "链接", onPress: editor.askLink },
    { icon: "photo", label: "插入图片", busy: editor.uploading, disabled: !editor.canAddImage && !editor.uploading, onPress: () => void editor.addImage() },
    { icon: "at", label: "提及成员", onPress: editor.mention },
    ...(extra ?? []),
  ];
  return (
    <InputAccessoryView nativeID={FORMAT_BAR_ID} backgroundColor={c.secondarySystemBackground as string}>
      <View style={{ borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.separator, backgroundColor: c.secondarySystemBackground }}>
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 6, paddingVertical: 4 }}>
          {items.map((it) => (
            <Key key={it.icon} {...it} />
          ))}
        </ScrollView>
      </View>
    </InputAccessoryView>
  );
}
