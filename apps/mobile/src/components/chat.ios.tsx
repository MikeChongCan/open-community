import { Button as NativeButton, ContextMenu, Divider, Menu, RNHostView } from "@expo/ui/swift-ui";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { formatChatTime, type RichNode } from "@terminus/client";
import { useState } from "react";
import { ActivityIndicator, type TextStyle, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { EditMessage } from "@/components/chat-edit";
import type { MessageItemProps } from "@/components/chat";
import { openReport } from "@/components/report";
import { RichText } from "@/components/rich-text";
import { InputBar } from "@/components/keyboard-bar";
import { MentionList } from "@/components/mention-list";
import { isEditableDoc } from "@/components/mention-text";
import { Symbol } from "@/components/symbol";
import { AgentBadge } from "@/components/ui";
import { fileSource, orpc } from "@/lib/api";
import { QUICK_EMOJI, useChatRefresh, useComposer, useReadyToWrite, useMessageActions } from "@/lib/chat-screens";
import { copyText } from "@/lib/clipboard";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { haptics } from "@/lib/haptics";
import { plainDocText } from "@/lib/plain-doc";
import { useHostColorScheme, useTokens } from "@/lib/theme";
import { InlineHost } from "@/components/inline-host";

export { useChatRefresh };
export type { MessageItemProps };

const AVATAR = 28;
/** A new time header when this long has passed since the message before. */
const TIME_GAP = 15 * 60 * 1000;
const time = (d: Date | string) => new Date(d).getTime();
/** Run a menu action once the menu has closed, so a sheet or alert it opens can present. */
const later = (f: () => void) => () => setTimeout(f, 300);

/** A message's paragraphs as inline text, each mention bold in `mentionColor`. */
function MessageText({ doc, mention }: { doc: { content?: unknown[] }; mention: (id: unknown) => TextStyle }) {
  const paragraphs = (doc.content ?? []) as RichNode[];
  return (
    <>
      {paragraphs.map((p, i) => (
        <Text key={i}>
          {i > 0 && "\n"}
          {(p.content ?? []).map((n, j) =>
            n.type === "mention" ? (
              <Text key={j} style={[{ fontWeight: "600" }, mention(n.attrs?.id)]}>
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
 * Long-press opens the native context menu (React, Reply in thread, Edit, Save, Mark as unread, Pin, Delete, Report).
 */
export function MessageItem({ message: m, onOpenThread, inThread, previous, group }: MessageItemProps) {
  const c = useColors();
  const { t } = useLingui();
  const me = useQuery(orpc.me.get.queryOptions());
  const { width } = useWindowDimensions();
  const hostScheme = useHostColorScheme();
  const [editing, setEditing] = useState(false);
  const { toggle, confirmRemove, markUnread, togglePin, saved, toggleSaved } = useMessageActions(m);
  const mine = m.author.id === me.data?.id;
  const showTime = !previous || time(m.createdAt) - time(previous.createdAt) > TIME_GAP;
  const showName = !!group && !mine && (showTime || previous?.author.id !== m.author.id);
  const showAvatar = !!group && !mine;
  const maxWidth = Math.min(width * 0.72, 520);
  const bodyText = plainDocText(m.body);
  const author = m.author.displayName;
  const viaAgent = m.viaAgent?.displayName;
  const replyCount = m.replyCount;
  const lastReply = m.lastReplyAt ? formatChatTime(m.lastReplyAt) : null;
  // Text and mentions only: drawn as the bubble's own text (mentions in bold), not as a rich document.
  const plain = isEditableDoc(m.body);
  // Plain text is drawn in the bubble's own colors; richer messages (pictures, links, lists) keep RichText's colors
  // on the grey bubble at a fixed width, so their images have a width to fill.
  const tinted = mine && plain && !m.deleted;
  // A mention is ink (the bubble's own colour); a mention of me is waiting for me, so it takes the accent fill.
  const tokens = useTokens();
  const mention = (id: unknown): TextStyle => (tinted ? { color: c.onPrimary } : id === me.data?.id ? { color: tokens.accentForeground, backgroundColor: tokens.accent } : { color: c.label });
  const bubble = (
    <View
      style={{
        maxWidth,
        width: plain || m.deleted ? undefined : maxWidth,
        paddingHorizontal: 13,
        paddingVertical: 8,
        borderRadius: RADIUS.sheet,
        borderCurve: "continuous",
        backgroundColor: tinted ? c.tint : c.secondarySystemFill,
      }}
    >
      {m.deleted ? (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, fontStyle: "italic", color: c.secondaryLabel }}>
          <Trans>Message deleted</Trans>
        </Text>
      ) : plain ? (
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 22, color: tinted ? c.onPrimary : c.label }}>
          <MessageText doc={m.body} mention={mention} />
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
        <Text dynamicTypeRamp="footnote" style={{ alignSelf: "center", marginTop: 8, marginBottom: 4, fontSize: 13, fontWeight: "500", color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
          {formatChatTime(m.createdAt)}
        </Text>
      )}
      {showName && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginLeft: AVATAR + 8 + 12 }}>
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
            {m.author.displayName}
          </Text>
          {m.author.kind === "agent" && <AgentBadge />}
        </View>
      )}
      <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: align, gap: 8 }}>
        {showAvatar && <ActorAvatar actor={m.author} size={AVATAR} viaAgent={m.viaAgent} />}
        <View style={{ alignItems: align, gap: 4, flexShrink: 1 }}>
          {m.deleted ? (
            bubble
          ) : (
            <InlineHost matchContents colorScheme={hostScheme}>
              <ContextMenu>
                <ContextMenu.Items>
                  <Menu label={t`React`} systemImage="face.smiling">
                    {QUICK_EMOJI.map((e) => (
                      <NativeButton key={e} label={e} onPress={() => toggle(e)} />
                    ))}
                  </Menu>
                  {!m.deleted && !!bodyText.trim() && <NativeButton label={t`Copy`} systemImage="doc.on.doc" onPress={() => void copyText(bodyText)} />}
                  {!inThread && onOpenThread && <NativeButton label={t`Reply in thread`} systemImage="arrowshape.turn.up.left" onPress={later(onOpenThread)} />}
                  {m.canEdit && plain && <NativeButton label={t`Edit`} systemImage="pencil" onPress={later(() => setEditing(true))} />}
                  <NativeButton label={saved ? t`Unsave` : t({ message: "Save", context: "bookmark" })} systemImage={saved ? "bookmark.slash" : "bookmark"} onPress={toggleSaved} />
                  {!inThread && <NativeButton label={t`Mark as unread`} systemImage="envelope.badge" onPress={() => { haptics.selection(); markUnread(); }} />}
                  {!inThread && <NativeButton label={m.pinnedAt ? t`Unpin` : t`Pin`} systemImage={m.pinnedAt ? "pin.slash" : "pin"} onPress={() => { haptics.selection(); togglePin(); }} />}
                  {(m.canDelete || !m.canEdit) && <Divider />}
                  {m.canDelete && <NativeButton label={t`Delete`} systemImage="trash" role="destructive" onPress={later(confirmRemove)} />}
                  {!m.canEdit && (
                    <NativeButton label={t`Report`} systemImage="flag" role="destructive" onPress={later(() => openReport({ type: "message", id: m.id, label: t`Message from ${author}` }))} />
                  )}
                </ContextMenu.Items>
                <ContextMenu.Trigger>
                  <RNHostView matchContents>{bubble}</RNHostView>
                </ContextMenu.Trigger>
              </ContextMenu>
            </InlineHost>
          )}
          {(!!m.editedAt || !!m.pinnedAt || !!m.viaAgent || (saved && !m.deleted)) && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6 }}>
              {!!m.pinnedAt && <Symbol name="pin.fill" size={10} color={c.tertiaryLabel} />}
              {saved && !m.deleted && <Symbol name="bookmark.fill" size={10} color={c.tint} />}
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                {[m.pinnedAt ? t`Pinned` : null, saved && !m.deleted ? t`Saved` : null, m.editedAt ? t({ message: "Edited", context: "message" }) : null, viaAgent ? t`via ${viaAgent}` : null].filter(Boolean).join(" · ")}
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
                    borderRadius: RADIUS.full,
                    borderCurve: "continuous",
                    backgroundColor: r.reactedByMe ? tokens.accent : c.tertiarySystemFill,
                    opacity: pressed ? PRESSED_OPACITY : 1,
                  })}
                >
                  <Text style={{ fontSize: 15 }}>{r.emoji}</Text>
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "500", color: r.reactedByMe ? tokens.accentForeground : c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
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
              style={({ pressed }) => ({ alignSelf: "flex-start", height: 30, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 11, paddingRight: 9, marginTop: 2, borderRadius: RADIUS.full, borderCurve: "continuous", backgroundColor: c.tertiarySystemFill, opacity: pressed ? PRESSED_OPACITY : 1 })}
            >
              <Symbol name="arrowshape.turn.up.left" size={13} weight="semibold" color={c.secondaryLabel} />
              <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.label, fontVariant: ["tabular-nums"] }}>
                {plural(replyCount, { one: "# reply", other: "# replies" })}
                {lastReply ? ` · ${lastReply}` : ""}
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
export function Composer({ roomId, parentId, placeholder: placeholderProp, empty = false }: { roomId: string; parentId?: string; placeholder?: string; empty?: boolean }) {
  const input = useReadyToWrite(empty);
  const c = useColors();
  const { t } = useLingui();
  const placeholder = placeholderProp ?? t`Send a message`;
  const { ready, text, onChange, mentions, pictures, addPicture, removePicture, uploading, error, submit, canSend } = useComposer(roomId, parentId);
  return (
    <InputBar
      inputRef={input}
      value={text}
      onChangeText={onChange}
      onSend={submit}
      inputProps={{ ...mentions.inputProps, editable: ready }}
      canSend={canSend}
      placeholder={placeholder}
      above={
        <>
          <MentionList mentions={mentions} />
          {pictures.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingLeft: 52 }} keyboardShouldPersistTaps="handled">
            {pictures.map((p) => (
              <Pressable key={p.url} accessibilityRole="button" accessibilityLabel={t`Remove picture`} onPress={() => { haptics.selection(); removePicture(p.url); }}>
                <Image source={fileSource(p.url)} style={{ width: 64, height: 64, borderRadius: RADIUS.container, backgroundColor: c.systemFill }} />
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
          accessibilityLabel={t`Add picture`}
          disabled={uploading}
          onPress={() => { haptics.selection(); void addPicture(); }}
          style={styles.photo}
        >
          {({ pressed }) => (
            <View style={[styles.photoFill, { backgroundColor: c.tertiarySystemFill, opacity: pressed ? PRESSED_OPACITY : 1 }]}>
              {uploading ? <ActivityIndicator size="small" /> : <Symbol name="photo" size={18} weight="medium" color={c.secondaryLabel} />}
            </View>
          )}
        </Pressable>
      }
      below={
        error && (
          <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 6, fontSize: 13, color: c.destructive }}>
            {error}
          </Text>
        )
      }
    />
  );
}

const styles = StyleSheet.create({
  photo: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  photoFill: { width: 36, height: 36, borderRadius: RADIUS.full, alignItems: "center", justifyContent: "center" },
});
