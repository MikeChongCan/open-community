import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { useState, type ComponentProps } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useKeyboardShown } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import type { Heading, RichEditor } from "@/components/rich-editor";

type Icon = ComponentProps<typeof MaterialIcons>["name"];
type Item = { icon: Icon | (string & {}); label: string; onPress: () => void; on?: boolean; busy?: boolean; disabled?: boolean };

function Key({ icon, label, onPress, on, busy, disabled }: Item) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!on, disabled: !!disabled, busy: !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      android_ripple={{ color: `${String(c.tint)}33`, borderless: false, radius: 24 }}
      style={{ width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center", backgroundColor: on ? c.systemFill : undefined }}
    >
      {busy ? <ActivityIndicator color={c.secondaryLabel} /> : <MaterialIcons name={icon as Icon} size={24} color={disabled ? c.tertiaryLabel : on ? c.tint : c.secondaryLabel} />}
    </Pressable>
  );
}

const LEVELS: { label: string; level: Heading }[] = [
  { label: "大标题", level: 1 },
  { label: "标题", level: 2 },
  { label: "小标题", level: 3 },
  { label: "正文", level: 0 },
];

/** A Material 3 dialog asking for the link address (Android has no system prompt like iOS's). */
function LinkDialog({ editor }: { editor: RichEditor }) {
  const c = useColors();
  const [url, setUrl] = useState("https://");
  if (!editor.linkOpen) return null;
  const text = { fontSize: 14, fontWeight: "500", color: c.tint } as const;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={editor.closeLink}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, backgroundColor: "rgba(0,0,0,0.32)" }}>
        <View style={{ width: "100%", maxWidth: 360, gap: 16, borderRadius: 28, padding: 24, backgroundColor: c.systemBackground }}>
          <Text style={{ fontSize: 24, color: c.label }}>添加链接</Text>
          <TextInput
            accessibilityLabel="链接地址"
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            value={url}
            onChangeText={setUrl}
            onSubmitEditing={() => editor.applyLink(url)}
            placeholder="https://"
            placeholderTextColor={c.placeholderText}
            style={{ height: 56, borderRadius: 4, borderWidth: 1, borderColor: c.tint, paddingHorizontal: 16, fontSize: 16, color: c.label }}
          />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Pressable accessibilityRole="button" onPress={editor.closeLink} android_ripple={{ color: `${String(c.tint)}33` }} style={{ minHeight: 40, paddingHorizontal: 12, justifyContent: "center", borderRadius: 20 }}>
              <Text style={text}>取消</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => editor.applyLink(url)} android_ripple={{ color: `${String(c.tint)}33` }} style={{ minHeight: 40, paddingHorizontal: 12, justifyContent: "center", borderRadius: 20 }}>
              <Text style={text}>添加</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * The Material 3 formatting bar above the keyboard on Android (and the web): bold, italic, heading style (a row of
 * chips), lists, quote, link, photo and @, with ripples and filled keys for what is on at the cursor. It sits last in
 * the screen's column so the resized window lifts it onto the keyboard. `extra` adds more keys (the composer's poll).
 */
export function FormatBar({ editor, extra }: { editor: RichEditor; extra?: Item[] }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  const [levels, setLevels] = useState(false);
  const a = editor.active;
  const heading = a.block === "heading1" || a.block === "heading2" || a.block === "heading3";
  const items: Item[] = [
    { icon: "format-bold", label: "加粗", on: a.bold, onPress: () => editor.toggle("bold") },
    { icon: "format-italic", label: "斜体", on: a.italic, onPress: () => editor.toggle("italic") },
    { icon: "format-strikethrough", label: "删除线", on: a.strike, onPress: () => editor.toggle("strike") },
    { icon: "title", label: "标题样式", on: heading || levels, onPress: () => setLevels((v) => !v) },
    { icon: "format-list-bulleted", label: "项目符号", on: a.block === "bullet", onPress: () => editor.block("bullet") },
    { icon: "format-list-numbered", label: "编号列表", on: a.block === "ordered", onPress: () => editor.block("ordered") },
    { icon: "format-quote", label: "引用", on: a.block === "quote", onPress: () => editor.block("quote") },
    { icon: "link", label: "链接", onPress: editor.askLink },
    { icon: "image", label: "插入图片", busy: editor.uploading, disabled: !editor.canAddImage && !editor.uploading, onPress: () => void editor.addImage() },
    { icon: "alternate-email", label: "提及成员", onPress: editor.mention },
    ...(extra ?? []),
  ];
  const current = a.block === "heading1" ? 1 : a.block === "heading2" ? 2 : a.block === "heading3" ? 3 : 0;
  return (
    <View style={{ backgroundColor: c.secondarySystemBackground, paddingBottom: keyboard || Platform.OS === "web" ? 0 : insets.bottom }}>
      {levels && (
        <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
          {LEVELS.map((l) => (
            <Pressable
              key={l.level}
              accessibilityRole="button"
              accessibilityState={{ selected: current === l.level }}
              onPress={() => {
                editor.heading(l.level);
                setLevels(false);
              }}
              android_ripple={{ color: `${String(c.tint)}33` }}
              style={{ height: 32, paddingHorizontal: 12, justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: current === l.level ? c.tint : c.separator, backgroundColor: current === l.level ? c.systemFill : undefined }}
            >
              <Text style={{ fontSize: 14, fontWeight: "500", color: current === l.level ? c.tint : c.label }}>{l.label}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 4, paddingVertical: 4 }}>
        {items.map((it) => (
          <Key key={it.icon} {...it} />
        ))}
      </ScrollView>
      <LinkDialog editor={editor} />
    </View>
  );
}
