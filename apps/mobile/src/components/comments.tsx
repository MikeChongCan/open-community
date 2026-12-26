import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useContext, useRef, useState, type Ref } from "react";
import { Pressable, Text, TextInput, View, type TextInputInstance, type ViewInstance } from "react-native";
import { COMMENT_SORTS, formatRelative } from "@terminus/client";
import type { Comment } from "@/lib/types";
import { useColors } from "@/lib/colors";
import { RADIUS, RIPPLE } from "@/lib/style";
import { AuthorLine } from "@/components/actor";
import { LoadMoreRow } from "@/components/list-footer";
import { useCommentActions, useCommentComposer, useComments, useFindComment, useFirstReply, type AnswerState, RevealHighlight } from "@/components/comment-hooks";
import { CommentOutbox } from "@/components/comment-outbox";
import { CommentPictureStrip, PhotoButton } from "@/components/comment-pictures";
import { Hairline, MIN_TARGET } from "@/components/community-hub";
import { InputBar } from "@/components/keyboard-bar";
import { MentionList } from "@/components/mention-list";
import { collapseReplies } from "@/components/mention-text";
import { ReactionBar } from "@/components/reactions";
import { RichText } from "@/components/rich-text";
import { Symbol } from "@/components/symbol";
import { Badge, Button, Chip, ErrorState, SkeletonRows } from "@/components/ui";
import { MoreMenu } from "@/components/more-menu";
import { pageError } from "@/lib/screen-state";

export type { AnswerState } from "@/components/comment-hooks";

/** Labels for the comment sort chips (the keys come from COMMENT_SORTS). */
const SORT_LABELS = { oldest: msg`Oldest`, latest: msg`Latest` } as const;

/** Inline comment composer docked under the screen's ScrollView on Android and web (44+ pt field, separate 48/44 attachment & send). */
export function CommentBar({ postId, inputRef, autoFocus, onHeight, onSent }: { postId: string; inputRef?: Ref<TextInputInstance>; autoFocus?: boolean; onHeight: (height: number) => void; onSent?: (commentId: string) => void }) {
  const c = useColors();
  const { t } = useLingui();
  const { text, setText, mentionSuggestions: mentions, photos, ready, canSend, sending, outbox, error: sendError, send, replyTo, setReplyTo } = useCommentComposer(postId, onSent);
  const name = replyTo?.name ?? "";
  return (
    <InputBar
      mode="inline"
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
          <CommentPictureStrip pictures={photos.pictures} onRemove={photos.remove} inset={MIN_TARGET} />
          {photos.error && <Text style={{ fontSize: 13, color: c.destructive, paddingHorizontal: 4 }}>{photos.error}</Text>}
          {replyTo && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 }}>
              <Symbol name="arrowshape.turn.up.left" size={13} color={c.secondaryLabel} />
              <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: c.secondaryLabel }}>
                <Trans>Reply to {name}</Trans>
              </Text>
              <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityLabel={t`Cancel reply`} onPress={() => setReplyTo(null)} style={{ width: MIN_TARGET, height: MIN_TARGET, alignItems: "center", justifyContent: "center" }}>
                <Symbol name="xmark.circle.fill" size={18} color={c.secondaryLabel} />
              </Pressable>
            </View>
          )}
          {sendError && (
            <Text style={{ fontSize: 13, color: c.destructive, paddingHorizontal: 4 }}>
              {t`Didn't send: ${sendError}. Your text is still here, so you can try again.`}
            </Text>
          )}
        </>
      }
    />
  );
}

function CommentBody({ comment, postId, meId, answer, onReply, highlight }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState; onReply?: (row: ViewInstance | null) => void; highlight?: boolean }) {
  const c = useColors();
  const { t } = useLingui();
  const reveal = useContext(RevealHighlight);
  const row = useRef<ViewInstance | null>(null);
  const { actions, copyAction, accepted, canAcceptThis, editing, setEditing, mentions, save, photos: editPhotos, acceptAnswer, clearAnswer } = useCommentActions({ comment, postId, meId, answer });
  if (comment.deleted || !comment.author) {
    return (
      <View className="rounded-lg bg-muted px-3 py-2">
        <Text className="text-sm text-muted-foreground"><Trans>Comment deleted</Trans></Text>
      </View>
    );
  }
  const viaAgent = comment.viaAgent?.displayName;
  const meta = [formatRelative(comment.createdAt), comment.editedAt && t({ message: "Edited", context: "message" }), viaAgent && t`via ${viaAgent}`].filter(Boolean).join(" · ");
  return (
    <View
      ref={(view) => {
        row.current = view;
        if (highlight) reveal?.(view);
      }}
      className={`gap-1.5 ${highlight ? "-mx-2 rounded-xl bg-accent/50 px-2 py-2" : ""}`}>
      <View className="flex-row items-start gap-2">
        <AuthorLine author={comment.author} meta={meta} size={32} viaAgent={comment.viaAgent} />
        {(!!meId || !copyAction.hidden) && <MoreMenu actions={meId ? actions : [copyAction]} />}
      </View>
      {comment.status !== "published" && (
        <View className="flex-row">
          <Badge tone={comment.status === "pending" ? "neutral" : "danger"}>{comment.status === "pending" ? t`Awaiting review. Only you can see it for now.` : t`Not approved`}</Badge>
        </View>
      )}
      <View className="pl-[42px]">
        {editing !== null ? (
          <View className="gap-2">
            <TextInput
              accessibilityLabel={t`Edit comment`}
              className="min-h-20 rounded-xl border border-input bg-background px-3 py-2.5 text-body text-foreground"
              multiline
              autoFocus
              value={editing}
              onChangeText={setEditing}
              style={{ textAlignVertical: "top" }}
              {...mentions.inputProps}
            />
            <MentionList mentions={mentions} />
            <CommentPictureStrip wrap pictures={editPhotos.pictures} onRemove={editPhotos.remove} />
            {(save.error || editPhotos.error) && <Text className="text-sm text-destructive">{save.error?.message ?? editPhotos.error}</Text>}
            <View className="flex-row items-center justify-end gap-2">
              <View className="flex-1 items-start">
                <PhotoButton busy={editPhotos.uploading} disabled={!editPhotos.canAdd} onPress={editPhotos.add} />
              </View>
              <Button small variant="ghost" label={t`Cancel`} onPress={() => setEditing(null)} />
              <Button small label={t`Save`} disabled={!save.canSubmit || save.pending || editPhotos.uploading} onPress={save.mutate} />
            </View>
          </View>
        ) : (
          <>
            <RichText doc={comment.body} collapseLines={6} />
            <View style={{ marginTop: 4, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              {comment.status === "published" && <ReactionBar subjectType="comment" subjectId={comment.id} reactions={comment.reactions} />}
              {onReply && (
                <Pressable android_ripple={RIPPLE} accessibilityRole="button" onPress={() => onReply(row.current)} style={{ minHeight: MIN_TARGET, justifyContent: "center", paddingHorizontal: 8 }}>
                  <Text style={{ fontSize: 13, fontWeight: "500", color: c.secondaryLabel }}><Trans context="verb">Reply</Trans></Text>
                </Pressable>
              )}
              {accepted ? (
                <Pressable android_ripple={RIPPLE} disabled={!answer?.canAccept} onPress={clearAnswer} style={{ minHeight: MIN_TARGET, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 4 }}>
                  <Symbol name="checkmark.circle.fill" size={14} color={c.systemGreen} />
                  <Text style={{ fontSize: 13, fontWeight: "500", color: c.systemGreen }}>{answer?.canAccept ? t`Accepted answer · Undo` : t`Accepted answer`}</Text>
                </Pressable>
              ) : (
                canAcceptThis && (
                  <Pressable android_ripple={RIPPLE} accessibilityRole="button" onPress={acceptAnswer} style={{ minHeight: MIN_TARGET, justifyContent: "center", paddingHorizontal: 4 }}>
                    <Text style={{ fontSize: 13, fontWeight: "500", color: c.secondaryLabel }}><Trans>Accept as answer</Trans></Text>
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
 * Comments, oldest or latest first (the choice shows from three comments on), with one level of replies. Closed: no
 * form (the screen says why). `onReply` hands replying to the screen's comment bar; `onWrite` adds a field-like row
 * where the bar is not showing.
 */
export function Comments({ postId, disabled, highlightId, answer, onReply, onWrite }: { postId: string; disabled: boolean; highlightId?: string; answer?: AnswerState; onReply: (comment: Comment, row: ViewInstance | null) => void; onWrite?: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const [opened, setOpened] = useState<string[]>([]);
  const { list, meId, items, topLevel, repliesTo, count, sort, setSort } = useComments(postId);
  useFindComment(list, items, highlightId);
  return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, paddingHorizontal: 20 }}>
        <Text style={{ fontSize: 18, fontWeight: "600", color: c.label }}>
          <Trans>Comments</Trans> {count > 0 && <Text style={{ color: c.secondaryLabel, fontWeight: "400" }}>{count}</Text>}
        </Text>
        {count >= 3 && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
            {(Object.keys(COMMENT_SORTS) as (keyof typeof COMMENT_SORTS)[]).map((v) => (
              <Chip key={v} label={t(SORT_LABELS[v])} selected={sort === v} onPress={() => setSort(v)} />
            ))}
          </View>
        )}
      </View>
      {list.isPending && <View style={{ paddingHorizontal: 20 }}><SkeletonRows of={list} count={2} /></View>}
      {pageError(list) && <ErrorState error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && topLevel.length === 0 && !disabled && (
        <Text style={{ paddingHorizontal: 20, fontSize: 15, color: c.secondaryLabel }}>
          <Trans>No comments yet. Be the first to say something.</Trans>
        </Text>
      )}
      {topLevel.map((comment, idx) => {
        const { shown, hidden } = collapseReplies(repliesTo(comment.id), opened.includes(comment.id), highlightId);
        return (
          <View key={comment.id} style={{ gap: 8 }}>
            {idx > 0 && <Hairline />}
            <View style={{ paddingHorizontal: 20 }}>
              <CommentBody
                comment={comment}
                postId={postId}
                meId={meId}
                answer={answer}
                highlight={highlightId === comment.id}
                onReply={comment.deleted || disabled ? undefined : (row) => onReply(comment, row)}
              />
            </View>
            {shown.length > 0 && (
              <View style={{ marginLeft: 52, paddingRight: 20, gap: 12, borderLeftWidth: 1, borderLeftColor: c.hairline, paddingLeft: 12 }}>
                {shown.map((r) => (
                  <CommentBody key={r.id} comment={r} postId={postId} meId={meId} highlight={highlightId === r.id} />
                ))}
                {hidden > 0 && (
                  <Pressable accessibilityRole="button" android_ripple={{ borderless: false }} onPress={() => setOpened((o) => [...o, comment.id])} style={{ minHeight: MIN_TARGET, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 8 }}>
                    <Text style={{ fontSize: 14, fontWeight: "500", color: c.label }}><Plural value={hidden} one="View # more reply" other="View # more replies" /></Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        );
      })}
      <LoadMoreRow query={list} label={t`Load more comments`} />
      {!disabled && onWrite && (
        <View style={{ paddingHorizontal: 20 }}>
          <Pressable android_ripple={RIPPLE}
            accessibilityRole="button"
            accessibilityLabel={t`Write a comment`}
            onPress={onWrite}
            style={{ minHeight: MIN_TARGET, justifyContent: "center", borderRadius: RADIUS.full, borderWidth: 1, borderColor: c.hairline, backgroundColor: c.surfaceSecondary, paddingHorizontal: 14 }}
          >
            <Text style={{ fontSize: 16, color: c.secondaryLabel }}><Trans>Write a comment…</Trans></Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/**
 * Key moment 3 (design v0.4): the first reply on a member's first post. Who replied, and quick responses: a heart,
 * a short thanks, following them.
 */
export function FirstReplyBanner({ postId, commentId, canReply }: { postId: string; commentId: string; canReply: boolean }) {
  const { t } = useLingui();
  const { reply, visible, hearted, followed, thanked, thanking, heart, thank, follow } = useFirstReply(postId, commentId);
  if (!visible || !reply?.author) return null;
  const name = reply.author.displayName;
  return (
    <View accessibilityRole="summary" className="gap-2 rounded-xl border border-accent bg-accent/40 p-4">
      <Text className="text-sm text-foreground">
        <Trans>
          <Text className="font-medium">{name}</Text> replied to your first post
        </Trans>
      </Text>
      <View className="flex-row flex-wrap gap-2">
        <Button small variant="outline" icon="heart.fill" label={t`Thanks`} disabled={hearted} onPress={heart} />
        {canReply && <Button small variant="outline" label={thanked ? t`Replied` : t`Reply "Thanks for the welcome!"`} disabled={thanking || thanked} onPress={thank} />}
        {reply.author.kind === "human" && (
          <Button small variant="ghost" label={followed ? t`Following` : t`Follow ${name}`} disabled={followed} onPress={follow} />
        )}
      </View>
    </View>
  );
}
