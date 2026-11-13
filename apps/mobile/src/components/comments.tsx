import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { COMMENT_SORTS, formatRelative } from "@terminus/client";
import type { Comment } from "@/lib/types";
import { useColors } from "@/lib/colors";
import { AuthorLine } from "@/components/actor";
import { LoadMoreRow } from "@/components/list-footer";
import { useCommentActions, useCommentPictures, useComments, useCreateComment, useFirstReply, type AnswerState, RevealHighlight } from "@/components/comment-hooks";
import { CommentPictureStrip } from "@/components/comment-pictures";
import { useMentions } from "@/components/mention-hooks";
import { MentionList } from "@/components/mention-list";
import { collapseReplies } from "@/components/mention-text";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { Button, Chip, ErrorState, FormSheet, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";

export type { AnswerState } from "@/components/comment-hooks";

/**
 * The comment bar pinned above the keyboard: iOS only (comments.ios.tsx). Android and the web write comments in the
 * sheet below.
 */
export const CommentBar: null | ((props: { postId: string; replyTo: Comment | null; onCancelReply: () => void; onHeight: (height: number) => void }) => ReactNode) = null;

/**
 * The comment box, in a sheet over the post: plain text (the phone writes no formatting), sent as a document. A
 * failed send, or closing the sheet, keeps the text.
 */
function CommentSheet({ postId, replyTo, open, onClose }: { postId: string; replyTo: Comment | null; open: boolean; onClose: () => void }) {
  const [text, setText] = useState("");
  const mentions = useMentions(text, setText);
  const photos = useCommentPictures(postId);
  const create = useCreateComment(postId);
  // autoFocus runs while the modal window is still opening, so Android focuses the field but never raises the keyboard:
  // focus again once the sheet is up.
  const field = useRef<TextInput>(null);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => field.current?.focus(), 300);
    return () => clearTimeout(t);
  }, [open]);
  return (
    <FormSheet
      open={open}
      title={replyTo ? `回复 ${replyTo.author?.displayName ?? "评论"}` : "写评论"}
      submit={{
        label: "发送",
        disabled: (!text.trim() && photos.pictures.length === 0) || photos.uploading || create.pending,
        onPress: () =>
          create.send(text, replyTo, {
            mentions,
            pictures: photos.pictures,
            onSent: () => {
              setText("");
              photos.clear();
              onClose();
            },
          }),
      }}
      onClose={onClose}
    >
      <TextInput
        ref={field}
        accessibilityLabel={replyTo ? "回复" : "写评论"}
        className="max-h-60 min-h-24 rounded-xl border border-input bg-background px-3 py-2.5 text-body text-foreground"
        style={{ textAlignVertical: "top" }}
        multiline
        placeholder={replyTo ? "回复……" : "写评论……"}
        placeholderTextColor="#8f8a80"
        value={text}
        onChangeText={setText}
        {...mentions.inputProps}
      />
      <MentionList mentions={mentions} />
      <CommentPictureStrip pictures={photos.pictures} onRemove={photos.remove} />
      <View className="flex-row">
        <Button small variant="outline" icon="photo" label={photos.uploading ? "上传中…" : "添加图片"} disabled={photos.uploading || !photos.canAdd} onPress={photos.add} />
      </View>
      {photos.error && <Text className="text-sm text-destructive">{photos.error}</Text>}
      {create.error && <Text className="text-sm text-destructive">没有发出去：{create.error.message}（文字还在，可以重发）</Text>}
    </FormSheet>
  );
}

function CommentBody({ comment, postId, meId, answer, onReply, highlight }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState; onReply?: () => void; highlight?: boolean }) {
  const c = useColors();
  const reveal = useContext(RevealHighlight);
  const { actions, copyAction, accepted, canAcceptThis, editing, setEditing, mentions, save, acceptAnswer, clearAnswer } = useCommentActions({ comment, postId, meId, answer });
  if (comment.deleted || !comment.author) {
    return (
      <View className="rounded-lg bg-muted px-3 py-2">
        <Text className="text-sm text-muted-foreground">该评论已删除</Text>
      </View>
    );
  }
  const meta = [formatRelative(comment.createdAt), comment.editedAt && "已编辑", comment.viaAgent && `经由 ${comment.viaAgent.displayName} 代发`].filter(Boolean).join(" · ");
  return (
    <View ref={highlight ? reveal : undefined} className={`gap-1.5 ${highlight ? "-mx-2 rounded-xl bg-accent/50 px-2 py-2" : ""}`}>
      <View className="flex-row items-start gap-2">
        <AuthorLine author={comment.author} meta={meta} size={32} />
        {(!!meId || !copyAction.hidden) && <MoreMenu actions={meId ? actions : [copyAction]} />}
      </View>
      {comment.status !== "published" && (
        <Text className={`self-start rounded-sm px-1.5 py-0.5 text-xs font-medium ${comment.status === "pending" ? "bg-muted text-muted-foreground" : "bg-destructive/10 text-destructive"}`}>
          {comment.status === "pending" ? "等待审核，暂时只有你能看到" : "未通过审核"}
        </Text>
      )}
      <View className="pl-[42px]">
        {editing !== null ? (
          <View className="gap-2">
            <TextInput
              accessibilityLabel="编辑评论"
              className="min-h-20 rounded-xl border border-input bg-background px-3 py-2.5 text-body text-foreground"
              multiline
              autoFocus
              value={editing}
              onChangeText={setEditing}
              style={{ textAlignVertical: "top" }}
              {...mentions.inputProps}
            />
            <MentionList mentions={mentions} />
            {save.error && <Text className="text-sm text-destructive">{save.error.message}</Text>}
            <View className="flex-row justify-end gap-2">
              <Button small variant="ghost" label="取消" onPress={() => setEditing(null)} />
              <Button small label="保存" disabled={!editing.trim() || save.pending} onPress={save.mutate} />
            </View>
          </View>
        ) : (
          <>
            <RichText doc={comment.body} collapseLines={6} />
            <View className="mt-1.5 flex-row flex-wrap items-center gap-x-2 gap-y-1">
              {comment.status === "published" && <ReactionBar subjectType="comment" subjectId={comment.id} reactions={comment.reactions} />}
              {onReply && (
                <Pressable accessibilityRole="button" onPress={onReply} className="h-8 justify-center px-2">
                  <Text className="text-meta text-muted-foreground">回复</Text>
                </Pressable>
              )}
              {accepted ? (
                <Pressable disabled={!answer?.canAccept} onPress={clearAnswer} className="h-8 flex-row items-center gap-1 px-1">
                  <Symbol name="checkmark.circle.fill" size={14} color={c.systemGreen} />
                  <Text className="text-xs font-medium text-success">已采纳为答案{answer?.canAccept ? " · 取消" : ""}</Text>
                </Pressable>
              ) : (
                canAcceptThis && (
                  <Pressable accessibilityRole="button" onPress={acceptAnswer} className="h-8 justify-center px-1">
                    <Text className="text-meta text-muted-foreground">采纳为答案</Text>
                  </Pressable>
                )
              )}
            </View>
          </>
        )}
      </View>
    </View>
  );
}

/**
 * Comments, oldest or latest first, with one level of replies. Closed: no form (the screen says why). `onReply`
 * hands replying to the screen's comment bar (iOS); without it the comment sheet opens here.
 */
export function Comments({ postId, disabled, highlightId, answer, onReply }: { postId: string; disabled: boolean; highlightId?: string; answer?: AnswerState; onReply?: (comment: Comment) => void }) {
  // The comment sheet: open, and the comment it answers (null: a new comment).
  const [composing, setComposing] = useState<{ replyTo: Comment | null } | null>(null);
  const [opened, setOpened] = useState<string[]>([]);
  const { list, meId, topLevel, repliesTo, count, sort, setSort } = useComments(postId);
  return (
    <View className="gap-5">
      <View className="flex-row items-center justify-between">
        <Text className="text-h2 font-semibold text-foreground">
          评论 {count > 0 && <Text className="text-muted-foreground">{count}</Text>}
        </Text>
        <View className="flex-row gap-1.5">
          {(Object.keys(COMMENT_SORTS) as (keyof typeof COMMENT_SORTS)[]).map((v) => (
            <Chip key={v} label={COMMENT_SORTS[v]} selected={sort === v} onPress={() => setSort(v)} />
          ))}
        </View>
      </View>
      {list.isPending && <SkeletonRows count={2} />}
      {list.error && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && topLevel.length === 0 && !disabled && <Text className="text-sm text-muted-foreground">还没有评论，来说第一句吧。</Text>}
      {topLevel.map((c) => {
        const { shown, hidden } = collapseReplies(repliesTo(c.id), opened.includes(c.id), highlightId);
        return (
          <View key={c.id} className="gap-2">
            <CommentBody
              comment={c}
              postId={postId}
              meId={meId}
              answer={answer}
              highlight={highlightId === c.id}
              onReply={c.deleted || disabled ? undefined : () => (onReply ? onReply(c) : setComposing({ replyTo: c }))}
            />
            {shown.length > 0 && (
              <View className="ml-[42px] gap-3 border-l border-border pl-3">
                {shown.map((r) => (
                  <CommentBody key={r.id} comment={r} postId={postId} meId={meId} highlight={highlightId === r.id} />
                ))}
                {hidden > 0 && (
                  <Pressable accessibilityRole="button" android_ripple={{ borderless: false }} onPress={() => setOpened((o) => [...o, c.id])} className="min-h-10 justify-center self-start rounded-full px-3">
                    <Text className="text-sm font-medium text-accent-foreground">查看另外 {hidden} 条回复</Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        );
      })}
      <LoadMoreRow query={list} label="加载更多评论" />
      {!disabled && !onReply && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="写评论"
          onPress={() => setComposing({ replyTo: null })}
          className="min-h-11 justify-center rounded-xl border border-input px-3 active:bg-muted"
        >
          <Text className="text-body text-muted-foreground">写评论……</Text>
        </Pressable>
      )}
      <CommentSheet postId={postId} replyTo={composing?.replyTo ?? null} open={!!composing} onClose={() => setComposing(null)} />
    </View>
  );
}

/**
 * Key moment 3 (design v0.4): the first reply on a member's first post. Who replied, and quick responses: a heart,
 * a short thanks, following them.
 */
export function FirstReplyBanner({ postId, commentId }: { postId: string; commentId: string }) {
  const { reply, visible, done, act } = useFirstReply(postId, commentId);
  if (!visible || !reply?.author) return null;
  return (
    <View accessibilityRole="summary" className="gap-2 rounded-2xl border border-accent bg-accent/40 p-4">
      <Text className="text-sm text-foreground">
        <Text className="font-medium">{reply.author.displayName}</Text> 回复了你的第一篇帖子
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button small variant="outline" icon="heart.fill" label="谢谢" disabled={act.isPending || done.includes("heart")} onPress={() => act.mutate("heart")} />
        <Button small variant="outline" label={done.includes("thanks") ? "已回复" : "回复「谢谢欢迎！」"} disabled={act.isPending || done.includes("thanks")} onPress={() => act.mutate("thanks")} />
        {reply.author.kind === "human" && (
          <Button small variant="ghost" label={done.includes("follow") ? "已关注" : `关注${reply.author.displayName}`} disabled={act.isPending || done.includes("follow")} onPress={() => act.mutate("follow")} />
        )}
      </View>
      {act.error && <Text className="text-sm text-destructive">{act.error.message}</Text>}
    </View>
  );
}
