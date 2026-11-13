import { Button as NativeButton, ContextMenu, Divider, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { useQuery } from "@tanstack/react-query";
import { formatChatTime, type RichNode } from "@terminus/client";
import { useState } from "react";
import { ActivityIndicator, type ColorValue, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { EditMessage } from "@/components/chat-edit";
import type { MessageItemProps } from "@/components/chat";
import { openReport } from "@/components/report";
import { RichText } from "@/components/rich-text";
import { InputBar } from "@/components/keyboard-bar";
import { useMentions } from "@/components/mention-hooks";
import { MentionList } from "@/components/mention-list";
import { isEditableDoc } from "@/components/mention-text";
import { Symbol } from "@/components/symbol";
import { AgentBadge } from "@/components/ui";
import { fileSource, orpc } from "@/lib/api";
import { QUICK_EMOJI, useChatRefresh, useComposer, useMessageActions } from "@/lib/chat-screens";
import { copyText } from "@/lib/clipboard";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { plainDocText } from "@/lib/plain-doc";
import { useHostColorScheme } from "@/lib/theme";

export { useChatRefresh };
export type { MessageItemProps };

const WHITE = "#FFFFFF";
const AVATAR = 28;
/** A new time header when this long has passed since the message before. */
const TIME_GAP = 15 * 60 * 1000;
const time = (d: Date | string) => new Date(d).getTime();
/** Run a menu action once the menu has closed, so a sheet or alert it opens can present. */
const later = (f: () => void) => () => setTimeout(f, 300);

/** A message's paragraphs as inline text, each mention bold in `mentionColor`. */
function MessageText({ doc, mentionColor }: { doc: { content?: unknown[] }; mentionColor: ColorValue }) {
  const paragraphs = (doc.content ?? []) as RichNode[];
  return (
    <>
      {paragraphs.map((p, i) => (
        <Text key={i}>
          {i > 0 && "\n"}
          {(p.content ?? []).map((n, j) =>
            n.type === "mention" ? (
              <Text key={j} style={{ fontWeight: "600", color: mentionColor }}>
                @{String(n.attrs?.label ?? "")}
              </Text>
            ) : n.type === "hardBreak" ? (
              "\n"
            ) : (
              n.text
            ),
          )}
        </Text>
      ))}
    </>
  );
}

/**
 * One message as an iMessage-style bubble: mine on the right in the tint, others on the left in grey (with avatar and
 * name in groups), a centered time when the conversation resumes, reactions and the thread link under the bubble.
 * Long-press opens the native context menu (回应, 在话题中回复, 编辑, 标为未读, 置顶, 删除, 举报).
 */
export function MessageItem({ message: m, onOpenThread, inThread, previous, group }: MessageItemProps) {
  const c = useColors();
  const me = useQuery(orpc.me.get.queryOptions());
  const { width } = useWindowDimensions();
  const hostScheme = useHostColorScheme();
  const [editing, setEditing] = useState(false);
  const { toggle, confirmRemove, markUnread, togglePin } = useMessageActions(m);
  const mine = m.author.id === me.data?.id;
  const showTime = !previous || time(m.createdAt) - time(previous.createdAt) > TIME_GAP;
  const showName = !!group && !mine && (showTime || previous?.author.id !== m.author.id);
  const showAvatar = !!group && !mine;
  const maxWidth = Math.min(width * 0.72, 520);
  const bodyText = plainDocText(m.body);
  // Text and mentions only: drawn as the bubble's own text (mentions in bold), not as a rich document.
  const plain = isEditableDoc(m.body);
  // Plain text is drawn in the bubble's own colors; richer messages (pictures, links, lists) keep RichText's colors
  // on the grey bubble at a fixed width, so their images have a width to fill.
  const tinted = mine && plain && !m.deleted;
  const bubble = (
    <View
      style={{
        maxWidth,
        width: plain || m.deleted ? undefined : maxWidth,
        paddingHorizontal: 13,
        paddingVertical: 8,
        borderRadius: 19,
        borderCurve: "continuous",
        backgroundColor: tinted ? c.tint : c.secondarySystemFill,
      }}
    >
      {m.deleted ? (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, fontStyle: "italic", color: c.secondaryLabel }}>
          消息已删除
        </Text>
      ) : plain ? (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 22, color: tinted ? WHITE : c.label }}>
          <MessageText doc={m.body} mentionColor={tinted ? WHITE : c.tint} />
        </Text>
      ) : (
        <RichText doc={m.body} selectable={false} />
      )}
    </View>
  );
  const align = mine ? "flex-end" : "flex-start";
  return (
    <View style={{ gap: 3 }}>
      {showTime && (
        <Text dynamicTypeRamp="caption1" style={{ alignSelf: "center", marginTop: 8, marginBottom: 4, fontSize: 12, fontWeight: "500", color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
          {formatChatTime(m.createdAt)}
        </Text>
      )}
      {showName && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: AVATAR + 8 + 12 }}>
          <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, color: c.secondaryLabel }}>
            {m.author.displayName}
          </Text>
          {m.author.kind === "agent" && <AgentBadge />}
        </View>
      )}
      <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: align, gap: 8 }}>
        {showAvatar && <ActorAvatar actor={m.author} size={AVATAR} showLevel={false} />}
        <View style={{ alignItems: align, gap: 4, flexShrink: 1 }}>
          {m.deleted ? (
            bubble
          ) : (
            <Host matchContents colorScheme={hostScheme}>
              <ContextMenu>
                <ContextMenu.Items>
                  <Menu label="回应" systemImage="face.smiling">
                    {QUICK_EMOJI.map((e) => (
                      <NativeButton key={e} label={e} onPress={() => toggle(e)} />
                    ))}
                  </Menu>
                  {!m.deleted && !!bodyText.trim() && <NativeButton label="拷贝" systemImage="doc.on.doc" onPress={() => void copyText(bodyText)} />}
                  {!inThread && onOpenThread && <NativeButton label="在话题中回复" systemImage="arrowshape.turn.up.left" onPress={later(onOpenThread)} />}
                  {m.canEdit && plain && <NativeButton label="编辑" systemImage="pencil" onPress={later(() => setEditing(true))} />}
                  {!inThread && <NativeButton label="标为未读" systemImage="envelope.badge" onPress={() => { haptics.selection(); markUnread(); }} />}
                  {!inThread && <NativeButton label={m.pinnedAt ? "取消置顶" : "置顶"} systemImage={m.pinnedAt ? "pin.slash" : "pin"} onPress={() => { haptics.selection(); togglePin(); }} />}
                  {(m.canDelete || !m.canEdit) && <Divider />}
                  {m.canDelete && <NativeButton label="删除" systemImage="trash" role="destructive" onPress={later(confirmRemove)} />}
                  {!m.canEdit && (
                    <NativeButton label="举报" systemImage="flag" role="destructive" onPress={later(() => openReport({ type: "message", id: m.id, label: `${m.author.displayName} 的消息` }))} />
                  )}
                </ContextMenu.Items>
                <ContextMenu.Trigger>
                  <RNHostView matchContents>{bubble}</RNHostView>
                </ContextMenu.Trigger>
              </ContextMenu>
            </Host>
          )}
          {(!!m.editedAt || !!m.pinnedAt || !!m.viaAgent) && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6 }}>
              {!!m.pinnedAt && <Symbol name="pin.fill" size={10} color={c.tertiaryLabel} />}
              <Text dynamicTypeRamp="caption2" style={{ fontSize: 11, color: c.tertiaryLabel }}>
                {[m.pinnedAt ? "已置顶" : null, m.editedAt ? "已编辑" : null, m.viaAgent ? `由 ${m.viaAgent.displayName} 代发` : null].filter(Boolean).join(" · ")}
              </Text>
            </View>
          )}
          {m.reactions.length > 0 && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: align, gap: 4 }}>
              {m.reactions.map((r) => (
                <Pressable
                  key={r.emoji}
                  accessibilityRole="button"
                  accessibilityLabel={`${r.emoji} ${r.count}`}
                  accessibilityState={{ selected: r.reactedByMe }}
                  onPress={() => toggle(r.emoji)}
                  style={({ pressed }) => ({
                    height: 28,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 9,
                    borderRadius: 14,
                    borderCurve: "continuous",
                    borderWidth: r.reactedByMe ? 1.5 : 0,
                    borderColor: c.tint,
                    backgroundColor: c.tertiarySystemFill,
                    opacity: pressed ? 0.6 : 1,
                  })}
                >
                  <Text style={{ fontSize: 14 }}>{r.emoji}</Text>
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "500", color: r.reactedByMe ? c.tint : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                    {r.count}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
          {!inThread && onOpenThread && m.replyCount > 0 && (
            <Pressable
              accessibilityRole="link"
              onPress={() => { haptics.selection(); onOpenThread(); }}
              hitSlop={{ top: 6, bottom: 6 }}
              style={({ pressed }) => ({ alignSelf: "flex-start", height: 30, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 11, paddingRight: 9, marginTop: 2, borderRadius: 15, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, opacity: pressed ? 0.6 : 1 })}
            >
              <Symbol name="arrowshape.turn.up.left" size={13} weight="semibold" color={c.tint} />
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 14, fontWeight: "600", color: c.tint, fontVariant: ["tabular-nums"] }}>
                {m.replyCount} 条回复{m.lastReplyAt ? ` · ${formatChatTime(m.lastReplyAt)}` : ""}
              </Text>
              <Symbol name="chevron.right" size={10} weight="semibold" color={c.tertiaryLabel} />
            </Pressable>
          )}
        </View>
      </View>
      {editing && <EditMessage message={m} open={editing} onClose={() => setEditing(false)} />}
    </View>
  );
}

/**
 * The iMessage-style bar pinned above the keyboard: a photo button, a capsule multiline field and a round send arrow.
 * It adds the home-indicator inset itself while the keyboard is down (the screen does not pad for it).
 */
export function Composer({ roomId, parentId, placeholder = "发消息" }: { roomId: string; parentId?: string; placeholder?: string }) {
  const c = useColors();
  const { text, onChange, pictures, addPicture, removePicture, uploading, error, send, submit, empty } = useComposer(roomId, parentId);
  const mentions = useMentions(text, onChange);
  const canSend = !empty && !uploading && !send.isPending;
  return (
    <InputBar
      value={text}
      onChangeText={onChange}
      onSend={() => submit(mentions.toDoc)}
      inputProps={mentions.inputProps}
      canSend={canSend}
      sending={send.isPending}
      placeholder={placeholder}
      above={
        <>
          <MentionList mentions={mentions} />
          {pictures.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingLeft: 44 }} keyboardShouldPersistTaps="handled">
            {pictures.map((p) => (
              <Pressable key={p.url} accessibilityRole="button" accessibilityLabel="移除图片" onPress={() => { haptics.selection(); removePicture(p.url); }}>
                <Image source={fileSource(p.url)} style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: c.systemFill }} />
                <View style={{ position: "absolute", top: 4, right: 4 }}>
                  <Symbol name="xmark.circle.fill" size={20} color={c.secondaryLabel} />
                </View>
              </Pressable>
            ))}
          </ScrollView>
          )}
        </>
      }
      leading={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="添加图片"
          disabled={uploading}
          onPress={() => { haptics.selection(); void addPicture(); }}
          style={styles.photo}
        >
          {({ pressed }) => (
            <View style={[styles.photoFill, { backgroundColor: c.tertiarySystemFill, opacity: pressed ? 0.6 : 1 }]}>
              {uploading ? <ActivityIndicator size="small" /> : <Symbol name="photo" size={18} weight="medium" color={c.secondaryLabel} />}
            </View>
          )}
        </Pressable>
      }
      below={
        (error || send.error) && (
          <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 6, fontSize: 13, color: c.destructive }}>
            {error ?? `发送失败：${send.error!.message}`}
          </Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  photo: { width: 36, height: 36 },
  photoFill: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
