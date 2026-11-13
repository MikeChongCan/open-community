import { ScrollView, Text, TextInput, View } from "react-native";
import { usePostEditing } from "@/components/compose-hooks";
import { FormatBar } from "@/components/format-bar";
import { MentionList } from "@/components/mention-list";
import { RichInput } from "@/components/rich-input";
import { FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import type { Post } from "@/lib/types";

const ios = process.env.EXPO_OS === "ios";

/**
 * 编辑帖子: the title and the rich-text body (formatting, links, mentions and photos kept as they were), with the same
 * formatting toolbar as the composer. Anything the phone does not edit (files, videos, code blocks) stays in the
 * text as an attachment chip and is saved back untouched.
 */
export function EditPostSheet({ post, onClose }: { post: Post; onClose: () => void }) {
  const c = useColors();
  const editor = usePostEditing(post, onClose);
  const input = { backgroundColor: c.tertiarySystemFill, color: c.label, borderRadius: ios ? 10 : 12, borderCurve: "continuous", paddingHorizontal: 12, fontSize: 17 } as const;
  const mentionList = <MentionList mentions={editor.editor.mentions} />;
  const bar = <FormatBar editor={editor.editor} />;
  return (
    <FormSheet open page title="编辑帖子" footer={ios ? undefined : <><View style={{ paddingHorizontal: 24, paddingBottom: 8 }}>{mentionList}</View>{bar}</>} submit={{ label: "保存", disabled: !editor.canSave, onPress: () => void editor.submit() }} onClose={onClose}>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>标题</Text>
        <TextInput accessibilityLabel="标题" value={editor.title} onChangeText={editor.setTitle} maxLength={300} placeholderTextColor={c.placeholderText} style={{ ...input, minHeight: 44 }} />
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>正文</Text>
        <View style={{ backgroundColor: c.tertiarySystemFill, borderRadius: ios ? 10 : 12, borderCurve: "continuous" }}>
          <RichInput editor={editor.editor} style={{ minHeight: 160, paddingHorizontal: 12, paddingVertical: 10 }} />
        </View>
      </View>
      {ios && mentionList}
      {editor.editor.uploadError && <Text style={{ fontSize: 13, color: c.systemRed }}>{editor.editor.uploadError}</Text>}
      {/* iOS: the accessory view rides the keyboard; elsewhere the bar is the sheet's footer, pinned above the keyboard. */}
      {ios && bar}
      {post.status === "rejected" && <Text style={{ fontSize: 13, color: c.secondaryLabel }}>修改后会重新提交审核。</Text>}
      {editor.error && <Text style={{ fontSize: 13, color: c.systemRed }}>{editor.error.message}</Text>}
    </FormSheet>
  );
}
