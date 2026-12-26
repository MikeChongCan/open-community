import { Text, TextInput, View } from "react-native";
import { usePostEditing } from "@/components/compose-hooks";
import { FormatBar } from "@/components/format-bar";
import { MentionList } from "@/components/mention-list";
import { RichInput } from "@/components/rich-input";
import { FormSheet } from "@/components/ui";
import { useColors } from "@/lib/colors";
import type { Post } from "@/lib/types";
import { Trans, useLingui } from "@lingui/react/macro";

const ios = process.env.EXPO_OS === "ios";

/**
 * Edit post: the title and the rich-text body (formatting, links, mentions and photos kept as they were), with the same
 * formatting toolbar as the composer. Anything the phone does not edit (files, videos, code blocks) stays in the
 * text as an attachment chip and is saved back untouched.
 */
export function EditPostSheet({ post, onClose }: { post: Post; onClose: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const editor = usePostEditing(post, onClose);
  const input = { backgroundColor: c.tertiarySystemFill, color: c.label, borderRadius: ios ? 10 : 12, borderCurve: "continuous", paddingHorizontal: 12, fontSize: 17 } as const;
  const mentionList = <MentionList mentions={editor.editor.mentions} />;
  const bar = <FormatBar editor={editor.editor} />;
  return (
    <FormSheet open page title={t`Edit post`} footer={ios ? undefined : <><View style={{ paddingHorizontal: 24, paddingBottom: 8 }}>{mentionList}</View>{bar}</>} submit={{ label: t`Save`, disabled: !editor.canSave, onPress: () => void editor.submit() }} onClose={onClose} dirty={async () => editor.title !== (post.title ?? "") || (await editor.editor.changed())}>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>
          <Trans>Title</Trans>
        </Text>
        <TextInput accessibilityLabel={t`Title`} value={editor.title} onChangeText={editor.setTitle} maxLength={300} placeholderTextColor={c.placeholderText} style={{ ...input, minHeight: 44 }} />
      </View>
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 4 }}>
          <Trans>Body</Trans>
        </Text>
        <View style={{ backgroundColor: c.tertiarySystemFill, borderRadius: ios ? 10 : 12, borderCurve: "continuous" }}>
          <RichInput editor={editor.editor} style={{ minHeight: 160, paddingHorizontal: 12, paddingVertical: 10 }} />
        </View>
      </View>
      {ios && mentionList}
      {editor.editor.uploadError && <Text style={{ fontSize: 13, color: c.systemRed }}>{editor.editor.uploadError}</Text>}
      {/* iOS: the accessory view rides the keyboard; elsewhere the bar is the sheet's footer, pinned above the keyboard. */}
      {ios && bar}
      {post.status === "rejected" && <Text style={{ fontSize: 13, color: c.secondaryLabel }}>
          <Trans>Your changes will be sent for review again.</Trans>
        </Text>}
      {editor.error && <Text style={{ fontSize: 13, color: c.systemRed }}>{editor.error.message}</Text>}
    </FormSheet>
  );
}
