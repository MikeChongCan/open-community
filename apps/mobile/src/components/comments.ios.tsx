import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useContext, useRef, useState, type Ref } from "react";
import { Pressable, Text, View, type TextInputInstance, type ViewInstance } from "react-native";
import { COMMENT_SORTS, formatRelative } from "@terminus/client";
import type { Comment } from "@/lib/types";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";
import { AuthorLine } from "@/components/actor";
import { LoadMoreRow } from "@/components/list-footer";
import { useCommentActions, useCommentComposer, useComments, useFindComment, useFirstReply, type AnswerState, type CommentSort, RevealHighlight } from "@/components/comment-hooks";
import { CommentOutbox } from "@/components/comment-outbox";
import { CommentPictureStrip, PhotoButton } from "@/components/comment-pictures";
import { collapseReplies } from "@/components/mention-text";
import { MentionList } from "@/components/mention-list";
import { InputBar } from "@/components/keyboard-bar";
import { MoreMenu } from "@/components/more-menu";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Hairline } from "@/components/community-hub";
import { Symbol } from "@/components/symbol";
import { ActionSheet, Button, Chip, ErrorState, Field, FormSheet, SkeletonRows, type SheetAction } from "@/components/ui";
import { pageError } from "@/lib/screen-state";

export type { AnswerState } from "@/components/comment-hooks";

/** Labels for the sort control (the keys come from COMMENT_SORTS). */
const SORT_LABELS = { oldest: msg`Oldest`, latest: msg`Latest` } as const;

/** Oldest / Latest as filter pills. */
function SortPicker({ value, onChange }: { value: CommentSort; onChange: (v: CommentSort) => void }) {
  const { t } = useLingui();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      {(Object.keys(COMMENT_SORTS) as CommentSort[]).map((k) => (
        <Chip key={k} label={t(SORT_LABELS[k])} selected={value === k} onPress={() => onChange(k)} />
      ))}
    </View>
  );
}

/** A small tappable symbol + label under a comment (Reply, Accept as answer). */
function RowAction({ icon, label, color, onPress, disabled }: { icon: string; label: string; color: ReturnType<typeof useColors>["label"]; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 6, opacity: pressed ? PRESSED_OPACITY : 1 })}
    >
      <Symbol name={icon} size={15} color={color} />
      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "500", color }}>
        {label}
      </Text>
    </Pressable>
  );
}

const REPLY_INDENT = 40;

/** One comment or reply: no box, long-press for its actions, edits in a native sheet. */
function CommentRow({ comment, postId, meId, answer, onReply, highlight, indent = 0 }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState; onReply?: (row: ViewInstance | null) => void; highlight?: boolean; /** A reply sits in from its comment; its highlight still spans the screen. */ indent?: number }) {
  const c = useColors();
  const { t } = useLingui();
  const reveal = useContext(RevealHighlight);
  const row = useRef<ViewInstance | null>(null);
  const startReply = () => onReply?.(row.current);
  const [menu, setMenu] = useState(false);
  const [breakdown, setBreakdown] = useState(false);
  const { actions, copyAction, accepted, canAcceptThis, editing, setEditing, mentions, save, photos: editPhotos, acceptAnswer, clearAnswer } = useCommentActions({ comment, postId, meId, answer });
  if (comment.deleted || !comment.author) {
    return (
      <View style={{ paddingLeft: 20 + indent, paddingRight: 20, paddingVertical: 12 }}>
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontStyle: "italic", color: c.secondaryLabel }}>
          <Trans>Comment deleted</Trans>
        </Text>
      </View>
    );
  }
  const viaAgent = comment.viaAgent?.displayName;
  const meta = [formatRelative(comment.createdAt), comment.editedAt && t({ message: "Edited", context: "message" }), viaAgent && t`via ${viaAgent}`].filter(Boolean).join(" · ");
  const reacted = comment.status === "published" && comment.reactions.some((r) => r.count > 0);
  // What the menu and the long press add to the comment's own actions.
  const extra: SheetAction[] = [
    ...(canAcceptThis ? [{ label: t`Accept as answer`, icon: "checkmark.circle", onPress: acceptAnswer }] : []),
    ...(accepted && answer?.canAccept ? [{ label: t`Unaccept answer`, icon: "xmark.circle", onPress: clearAnswer }] : []),
    ...(reacted ? [{ label: t`See reactions`, icon: "person.2", onPress: () => setBreakdown(true) }] : []),
  ];
  const menuActions = meId ? [copyAction, ...extra, ...actions.slice(1)] : [copyAction];
  const longPress: SheetAction[] = [copyAction, ...(onReply ? [{ label: t({ message: "Reply", context: "verb" }), onPress: startReply }] : []), ...extra, ...(meId ? actions.slice(1) : [])];
  return (
    <Pressable
      ref={(view) => {
        row.current = view;
        if (highlight) reveal?.(view);
      }}
      // Not one accessibility element: Show more, the reactions and Reply inside must be reachable on their own (the long-press menu is the More button for VoiceOver).
      accessible={false}
      delayLongPress={350}
      onLongPress={
        longPress.some((a) => !a.hidden)
          ? () => {
              haptics.light();
              setMenu(true);
            }
          : undefined
      }
      style={{ paddingLeft: 20 + indent, paddingRight: 20, paddingTop: 12, paddingBottom: 4, gap: 6, backgroundColor: highlight ? c.hereBg : undefined }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <AuthorLine author={comment.author} meta={meta} size={32} viaAgent={comment.viaAgent} />
        {(!!meId || !copyAction.hidden) && <MoreMenu actions={menuActions} />}
      </View>
      {comment.status !== "published" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 42 }}>
          <Symbol name={comment.status === "pending" ? "clock" : "exclamationmark.circle"} size={13} color={comment.status === "pending" ? c.secondaryLabel : c.systemRed} />
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: comment.status === "pending" ? c.secondaryLabel : c.systemRed }}>
            {comment.status === "pending" ? t`Awaiting review. Only you can see it for now.` : t`Not approved`}
          </Text>
        </View>
      )}
      <View style={{ paddingLeft: 42 }}>
        <RichText doc={comment.body} collapseLines={6} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginLeft: -6 }}>
          {comment.status === "published" && <ReactionBar subjectType="comment" subjectId={comment.id} reactions={comment.reactions} breakdownOpen={breakdown} onBreakdown={setBreakdown} />}
          {onReply && <RowAction icon="arrowshape.turn.up.left" label={t({ message: "Reply", context: "verb" })} color={c.secondaryLabel} onPress={startReply} />}
          {accepted ? (
            <RowAction icon="checkmark.circle.fill" label={answer?.canAccept ? t`Accepted answer · Undo` : t`Accepted answer`} color={c.systemGreen} disabled={!answer?.canAccept} onPress={clearAnswer} />
          ) : (
            canAcceptThis && answer?.asked && <RowAction icon="checkmark.circle" label={t`Accept as answer`} color={c.secondaryLabel} onPress={acceptAnswer} />
          )}
        </View>
      </View>
      {menu && <ActionSheet open actions={longPress} onClose={() => setMenu(false)} />}
      {editing !== null && (
        <FormSheet open title={t`Edit comment`} submit={{ label: t`Save`, disabled: !save.canSubmit || save.pending || editPhotos.uploading, onPress: save.mutate }} onClose={() => setEditing(null)}>
          <Field accessibilityLabel={t`Edit comment`} multiline autoFocus value={editing} onChangeText={setEditing} error={save.error?.message ?? editPhotos.error ?? undefined} {...mentions.inputProps} />
          <MentionList mentions={mentions} />
          <CommentPictureStrip wrap pictures={editPhotos.pictures} onRemove={editPhotos.remove} />
          <View style={{ flexDirection: "row", minHeight: 44, alignItems: "center" }}>
            <PhotoButton busy={editPhotos.uploading} disabled={!editPhotos.canAdd} onPress={editPhotos.add} />
          </View>
        </FormSheet>
      )}
    </Pressable>
  );
}

/**
 * Comments on iOS: the count and Oldest / Latest (from three comments on), then the threads, a hairline between
 * them and replies indented under their comment. `onReply` hands replying to the screen's comment bar
 * (CommentBar); `onWrite` adds a "Write a comment" row where the bar is not showing.
 */
export function Comments({ postId, disabled, highlightId, answer, onReply, onWrite }: { postId: string; disabled: boolean; highlightId?: string; answer?: AnswerState; onReply: (comment: Comment, row: ViewInstance | null) => void; onWrite?: () => void }) {
  const c = useColors();
  const { t } = useLingui();
  const [opened, setOpened] = useState<string[]>([]);
  const { list, meId, items, topLevel, repliesTo, count, sort, setSort } = useComments(postId);
  useFindComment(list, items, highlightId);
  const reply = (comment: Comment, row: ViewInstance | null) => {
    haptics.selection();
    onReply(comment, row);
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 20 }}>
        <Text accessibilityRole="header" dynamicTypeRamp="title3" style={{ fontSize: 20, fontWeight: "600", color: c.label }}>
          <Trans>Comments</Trans>{count > 0 && <Text style={{ color: c.secondaryLabel, fontWeight: "400", fontVariant: ["tabular-nums"] }}> {count}</Text>}
        </Text>
        {count >= 3 && <SortPicker value={sort} onChange={setSort} />}
      </View>
      {list.isPending && (
        <View style={{ paddingHorizontal: 20 }}>
          <SkeletonRows of={list} count={2} />
        </View>
      )}
      {pageError(list) && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && topLevel.length === 0 && !disabled && (
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, paddingHorizontal: 20 }}>
          <Trans>No comments yet. Be the first to say something.</Trans>
        </Text>
      )}
      {/* No fill of its own: the comments sit on the page, plain or grouped. */}
      {(topLevel.length > 0 || (!disabled && !!onWrite)) && (
        <View>
          {topLevel.map((comment, i) => {
            const { shown, hidden } = collapseReplies(repliesTo(comment.id), opened.includes(comment.id), highlightId);
            return (
              <View key={comment.id}>
                {i > 0 && <Hairline />}
                <CommentRow
                  comment={comment}
                  postId={postId}
                  meId={meId}
                  answer={answer}
                  highlight={highlightId === comment.id}
                  onReply={comment.deleted || disabled ? undefined : (row) => reply(comment, row)}
                />
                {shown.length > 0 && (
                  <View style={{ paddingBottom: 4 }}>
                    {shown.map((r) => (
                      <CommentRow key={r.id} comment={r} postId={postId} meId={meId} highlight={highlightId === r.id} indent={REPLY_INDENT} />
                    ))}
                    {hidden > 0 && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          haptics.selection();
                          setOpened((o) => [...o, comment.id]);
                        }}
                        style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 20 + REPLY_INDENT, paddingRight: 20, opacity: pressed ? PRESSED_OPACITY : 1 })}
                      >
                        <Symbol name="arrow.turn.down.right" size={14} color={c.secondaryLabel} />
                        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>
                          <Plural value={hidden} one="View # more reply" other="View # more replies" />
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            );
          })}
          <LoadMoreRow query={list} label={t`Load more comments`} />
          {!disabled && onWrite && (
            <>
              {topLevel.length > 0 && <Hairline />}
              <Pressable
                accessibilityRole="button"
                onPress={onWrite}
                style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 20, backgroundColor: pressed ? c.surfaceSecondary : undefined })}
              >
                <Symbol name="square.and.pencil" size={18} color={c.tint} />
                <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
                  <Trans>Write a comment</Trans>
                </Text>
              </Pressable>
            </>
          )}
        </View>
      )}
    </View>
  );
}

/**
 * The iMessage-style comment bar pinned to the bottom of the screen, riding on the keyboard: a capsule field that
 * grows to about five lines and a round send arrow. Replying shows who above the field; × goes back to a comment.
 * What was written stays with the post until it is sent.
 */
export function CommentBar({ postId, inputRef, autoFocus, onHeight, onSent }: { postId: string; inputRef?: Ref<TextInputInstance>; autoFocus?: boolean; onHeight: (height: number) => void; onSent?: (commentId: string) => void }) {
  const c = useColors();
  const { t } = useLingui();
  const { text, setText, mentionSuggestions: mentions, photos, ready, canSend, sending, outbox, error: sendError, send, replyTo, setReplyTo } = useCommentComposer(postId, onSent);
  const name = replyTo?.name ?? "";
  return (
    <InputBar
      mode="pinned"
      onHeight={onHeight}
      inputRef={inputRef}
      value={text}
      onChangeText={setText}
      onSend={send}
      inputProps={{ ...mentions.inputProps, autoFocus, editable: ready }}
      leading={<PhotoButton busy={photos.uploading} disabled={!photos.canAdd} onPress={photos.add} />}
      canSend={canSend}
      sending={sending}
      accessibilityLabel={replyTo ? t`Reply to ${name}` : t`Write a comment`}
      placeholder={replyTo ? t`Write a reply…` : t`Write a comment…`}
      above={
        <>
          <CommentOutbox outbox={outbox} />
          <MentionList mentions={mentions} />
          <CommentPictureStrip pictures={photos.pictures} onRemove={photos.remove} inset={44} />
          {photos.error && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 6 }}>
              {photos.error}
            </Text>
          )}
          {replyTo && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6 }}>
              <Symbol name="arrowshape.turn.up.left" size={13} color={c.secondaryLabel} />
              <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ flex: 1, fontSize: 13, color: c.secondaryLabel }}>
                <Trans>Reply to {name}</Trans>
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t`Cancel reply`} hitSlop={12} onPress={() => setReplyTo(null)} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
                <Symbol name="xmark.circle.fill" size={18} color={c.secondaryLabel} />
              </Pressable>
            </View>
          )}
          {sendError && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 6 }}>
              {t`Didn't send: ${sendError}. Your text is still here, so you can try again.`}
            </Text>
          )}
        </>
      }
    />
  );
}

/**
 * Key moment 3 (design v0.4): the first reply on a member's first post. Who replied, and quick responses: a heart,
 * a short thanks, following them.
 */
export function FirstReplyBanner({ postId, commentId, canReply }: { postId: string; commentId: string; canReply: boolean }) {
  const c = useColors();
  const { t } = useLingui();
  const { reply, visible, hearted, followed, thanked, thanking, heart, thank, follow } = useFirstReply(postId, commentId);
  if (!visible || !reply?.author) return null;
  const name = reply.author.displayName;
  return (
    <View accessibilityRole="summary" style={{ gap: 12, padding: 16, borderRadius: RADIUS.container, borderCurve: "continuous", backgroundColor: c.surfaceSecondary }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Symbol name="bubble.left.fill" size={17} color={c.tint} />
        <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
          <Trans>
            <Text style={{ fontWeight: "600" }}>{name}</Text> replied to your first post
          </Trans>
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          small
          variant="secondary"
          icon="heart.fill"
          label={t`Thanks`}
          disabled={hearted}
          onPress={heart}
        />
        {canReply && <Button small variant="secondary" label={thanked ? t`Replied` : t`Reply "Thanks for the welcome!"`} disabled={thanking || thanked} onPress={thank} />}
        {reply.author.kind === "human" && (
          <Button small variant="ghost" label={followed ? t`Following` : t`Follow ${name}`} disabled={followed} onPress={follow} />
        )}
      </View>
    </View>
  );
}
