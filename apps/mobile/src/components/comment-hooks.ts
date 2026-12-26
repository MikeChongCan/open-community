import { useLingui } from "@lingui/react/macro";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { createContext, useEffect, useState } from "react";
import type { ViewInstance } from "react-native";
import { docToText, flatPages, pageOptions, textToDoc, type MentionPick } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { withComment, type CommentList } from "@/lib/comment-list";
import { commentDraftKey, commentOutboxKey, createCommentSends, hasWords, orNone, type CommentDraft, type CommentPicture, type OutgoingComment } from "@/lib/comment-sends";
import { confirmAction, notice } from "@/lib/confirm";
import { drafts, useDraft, useDraftActor } from "@/lib/draft-store";
import { haptics } from "@/lib/haptics";
import { sendOnce } from "@/lib/send-once";
import { plainDocText } from "@/lib/plain-doc";
import { pickAndUploadImage } from "@/lib/upload";
import type { Comment } from "@/lib/types";
import { useFollowToggle } from "@/components/members";
import { useMentions } from "@/components/mention-hooks";
import { useToggleReaction } from "@/components/reaction-hooks";
import { docMentions, isEditableDoc, splitPictures } from "@/components/mention-text";
import { openReport } from "@/components/report";
import { useSavedToggle } from "@/components/saved-hooks";
import type { SheetAction } from "@/components/ui";

/** Receives the highlighted comment's view so the screen can scroll it into sight. */
export const RevealHighlight = createContext<((view: ViewInstance | null) => void) | undefined>(undefined);

/** The accepted answer, and who may mark one (the post's author or a moderator). */
export type AnswerState = {
  acceptedCommentId: string | null;
  canAccept: boolean;
  /** The viewer asked (wrote the post): accepting is offered under each comment, not only in its menu. */
  asked?: boolean;
};
export type CommentSort = "oldest" | "latest";

/** Comments of a post with one level of replies, oldest or latest first. Shared by every platform's list. */
export function useComments(postId: string) {
  const [sort, setSort] = useState<CommentSort | undefined>();
  const list = useInfiniteQuery(orpc.comments.list.infiniteOptions({ input: (cursor) => ({ postId, limit: 100, sort, cursor }), ...pageOptions, select: flatPages }));
  const me = useQuery(orpc.me.get.queryOptions());
  const items = list.data?.items ?? [];
  return {
    list,
    meId: me.data?.id,
    items,
    topLevel: items.filter((c) => !c.parentId),
    repliesTo: (id: string) => items.filter((r) => r.parentId === id),
    count: items.filter((c) => !c.deleted).length,
    sort: (list.data?.sort ?? sort ?? "oldest") as CommentSort,
    setSort,
  };
}

/** The document nodes of a comment's pictures. */
export const pictureNodes = (pictures: CommentPicture[]) => pictures.map((p) => p.node ?? { type: "image", attrs: { src: p.url, alt: p.name } });

type PictureStore = readonly [CommentPicture[], (next: (current: CommentPicture[]) => CommentPicture[]) => void];

/**
 * Pictures for a comment: uploaded to the post's space like the web (post_image), shown as thumbnails until sent.
 * `store` keeps them in the comment's draft; without it they live as long as the editor.
 */
export function useCommentPictures(postId: string, store?: PictureStore) {
  const post = useQuery({ ...orpc.posts.get.queryOptions({ input: { postId } }), enabled: !!postId });
  const local = useState<CommentPicture[]>([]);
  const [pictures, setPictures] = store ?? local;
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spaceId = post.data?.spaceId;
  return {
    pictures,
    uploading,
    error,
    canAdd: !!spaceId,
    add: async () => {
      if (!spaceId) return;
      setError(null);
      setUploading(true);
      try {
        const upload = await pickAndUploadImage({ purpose: "post_image", spaceId });
        if (upload) setPictures((p) => [...p, { url: upload.url, name: upload.filename }]);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setUploading(false);
      }
    },
    remove: (url: string) => setPictures((p) => p.filter((x) => x.url !== url)),
    set: (next: CommentPicture[]) => setPictures(() => next),
  };
}

export function useCommentDraft(postId: string) {
  const { t } = useLingui();
  const [draft, setDraft] = useDraft<CommentDraft>(commentDraftKey(postId));
  const change = (patch: (current: CommentDraft) => CommentDraft) => setDraft((current = {}) => orNone({ ...current, ...patch(current) }));
  return {
    draft,
    replyTo: draft?.replyTo,
    text: draft?.text ?? "",
    mentions: draft?.mentions ?? [],
    pictures: draft?.pictures ?? [],
    setReplyTo: (comment: Comment | null) =>
      change(() => ({ replyTo: comment ? { id: comment.id, name: comment.author?.displayName ?? t({ message: "Comment", context: "noun" }) } : undefined })),
    setText: (text: string) => change(() => ({ text })),
    setMentions: (next: (current: MentionPick[]) => MentionPick[]) => change((d) => ({ mentions: next(d.mentions ?? []) })),
    setPictures: (next: (current: CommentPicture[]) => CommentPicture[]) => change((d) => ({ pictures: next(d.pictures ?? []) })),
  };
}

const sends = createCommentSends(drafts, randomUUID);

/** The comments of a post that have left the field and are not on the server yet, and what can be done with each. */
export function useCommentOutbox(postId: string, onSent?: (commentId: string) => void) {
  const queryClient = useQueryClient();
  const refresh = useRefreshComments();
  const [items] = useDraft<OutgoingComment[]>(commentOutboxKey(postId));
  const send = async ({ id, parentId, body }: OutgoingComment) => {
    try {
      const comment = await sendOnce(queryClient, () => client.comments.create({ postId, parentId, body, clientKey: id }));
      haptics.success();
      // In the list before it leaves the outbox, so it never blinks out in between.
      queryClient.setQueriesData<CommentList>({ queryKey: orpc.comments.list.key({ input: { postId } }) }, (list) => list && withComment(list, comment));
      onSent?.(comment.id);
      void refresh();
    } catch (error) {
      haptics.error();
      throw error;
    }
  };
  return {
    items: items ?? [],
    sending: sends.sending,
    submit: (comment: Pick<OutgoingComment, "parentId" | "body" | "draft">) => void sends.submit({ postId, ...comment }, send),
    retry: (item: OutgoingComment) => void sends.retry(item, send),
    discard: sends.discard,
  };
}

/** Whether something written under this post has not reached it: in the field, or on its way. */
export function useUnsentComment(postId: string) {
  const [draft] = useDraft(commentDraftKey(postId));
  const [outgoing] = useDraft(commentOutboxKey(postId));
  return hasWords(draft as CommentDraft | undefined) || !!outgoing;
}

/** What a new or changed comment shows up in. */
const commentRoots = () => [orpc.comments.key(), orpc.posts.key(), orpc.feed.key(), orpc.events.key(), orpc.courses.key(), orpc.gamification.key()];

export function useRefreshComments() {
  const queryClient = useQueryClient();
  return () => Promise.all(commentRoots().map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/**
 * The comment bar's state: the post's draft, and sending it. The comment leaves the field at once (lib/comment-sends);
 * one that fails comes back with why, or waits in `outbox` when the person has written on. `onSent` gets the new
 * comment's id, so the screen can bring it into sight.
 */
export function useCommentComposer(postId: string, onSent?: (commentId: string) => void) {
  const d = useCommentDraft(postId);
  const outbox = useCommentOutbox(postId, onSent);
  const mentions = useMentions(d.text, d.setText, [], [d.mentions, d.setMentions]);
  const photos = useCommentPictures(postId, [d.pictures, d.setPictures]);
  const ready = !!useDraftActor();
  const canSend = (!!d.text.trim() || d.pictures.length > 0) && !photos.uploading;
  return {
    ...d,
    ready,
    mentionSuggestions: mentions,
    photos,
    canSend,
    outbox,
    sending: !canSend && outbox.items.some(outbox.sending),
    /** Without its full stop: it is quoted inside a sentence. */
    error: d.draft?.error?.replace(/[.。]$/, ""),
    send: () => {
      if (!canSend || !d.draft) return;
      haptics.light();
      const text = d.text.trim();
      const content = [...(text ? (mentions.toDoc(text).content ?? []) : []), ...pictureNodes(d.pictures)];
      outbox.submit({ parentId: d.replyTo?.id, body: { type: "doc", content }, draft: d.draft });
    },
  };
}

/** Comments past the first page are fetched until the one a link points at is there. */
export function useFindComment(list: ReturnType<typeof useComments>["list"], items: Comment[], highlightId?: string) {
  const missing = !!highlightId && list.isSuccess && !items.some((c) => c.id === highlightId);
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;
  useEffect(() => {
    if (missing && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [missing, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
}

/** What the viewer may do with one comment: edit (plain text and pictures), delete, report, accept as the answer. */
export function useCommentActions({ comment, postId, meId, answer }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState }) {
  const { t } = useLingui();
  const refresh = useRefreshComments();
  const [editing, setEditing] = useState<string | null>(null);
  const mentions = useMentions(editing ?? "", setEditing as (v: string) => void, docMentions(comment.body));
  const photos = useCommentPictures(postId);
  const opts = { onSuccess: () => refresh(), onError: (e: Error) => notice(e.message) };
  const remove = useMutation(orpc.comments.delete.mutationOptions(opts));
  const save = useMutation(orpc.comments.update.mutationOptions({ ...opts, onSuccess: () => (setEditing(null), refresh()) }));
  const accept = useMutation(orpc.comments.acceptAnswer.mutationOptions(opts));
  const bookmark = useSavedToggle("comment", comment.id, comment.bookmarked);
  const mine = !!meId && comment.author?.id === meId;
  const accepted = answer?.acceptedCommentId === comment.id;
  const canAcceptThis = !!answer?.canAccept && comment.status === "published" && !comment.parentId && !accepted;
  const bodyText = plainDocText(comment.body);
  const copyAction: SheetAction = {
    label: t`Copy`,
    hidden: comment.deleted || !bodyText.trim(),
    onPress: () => void copyText(bodyText),
  };
  const actions: SheetAction[] = [
    copyAction,
    { label: bookmark.saved ? t`Unsave` : t({ message: "Save", context: "bookmark" }), hidden: comment.status !== "published", onPress: bookmark.toggle },
    {
      label: t`Edit`,
      hidden: !comment.canEdit,
      onPress: () => {
        const { rest, pictures } = splitPictures(comment.body);
        if (!isEditableDoc(rest)) return notice(t`This comment has formatting. Please edit it on the web.`);
        photos.set(pictures.map((n) => ({ url: String(n.attrs?.src), name: String(n.attrs?.alt ?? ""), node: n })));
        setEditing(docToText(rest));
      },
    },
    {
      label: t`Delete`,
      danger: true,
      hidden: !comment.canDelete,
      hint: mine ? undefined : t`Delete as a moderator. This is recorded in the moderation log.`,
      onPress: () =>
        confirmAction(comment.parentId ? t`Delete this reply?` : t`Delete this comment?`, comment.parentId ? undefined : t`If it has replies, it will show "Comment deleted."`, t`Delete`, () =>
          remove.mutate({ commentId: comment.id }),
        ),
    },
    { label: t`Report comment`, danger: true, hidden: mine, onPress: () => openReport({ type: "comment", id: comment.id, label: t({ message: "Comment", context: "noun" }) }) },
  ];
  return {
    actions, copyAction,
    mine,
    accepted,
    canAcceptThis,
    editing,
    setEditing,
    mentions,
    /** The pictures kept, added or removed while editing. */
    photos,
    save: {
      pending: save.isPending,
      error: save.error,
      /** Text or at least one picture is left. */
      canSubmit: !!editing?.trim() || photos.pictures.length > 0,
      mutate: () => {
        if (editing === null) return;
        const text = editing.trim();
        const content = [...(text ? (mentions.toDoc(text).content ?? []) : []), ...pictureNodes(photos.pictures)];
        save.mutate({ commentId: comment.id, body: { type: "doc", content } });
      },
    },
    acceptAnswer: () => accept.mutate({ postId, commentId: comment.id }),
    clearAnswer: () => accept.mutate({ postId, commentId: null }),
  };
}

/**
 * Key moment 3: the first reply on a member's first post, and the quick responses to it. What was done is read from the
 * cache (changed on press, put back on failure), so nothing stays done that did not happen.
 */
export function useFirstReply(postId: string, commentId: string) {
  const { t } = useLingui();
  const react = useToggleReaction();
  const follow = useFollowToggle();
  const list = useQuery(orpc.comments.list.queryOptions({ input: { postId, limit: 100 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const outbox = useCommentOutbox(postId);
  const items = list.data?.items ?? [];
  const reply = items.find((c) => c.id === commentId);
  const author = reply?.author;
  const visible = !!author && author.id !== me.data?.id;
  const profile = useQuery({ ...orpc.members.profile.queryOptions({ input: { actorId: author?.id ?? "" } }), enabled: visible && author.kind === "human" });
  return {
    reply,
    visible,
    hearted: !!reply?.reactions.some((r) => r.emoji === "❤️" && r.reactedByMe),
    followed: !!profile.data?.isFollowing,
    thanked: items.some((c) => c.parentId === commentId && !c.deleted && c.author?.id === me.data?.id),
    /** On its way, or waiting at the comment field to go again. */
    thanking: outbox.items.some((o) => o.parentId === commentId),
    heart: () => void react({ subjectType: "comment", subjectId: commentId, emoji: "❤️", reacted: false }),
    thank: () => {
      const text = t`Thanks for the welcome!`;
      outbox.submit({ parentId: commentId, body: textToDoc(text), draft: { text, replyTo: { id: commentId, name: author!.displayName } } });
    },
    follow: () => void follow(author!.id, false),
  };
}
