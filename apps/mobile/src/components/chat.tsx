import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";
import { Image } from "@/components/photo";
import { formatChatTime } from "@terminus/client";
import { fileSource, orpc } from "@/lib/api";
import { useM3 } from "@/lib/theme";
import { useQuery } from "@tanstack/react-query";
import { QUICK_EMOJI, useChatRefresh, useComposer, useReadyToWrite, useMessageActions } from "@/lib/chat-screens";
import { copyText } from "@/lib/clipboard";
import { useColors } from "@/lib/colors";
import { plainDocText } from "@/lib/plain-doc";
import type { ChatMessage } from "@/lib/types";
import { ActorAvatar } from "@/components/actor";
import { MentionList } from "@/components/mention-list";
import { isEditableDoc } from "@/components/mention-text";
import { openReport } from "@/components/report";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { ActionSheet, AgentBadge, Button } from "@/components/ui";
import { haptics } from "@/lib/haptics";
import { RADIUS, RIPPLE } from "@/lib/style";
import { EditMessage } from "@/components/chat-edit";

const android = process.env.EXPO_OS === "android";

export { useChatRefresh };

/**
 * Props shared with chat.ios.tsx: `previous` is the message shown just before this one (older) and `group` whether
 * the room has more than two people; the iOS bubbles use them to group times and show who wrote what.
 */
export type MessageItemProps = { message: ChatMessage; onOpenThread?: () => void; inThread?: boolean; previous?: ChatMessage; group?: boolean; bubbles?: boolean };

/**
 * One message: author, time, body, reactions, and its thread's reply count. Long-press (or the ellipsis) opens its
 * actions. With `bubbles` (Android direct messages and groups) mine sit right on primaryContainer and others left on
 * surfaceContainerHigh; a chat space stays a flat list.
 */
export function MessageItem({ message: m, onOpenThread, inThread, group, bubbles }: MessageItemProps) {
  const c = useColors();
  const { t } = useLingui();
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const { toggle, confirmRemove, markUnread, togglePin, saved, toggleSaved } = useMessageActions(m);
  const bodyText = plainDocText(m.body);
  const viaAgent = m.viaAgent?.displayName;
  const replyCount = m.replyCount;
  const lastReply = m.lastReplyAt ? formatChatTime(m.lastReplyAt) : null;
  const author = m.author.displayName;
  const me = useQuery(orpc.me.get.queryOptions());
  const material = useM3();
  const bubble = android && bubbles && material ? material : null;
  const mine = !!bubble && m.author.id === me.data?.id;
  return (
    <View className="flex-row gap-2.5" style={mine ? { justifyContent: "flex-end" } : undefined}>
      {(!bubble || (!mine && group)) && <ActorAvatar actor={m.author} size={32} viaAgent={m.viaAgent} />}
      <Pressable
        accessibilityHint={t`Long press for more actions`}
        // Android: TalkBack's actions menu reaches the same sheet as a long press.
        accessibilityActions={m.deleted ? undefined : [{ name: "longpress", label: t`Message actions` }]}
        onAccessibilityAction={() => !m.deleted && setMenu(true)}
        onLongPress={() => !m.deleted && (haptics.light(), setMenu(true))}
        delayLongPress={350}
        className={bubble ? "min-w-0 gap-1" : "min-w-0 flex-1 gap-1"}
        style={bubble ? { maxWidth: "80%", alignItems: mine ? "flex-end" : "flex-start" } : undefined}
      >
        <View className="flex-row flex-wrap items-center gap-1.5">
          {(!bubble || (!mine && group)) && <Text className="text-sm font-medium text-foreground">{m.author.displayName}</Text>}
          {m.author.kind === "agent" && <AgentBadge />}
          <Text className="text-xs text-muted-foreground">
            {formatChatTime(m.createdAt)}
            {m.editedAt ? ` · ${t({ message: "Edited", context: "message" })}` : ""}
          </Text>
          {!!m.pinnedAt && <Symbol name="pin.fill" size={11} color={c.secondaryLabel} />}
          {saved && !m.deleted && <Symbol name="bookmark.fill" size={11} color={c.tint} />}
          {/* Android chats open a message's actions with a long press, not an icon on every message. */}
          {!m.deleted && !android && (
            <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Message actions`} onPress={() => setMenu(true)} hitSlop={14} className="ml-auto px-1">
              <Symbol name="ellipsis" size={16} color={c.secondaryLabel} />
            </Pressable>
          )}
        </View>
        <View style={bubble ? { paddingHorizontal: 14, paddingVertical: 8, borderRadius: RADIUS.sheet, backgroundColor: mine ? bubble.primaryContainer : bubble.surfaceContainerHigh } : undefined}>
          {m.deleted ? <Text className="text-sm italic text-muted-foreground"><Trans>Message deleted</Trans></Text> : <RichText doc={m.body} />}
        </View>
        {viaAgent && <Text className="text-xs text-muted-foreground"><Trans>via {viaAgent}</Trans></Text>}
        {m.reactions.length > 0 && (
          <View className="flex-row flex-wrap gap-1">
            {m.reactions.map((r) => (
              <Pressable android_ripple={RIPPLE} hitSlop={10}
                key={r.emoji}
                accessibilityRole="button"
                accessibilityLabel={`${r.emoji} ${r.count}`}
                accessibilityState={{ selected: r.reactedByMe }}
                onPress={() => toggle(r.emoji)}
                className={`h-7 flex-row items-center gap-1 rounded-full border px-2 ${r.reactedByMe ? "border-transparent bg-accent" : "border-border"}`}
              >
                <Text className="text-xs">{r.emoji}</Text>
                <Text className={`text-xs ${r.reactedByMe ? "text-accent-foreground" : "text-muted-foreground"}`}>{r.count}</Text>
              </Pressable>
            ))}
          </View>
        )}
        {!inThread && onOpenThread && m.replyCount > 0 && (
          <Pressable android_ripple={RIPPLE} hitSlop={8} accessibilityRole="link" onPress={onOpenThread} className="min-h-8 justify-center">
            <Text className="text-sm font-medium text-foreground">
              {plural(replyCount, { one: "# reply", other: "# replies" })}
              {lastReply ? ` · ${lastReply}` : ""}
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
              <Pressable android_ripple={RIPPLE} hitSlop={2} key={e} accessibilityRole="button" accessibilityLabel={t`React with ${e}`} onPress={() => (setMenu(false), toggle(e))} className="size-11 items-center justify-center rounded-full bg-muted">
                <Text className="text-title-sm">{e}</Text>
              </Pressable>
            ))}
          </View>
        }
        actions={[
          { label: t`Copy`, hidden: m.deleted || !bodyText.trim(), onPress: () => void copyText(bodyText) },
          { label: t`Reply in thread`, hidden: inThread || !onOpenThread, onPress: () => onOpenThread?.() },
          { label: t`Edit`, hidden: !m.canEdit || !isEditableDoc(m.body), onPress: () => setEditing(true) },
          { label: saved ? t`Unsave` : t({ message: "Save", context: "bookmark" }), onPress: toggleSaved },
          { label: t`Mark as unread`, hidden: inThread, onPress: markUnread },
          { label: m.pinnedAt ? t`Unpin` : t`Pin`, hidden: inThread, onPress: togglePin },
          { label: t`Delete`, danger: true, hidden: !m.canDelete, onPress: confirmRemove },
          { label: t`Report`, danger: true, hidden: m.canEdit, onPress: () => openReport({ type: "message", id: m.id, label: t`Message from ${author}` }) },
        ]}
      />
      {/* Mounted per edit: a discarded text is gone the next time. */}
      {editing && <EditMessage message={m} open onClose={() => setEditing(false)} />}
    </View>
  );
}

/** The input above the keyboard: plain text and pictures; tells the others "typing" at most every three seconds. */
export function Composer({ roomId, parentId, placeholder: placeholderProp, empty = false }: { roomId: string; parentId?: string; placeholder?: string; empty?: boolean }) {
  const input = useReadyToWrite(empty);
  const c = useColors();
  const { t } = useLingui();
  const placeholder = placeholderProp ?? t`Send a message`;
  const { ready, text, onChange, mentions, pictures, addPicture, removePicture, uploading, error, submit, canSend } = useComposer(roomId, parentId);
  return (
    <View className={android ? "gap-2 bg-background px-2 py-2" : "gap-2 border-t border-border bg-background p-3"}>
      <MentionList mentions={mentions} />
      {pictures.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {pictures.map((p) => (
            <Pressable android_ripple={RIPPLE} key={p.url} accessibilityLabel={t`Remove picture`} onPress={() => removePicture(p.url)}>
              <Image source={fileSource(p.url)} className="size-14 rounded-lg bg-muted" />
            </Pressable>
          ))}
        </View>
      )}
      {android ? (
        // Material 3 chat input: an icon button, a filled pill field and a filled send icon button.
        <View className="flex-row items-end gap-1">
          <Pressable accessibilityRole="button" accessibilityLabel={t`Add picture`} disabled={uploading} onPress={addPicture} android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 20 }} className="size-12 items-center justify-center">
            {uploading ? <ActivityIndicator size="small" color={c.tint} /> : <Symbol name="photo" size={24} color={c.secondaryLabel} />}
          </Pressable>
          <TextInput
            ref={input}
            accessibilityLabel={placeholder}
            multiline
            maxFontSizeMultiplier={2}
            placeholder={placeholder}
            placeholderTextColor={c.secondaryLabel}
            cursorColor={c.tint as string}
            value={text}
            onChangeText={onChange}
            editable={ready}
            {...mentions.inputProps}
            style={{ flex: 1, minHeight: 48, maxHeight: 128, borderRadius: RADIUS.sheet, paddingHorizontal: 20, paddingVertical: 12, fontSize: 16, color: c.label, backgroundColor: c.secondarySystemFill }}
          />
          <Pressable android_ripple={RIPPLE}
            accessibilityRole="button"
            accessibilityLabel={t`Send`}
            accessibilityState={{ disabled: !canSend }}
            disabled={!canSend}
            onPress={submit}
            className="size-12 items-center justify-center"
          >
            <View className="size-10 items-center justify-center rounded-full" style={{ backgroundColor: canSend ? c.tint : `${c.label as string}1F` }}>
              <Symbol name="paperplane.fill" size={20} color={canSend ? c.onPrimary : `${c.label as string}61`} />
            </View>
          </Pressable>
        </View>
      ) : (
        <View className="flex-row items-end gap-2">
          <Pressable android_ripple={RIPPLE} hitSlop={2} accessibilityRole="button" accessibilityLabel={t`Add picture`} disabled={uploading} onPress={addPicture} className="size-11 items-center justify-center rounded-xl border border-input">
            {uploading ? <ActivityIndicator size="small" /> : <Symbol name="photo" size={20} color={c.label} />}
          </Pressable>
          <TextInput
            ref={input}
            accessibilityLabel={placeholder}
            className="max-h-32 min-h-11 flex-1 rounded-xl border border-input bg-background px-3 py-2.5 text-body text-foreground"
            multiline
            placeholder={placeholder}
            placeholderTextColor="#8f8a80"
            value={text}
            onChangeText={onChange}
            {...mentions.inputProps}
          />
          <Button label={t`Send`} disabled={!canSend} onPress={submit} />
        </View>
      )}
      {error && <Text className="text-sm text-destructive">{error}</Text>}
    </View>
  );
}
