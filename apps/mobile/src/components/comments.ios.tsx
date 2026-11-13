import { useContext, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { COMMENT_SORTS, formatRelative } from "@terminus/client";
import type { Comment } from "@/lib/types";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { AuthorLine } from "@/components/actor";
import { LoadMoreRow } from "@/components/list-footer";
import { useCommentActions, useCommentPictures, useComments, useCreateComment, useFirstReply, type AnswerState, type CommentSort, RevealHighlight } from "@/components/comment-hooks";
import { CommentPictureStrip, PhotoButton } from "@/components/comment-pictures";
import { collapseReplies } from "@/components/mention-text";
import { useMentions } from "@/components/mention-hooks";
import { MentionList } from "@/components/mention-list";
import { InputBar } from "@/components/keyboard-bar";
import { MoreMenu } from "@/components/more-menu";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Segmented } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { ActionSheet, Button, ErrorState, Field, FormSheet, SkeletonRows, type SheetAction } from "@/components/ui";

export type { AnswerState } from "@/components/comment-hooks";

/** 最早 / 最新 as the system segmented control. */
function SortPicker({ value, onChange }: { value: CommentSort; onChange: (v: CommentSort) => void }) {
  return <Segmented label="排序" style={{ width: 150 }} options={Object.entries(COMMENT_SORTS) as [CommentSort, string][]} value={value} onChange={onChange} />;
}

/** A small tappable symbol + label under a comment (回复, 采纳为答案). */
function RowAction({ icon, label, color, onPress, disabled }: { icon: string; label: string; color: ReturnType<typeof useColors>["label"]; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 6, opacity: pressed ? 0.5 : 1 })}
    >
      <Symbol name={icon} size={15} color={color} />
      <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "500", color }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** One comment or reply: no box, long-press for its actions, edits in a native sheet. */
function CommentRow({ comment, postId, meId, answer, onReply, highlight }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState; onReply?: () => void; highlight?: boolean }) {
  const c = useColors();
  const reveal = useContext(RevealHighlight);
  const [menu, setMenu] = useState(false);
  const { actions, copyAction, accepted, canAcceptThis, editing, setEditing, mentions, save, photos: editPhotos, acceptAnswer, clearAnswer } = useCommentActions({ comment, postId, meId, answer });
  if (comment.deleted || !comment.author) {
    return (
      <View style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontStyle: "italic", color: c.tertiaryLabel }}>
          该评论已删除
        </Text>
      </View>
    );
  }
  const meta = [formatRelative(comment.createdAt), comment.editedAt && "已编辑", comment.viaAgent && `经由 ${comment.viaAgent.displayName} 代发`].filter(Boolean).join(" · ");
  const longPress: SheetAction[] = [
    copyAction,
    ...(onReply ? [{ label: "回复", onPress: onReply }] : []),
    ...(canAcceptThis ? [{ label: "采纳为答案", onPress: acceptAnswer }] : []),
    ...(accepted && answer?.canAccept ? [{ label: "取消采纳", onPress: clearAnswer }] : []),
    ...(meId ? actions.slice(1) : []),
  ];
  return (
    <Pressable
      ref={highlight ? reveal : undefined}
      // Not one accessibility element: 展开, the reactions and 回复 inside must be reachable on their own (the long-press menu is the 更多 button for VoiceOver).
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
      style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4, gap: 6, backgroundColor: highlight ? c.tertiarySystemFill : undefined }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <AuthorLine author={comment.author} meta={meta} size={32} />
        {(!!meId || !copyAction.hidden) && <MoreMenu actions={meId ? actions : [copyAction]} />}
      </View>
      {comment.status !== "published" && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 42 }}>
          <Symbol name={comment.status === "pending" ? "clock" : "exclamationmark.circle"} size={13} color={comment.status === "pending" ? c.secondaryLabel : c.systemRed} />
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: comment.status === "pending" ? c.secondaryLabel : c.systemRed }}>
            {comment.status === "pending" ? "等待审核，暂时只有你能看到" : "未通过审核"}
          </Text>
        </View>
      )}
      <View style={{ paddingLeft: 42 }}>
        <RichText doc={comment.body} collapseLines={6} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginLeft: -6 }}>
          {comment.status === "published" && <ReactionBar subjectType="comment" subjectId={comment.id} reactions={comment.reactions} />}
          {onReply && <RowAction icon="arrowshape.turn.up.left" label="回复" color={c.secondaryLabel} onPress={onReply} />}
          {accepted ? (
            <RowAction icon="checkmark.circle.fill" label={answer?.canAccept ? "已采纳为答案 · 取消" : "已采纳为答案"} color={c.systemGreen} disabled={!answer?.canAccept} onPress={clearAnswer} />
          ) : (
            canAcceptThis && <RowAction icon="checkmark.circle" label="采纳为答案" color={c.secondaryLabel} onPress={acceptAnswer} />
          )}
        </View>
      </View>
      {menu && <ActionSheet open actions={longPress} onClose={() => setMenu(false)} />}
      {editing !== null && (
        <FormSheet open title="编辑评论" submit={{ label: "保存", disabled: !save.canSubmit || save.pending || editPhotos.uploading, onPress: save.mutate }} onClose={() => setEditing(null)}>
          <Field accessibilityLabel="编辑评论" multiline autoFocus value={editing} onChangeText={setEditing} error={save.error?.message ?? editPhotos.error ?? undefined} {...mentions.inputProps} />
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

/** The fallback composer where the screen has no comment bar (lesson discussions, events): a native sheet. */
function CommentSheet({ postId, open, onClose }: { postId: string; open: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const mentions = useMentions(text, setText);
  const photos = useCommentPictures(postId);
  const create = useCreateComment(postId);
  return (
    <FormSheet
      open={open}
      title="写评论"
      submit={{
        label: "发送",
        disabled: (!text.trim() && photos.pictures.length === 0) || photos.uploading || create.pending,
        onPress: () => {
          haptics.light();
          create.send(text, null, {
            mentions,
            pictures: photos.pictures,
            onSent: () => {
              setText("");
              photos.clear();
              onClose();
            },
          });
        },
      }}
      onClose={onClose}
    >
      <Field accessibilityLabel="写评论" multiline autoFocus placeholder="写评论……" value={text} onChangeText={setText} {...mentions.inputProps} error={photos.error ?? (create.error ? `没有发出去：${create.error.message}（文字还在，可以重发）` : null)} />
      <MentionList mentions={mentions} />
      <CommentPictureStrip pictures={photos.pictures} onRemove={photos.remove} />
      <Button small variant="secondary" icon="photo" label={photos.uploading ? "上传中…" : "添加图片"} disabled={photos.uploading || !photos.canAdd} onPress={photos.add} />
    </FormSheet>
  );
}

/**
 * Comments on iOS: the count and a segmented 最早 / 最新, then one inset group with a hairline between threads and
 * replies indented under their comment. `onReply` hands replying to the screen's comment bar (CommentBar); without
 * it a 写评论 row opens a sheet.
 */
export function Comments({ postId, disabled, highlightId, answer, onReply }: { postId: string; disabled: boolean; highlightId?: string; answer?: AnswerState; onReply?: (comment: Comment) => void }) {
  const c = useColors();
  const [composing, setComposing] = useState(false);
  const [opened, setOpened] = useState<string[]>([]);
  const { list, meId, topLevel, repliesTo, count, sort, setSort } = useComments(postId);
  const reply = (comment: Comment) => {
    haptics.selection();
    if (onReply) onReply(comment);
  };
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 4 }}>
        <Text accessibilityRole="header" dynamicTypeRamp="title3" style={{ fontSize: 20, fontWeight: "600", color: c.label }}>
          评论{count > 0 && <Text style={{ color: c.secondaryLabel, fontWeight: "400", fontVariant: ["tabular-nums"] }}> {count}</Text>}
        </Text>
        <SortPicker value={sort} onChange={setSort} />
      </View>
      {list.isPending && <SkeletonRows count={2} />}
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && topLevel.length === 0 && !disabled && (
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, paddingHorizontal: 4 }}>
          还没有评论，来说第一句吧。
        </Text>
      )}
      {(topLevel.length > 0 || (!disabled && !onReply)) && (
        <View style={{ borderRadius: 12, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemGroupedBackground }}>
          {topLevel.map((comment, i) => {
            const { shown, hidden } = collapseReplies(repliesTo(comment.id), opened.includes(comment.id), highlightId);
            return (
              <View key={comment.id}>
                {i > 0 && <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
                <CommentRow
                  comment={comment}
                  postId={postId}
                  meId={meId}
                  answer={answer}
                  highlight={highlightId === comment.id}
                  onReply={comment.deleted || disabled || !onReply ? undefined : () => reply(comment)}
                />
                {shown.length > 0 && (
                  <View style={{ paddingLeft: 42, paddingBottom: 4 }}>
                    {shown.map((r) => (
                      <CommentRow key={r.id} comment={r} postId={postId} meId={meId} highlight={highlightId === r.id} />
                    ))}
                    {hidden > 0 && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          haptics.selection();
                          setOpened((o) => [...o, comment.id]);
                        }}
                        style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 16, opacity: pressed ? 0.5 : 1 })}
                      >
                        <Symbol name="arrow.turn.down.right" size={14} color={c.tint} />
                        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "500", color: c.tint }}>
                          查看另外 {hidden} 条回复
                        </Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            );
          })}
          <LoadMoreRow query={list} label="加载更多评论" />
          {!disabled && !onReply && (
            <>
              {topLevel.length > 0 && <View style={{ marginLeft: 16, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
              <Pressable
                accessibilityRole="button"
                onPress={() => setComposing(true)}
                style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, backgroundColor: pressed ? c.systemFill : undefined })}
              >
                <Symbol name="square.and.pencil" size={18} color={c.tint} />
                <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
                  写评论
                </Text>
              </Pressable>
            </>
          )}
        </View>
      )}
      {!onReply && <CommentSheet postId={postId} open={composing} onClose={() => setComposing(false)} />}
    </View>
  );
}

/**
 * The iMessage-style comment bar pinned to the bottom of the post, riding on the keyboard: a capsule field that
 * grows to about five lines and a round send arrow. Replying shows who above the field; × goes back to a comment.
 * A failed send keeps the text.
 */
export function CommentBar({ postId, replyTo, onCancelReply, onHeight }: { postId: string; replyTo: Comment | null; onCancelReply: () => void; onHeight: (height: number) => void }) {
  const c = useColors();
  const [text, setText] = useState("");
  const input = useRef<TextInput>(null);
  const mentions = useMentions(text, setText);
  const photos = useCommentPictures(postId);
  const create = useCreateComment(postId);
  useEffect(() => {
    if (replyTo) input.current?.focus();
  }, [replyTo]);
  const canSend = (!!text.trim() || photos.pictures.length > 0) && !photos.uploading && !create.pending;
  const send = () => {
    if (!canSend) return;
    haptics.light();
    create.send(text, replyTo, {
      mentions,
      pictures: photos.pictures,
      onSent: () => {
        setText("");
        mentions.reset();
        photos.clear();
        onCancelReply();
        haptics.success();
      },
    });
  };
  const name = replyTo?.author?.displayName ?? "评论";
  return (
    <InputBar
      mode="pinned"
      onHeight={onHeight}
      inputRef={input}
      value={text}
      onChangeText={setText}
      onSend={send}
      inputProps={mentions.inputProps}
      leading={<PhotoButton busy={photos.uploading} disabled={!photos.canAdd} onPress={photos.add} />}
      canSend={canSend}
      sending={create.pending}
      accessibilityLabel={replyTo ? `回复 ${name}` : "写评论"}
      placeholder={replyTo ? `回复 ${name}` : "写评论…"}
      above={
        <>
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
                回复 {name}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="取消回复" hitSlop={10} onPress={onCancelReply}>
                <Symbol name="xmark.circle.fill" size={18} color={c.tertiaryLabel} />
              </Pressable>
            </View>
          )}
          {create.error && (
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 6 }}>
              没有发出去：{create.error.message}（文字还在，可以重发）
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
export function FirstReplyBanner({ postId, commentId }: { postId: string; commentId: string }) {
  const c = useColors();
  const { reply, visible, done, act } = useFirstReply(postId, commentId);
  if (!visible || !reply?.author) return null;
  return (
    <View accessibilityRole="summary" style={{ gap: 12, padding: 16, borderRadius: 12, borderCurve: "continuous", backgroundColor: c.secondarySystemGroupedBackground }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Symbol name="bubble.left.fill" size={17} color={c.tint} />
        <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
          <Text style={{ fontWeight: "600" }}>{reply.author.displayName}</Text> 回复了你的第一篇帖子
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          small
          variant="secondary"
          icon="heart.fill"
          label="谢谢"
          disabled={act.isPending || done.includes("heart")}
          onPress={() => {
            haptics.light();
            act.mutate("heart");
          }}
        />
        <Button small variant="secondary" label={done.includes("thanks") ? "已回复" : "回复「谢谢欢迎！」"} disabled={act.isPending || done.includes("thanks")} onPress={() => act.mutate("thanks")} />
        {reply.author.kind === "human" && (
          <Button small variant="ghost" label={done.includes("follow") ? "已关注" : `关注${reply.author.displayName}`} disabled={act.isPending || done.includes("follow")} onPress={() => act.mutate("follow")} />
        )}
      </View>
      {act.error && (
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed }}>
          {act.error.message}
        </Text>
      )}
    </View>
  );
}
