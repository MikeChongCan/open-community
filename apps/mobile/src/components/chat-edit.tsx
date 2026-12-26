import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { docToText } from "@terminus/client";
import { useState } from "react";
import { Text, TextInput } from "react-native";
import { orpc } from "@/lib/api";
import { useChatRefresh } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import type { ChatMessage } from "@/lib/types";
import { RADIUS } from "@/lib/style";
import { useMentions } from "@/components/mention-hooks";
import { MentionList } from "@/components/mention-list";
import { docMentions } from "@/components/mention-text";
import { FormSheet } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** Edit message: plain-text messages only (richer ones are edited on the web). */
export function EditMessage({ message, open, onClose }: { message: ChatMessage; open: boolean; onClose: () => void }) {
  const c = useColors();
  const { t } = useLingui();
  const refresh = useChatRefresh();
  const [text, setText] = useState(() => docToText(message.body));
  const mentions = useMentions(text, setText, docMentions(message.body));
  const edit = useMutation(orpc.chat.edit.mutationOptions({ onSuccess: () => (refresh(), onClose()) }));
  return (
    <FormSheet open={open} title={t`Edit message`} submit={{ label: t`Save`, disabled: !text.trim() || edit.isPending, onPress: () => edit.mutate({ messageId: message.id, body: mentions.toDoc(text.trim()) }) }} onClose={onClose} dirty={() => text.trim() !== docToText(message.body).trim()}>
      <TextInput
        accessibilityLabel={t`Message text`}
        multiline
        className={ios ? undefined : "min-h-24 rounded-lg border border-input bg-background px-3 py-2.5 text-body text-foreground"}
        style={ios ? { minHeight: 96, paddingHorizontal: 12, paddingVertical: 10, borderRadius: RADIUS.field, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, fontSize: 17, color: c.label, textAlignVertical: "top" } : { textAlignVertical: "top" }}
        value={text}
        onChangeText={setText}
        {...mentions.inputProps}
      />
      <MentionList mentions={mentions} />
      {edit.error && <Text className="text-sm text-destructive" style={ios ? { fontSize: 13, color: c.destructive } : undefined}>{edit.error.message}</Text>}
    </FormSheet>
  );
}
