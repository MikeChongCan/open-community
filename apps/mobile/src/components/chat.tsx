import { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { Image } from "@/components/photo";
import { formatChatTime } from "@terminus/client";
import { fileSource } from "@/lib/api";
import { QUICK_EMOJI, useChatRefresh, useComposer, useMessageActions } from "@/lib/chat-screens";
import { copyText } from "@/lib/clipboard";
import { useColors } from "@/lib/colors";
import { plainDocText } from "@/lib/plain-doc";
import type { ChatMessage } from "@/lib/types";
import { ActorAvatar } from "@/components/actor";
import { useMentions } from "@/components/mention-hooks";
import { MentionList } from "@/components/mention-list";
import { isEditableDoc } from "@/components/mention-text";
import { openReport } from "@/components/report";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { ActionSheet, AgentBadge, Button } from "@/components/ui";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";

const android = process.env.EXPO_OS === "android";
import { EditMessage } from "@/components/chat-edit";

export { useChatRefresh };

/**
 * Props shared with chat.ios.tsx: `previous` is the message shown just before this one (older) and `group` whether
 * the room has more than two people; the iOS bubbles use them to group times and show who wrote what.
 */
export type MessageItemProps = { message: ChatMessage; onOpenThread?: () => void; inThread?: boolean; previous?: ChatMessage; group?: boolean };

/** One message: author, time, body, reactions, and its thread's reply count. Long-press (or the ellipsis) opens its actions. */
export function MessageItem({ message: m, onOpenThread, inThread }: MessageItemProps) {
  const c = useColors();
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const { toggle, confirmRemove, markUnread, togglePin } = useMessageActions(m);
  const bodyText = plainDocText(m.body);
  return (
    <View className="flex-row gap-2.5">
      <ActorAvatar actor={m.author} size={32} showLevel={false} />
      <Pressable
        accessibilityHint="长按查看更多操作"
        // Android: TalkBack's actions menu reaches the same sheet as a long press.
        accessibilityActions={m.deleted ? undefined : [{ name: "longpress", label: "消息操作" }]}
        onAccessibilityAction={() => !m.deleted && setMenu(true)}
        onLongPress={() => !m.deleted && (haptics.light(), setMenu(true))}
        delayLongPress={350}
        className="min-w-0 flex-1 gap-1"
      >
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text className="text-sm font-medium text-foreground">{m.author.displayName}</Text>
          {m.author.kind === "agent" && <AgentBadge />}
          <Text className="text-xs text-muted-foreground">
            {formatChatTime(m.createdAt)}
            {m.editedAt ? " · 已编辑" : ""}
          </Text>
          {!!m.pinnedAt && <Symbol name="pin.fill" size={11} color={c.secondaryLabel} />}
          {/* Android chats open a message's actions with a long press, not an icon on every message. */}
          {!m.deleted && !android && (
            <Pressable accessibilityRole="button" accessibilityLabel="消息操作" onPress={() => setMenu(true)} hitSlop={8} className="ml-auto px-1">
              <Symbol name="ellipsis" size={16} color={c.secondaryLabel} />
            </Pressable>
          )}
        </View>
        {m.deleted ? <Text className="text-sm italic text-muted-foreground">消息已删除</Text> : <RichText doc={m.body} />}
        {m.viaAgent && <Text className="text-xs text-muted-foreground">由 {m.viaAgent.displayName} 代发</Text>}
        {m.reactions.length > 0 && (
          <View className="flex-row flex-wrap gap-1">
            {m.reactions.map((r) => (
              <Pressable
                key={r.emoji}
                accessibilityRole="button"
                accessibilityLabel={`${r.emoji} ${r.count}`}
                accessibilityState={{ selected: r.reactedByMe }}
                onPress={() => toggle(r.emoji)}
                className={`h-7 flex-row items-center gap-1 rounded-full border px-2 ${r.reactedByMe ? "border-foreground bg-muted" : "border-border"}`}
              >
                <Text className="text-xs">{r.emoji}</Text>
                <Text className="text-xs text-muted-foreground">{r.count}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {!inThread && onOpenThread && m.replyCount > 0 && (
          <Pressable accessibilityRole="link" onPress={onOpenThread} className="min-h-8 justify-center">
            <Text className="text-sm text-primary">
              {m.replyCount} 条回复{m.lastReplyAt ? ` · ${formatChatTime(m.lastReplyAt)}` : ""}
            </Text>
          </Pressable>
        )}
      </Pressable>
      <ActionSheet
        open={menu}
        onClose={() => setMenu(false)}
        header={
          <View className="flex-row justify-between px-3 pb-2 pt-1">
            {QUICK_EMOJI.map((e) => (
              <Pressable key={e} accessibilityRole="button" accessibilityLabel={`回应 ${e}`} onPress={() => (setMenu(false), toggle(e))} className="size-11 items-center justify-center rounded-full bg-muted">
                <Text className="text-title-sm">{e}</Text>
              </Pressable>
            ))}
          </View>
        }
        actions={[
          { label: "拷贝", hidden: m.deleted || !bodyText.trim(), onPress: () => void copyText(bodyText) },
          { label: "在话题中回复", hidden: inThread || !onOpenThread, onPress: () => onOpenThread?.() },
          { label: "编辑", hidden: !m.canEdit || !isEditableDoc(m.body), onPress: () => setEditing(true) },
          { label: "标为未读", hidden: inThread, onPress: markUnread },
          { label: m.pinnedAt ? "取消置顶" : "置顶", hidden: inThread, onPress: togglePin },
          { label: "删除", danger: true, hidden: !m.canDelete, onPress: confirmRemove },
          { label: "举报", danger: true, hidden: m.canEdit, onPress: () => openReport({ type: "message", id: m.id, label: `${m.author.displayName} 的消息` }) },
        ]}
      />
      <EditMessage message={m} open={editing} onClose={() => setEditing(false)} />
    </View>
  );
}

/** The input above the keyboard: plain text and pictures; tells the others "正在输入" at most every three seconds. */
export function Composer({ roomId, parentId, placeholder = "发消息" }: { roomId: string; parentId?: string; placeholder?: string }) {
  const c = useColors();
  const m3 = useM3();
  const { text, onChange, pictures, addPicture, removePicture, uploading, error, send, submit, empty } = useComposer(roomId, parentId);
  const mentions = useMentions(text, onChange);
  return (
    <View className={android ? "gap-2 bg-background px-2 py-2" : "gap-2 border-t border-border bg-background p-3"}>
      <MentionList mentions={mentions} />
      {pictures.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {pictures.map((p) => (
            <Pressable key={p.url} accessibilityLabel="移除图片" onPress={() => removePicture(p.url)}>
              <Image source={fileSource(p.url)} className="size-14 rounded-lg bg-muted" />
            </Pressable>
          ))}
        </View>
      )}
      {android ? (
        // Material 3 chat input: an icon button, a filled pill field and a filled send icon button.
        <View className="flex-row items-end gap-1">
          <Pressable accessibilityRole="button" accessibilityLabel="添加图片" disabled={uploading} onPress={addPicture} android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 20 }} className="size-12 items-center justify-center">
            {uploading ? <ActivityIndicator size="small" color={c.tint} /> : <Symbol name="photo" size={24} color={c.secondaryLabel} />}
          </Pressable>
          <TextInput
            accessibilityLabel={placeholder}
            multiline
            placeholder={placeholder}
            placeholderTextColor={c.secondaryLabel}
            cursorColor={c.tint as string}
            value={text}
            onChangeText={onChange}
            {...mentions.inputProps}
            style={{ flex: 1, minHeight: 48, maxHeight: 128, borderRadius: 24, paddingHorizontal: 20, paddingVertical: 12, fontSize: 16, color: c.label, backgroundColor: c.secondarySystemFill }}
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送"
            accessibilityState={{ disabled: empty || uploading || send.isPending }}
            disabled={empty || uploading || send.isPending}
            onPress={() => (haptics.light(), submit(mentions.toDoc))}
            className="size-12 items-center justify-center"
          >
            <View className="size-10 items-center justify-center rounded-full" style={{ backgroundColor: empty || uploading || send.isPending ? `${c.label as string}1F` : c.tint }}>
              <Symbol name="paperplane.fill" size={20} color={empty || uploading || send.isPending ? `${c.label as string}61` : (m3?.onPrimary ?? "#FFFFFF")} />
            </View>
          </Pressable>
        </View>
      ) : (
        <View className="flex-row items-end gap-2">
          <Pressable accessibilityRole="button" accessibilityLabel="添加图片" disabled={uploading} onPress={addPicture} className="size-11 items-center justify-center rounded-xl border border-input">
            {uploading ? <ActivityIndicator size="small" /> : <Symbol name="photo" size={20} color={c.label} />}
          </Pressable>
          <TextInput
            accessibilityLabel={placeholder}
            className="max-h-32 min-h-11 flex-1 rounded-xl border border-input bg-background px-3 py-2.5 text-body text-foreground"
            multiline
            placeholder={placeholder}
            placeholderTextColor="#8f8a80"
            value={text}
            onChangeText={onChange}
            {...mentions.inputProps}
          />
          <Button label="发送" disabled={empty || uploading || send.isPending} onPress={() => submit(mentions.toDoc)} />
        </View>
      )}
      {(error || send.error) && <Text className="text-sm text-destructive">{error ?? `发送失败：${send.error!.message}`}</Text>}
    </View>
  );
}
