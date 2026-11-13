import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useState } from "react";
import type { View } from "react-native";
import { docToText, flatPages, pageOptions, textToDoc } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { confirmAction, notice } from "@/lib/confirm";
import { plainDocText } from "@/lib/plain-doc";
import { pickAndUploadImage } from "@/lib/upload";
import type { Comment } from "@/lib/types";
import { useMentions, type Mentions } from "@/components/mention-hooks";
import { docMentions, isEditableDoc, splitPictures } from "@/components/mention-text";
import { openReport } from "@/components/report";
import { useSavedToggle } from "@/components/saved-hooks";
import type { SheetAction } from "@/components/ui";

/** Receives the highlighted comment's view so the screen can scroll it into sight. */
export const RevealHighlight = createContext<((view: View | null) => void) | undefined>(undefined);

/** The accepted answer, and who may mark one (the post's author or a moderator). */
export type AnswerState = { acceptedCommentId: string | null; canAccept: boolean };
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

/** `node` is the picture's own document node when it came with the comment, so its other attributes survive an edit. */
export type CommentPicture = { url: string; name: string; node?: unknown };

/** The document nodes of a comment's pictures. */
export const pictureNodes = (pictures: CommentPicture[]) => pictures.map((p) => p.node ?? { type: "image", attrs: { src: p.url, alt: p.name } });

/**
 * Pictures for a comment: uploaded to the post's space like the web (post_image), shown as thumbnails until sent.
 * `clear` is for after a send.
 */
export function useCommentPictures(postId: string) {
  const post = useQuery(orpc.posts.get.queryOptions({ input: { postId } }));
  const [pictures, setPictures] = useState<CommentPicture[]>([]);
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
    clear: () => setPictures([]),
    set: setPictures,
  };
}

/**
 * Sends a comment or a reply (text, @mentions picked from the suggestions, and pictures, sent as a document). A
 * failed send keeps the text: callers clear their input only in `onSent`.
 */
export function useCreateComment(postId: string) {
  const queryClient = useQueryClient();
  const create = useMutation(orpc.comments.create.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  return {
    pending: create.isPending,
    error: create.error,
    reset: create.reset,
    send: (text: string, replyTo: Comment | null, opts: { onSent?: () => void; mentions?: Mentions; pictures?: CommentPicture[] } = {}) => {
      const doc = opts.mentions ? opts.mentions.toDoc(text.trim()) : textToDoc(text.trim());
      const images = pictureNodes(opts.pictures ?? []);
      const content = [...(text.trim() ? (doc.content ?? []) : []), ...images];
      create.mutate({ postId, parentId: replyTo?.id ?? undefined, body: { type: "doc", content } }, { onSuccess: () => opts.onSent?.() });
    },
  };
}

/** What the viewer may do with one comment: edit (plain text and pictures), delete, report, accept as the answer. */
export function useCommentActions({ comment, postId, meId, answer }: { comment: Comment; postId: string; meId?: string; answer?: AnswerState }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<string | null>(null);
  const mentions = useMentions(editing ?? "", setEditing as (v: string) => void, docMentions(comment.body));
  const photos = useCommentPictures(postId);
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => notice(e.message) };
  const remove = useMutation(orpc.comments.delete.mutationOptions(opts));
  const save = useMutation(orpc.comments.update.mutationOptions({ ...opts, onSuccess: () => (setEditing(null), queryClient.invalidateQueries()) }));
  const accept = useMutation(orpc.comments.acceptAnswer.mutationOptions(opts));
  const bookmark = useSavedToggle("comment", comment.id, comment.bookmarked);
  const mine = !!meId && comment.author?.id === meId;
  const accepted = answer?.acceptedCommentId === comment.id;
  const canAcceptThis = !!answer?.canAccept && comment.status === "published" && !comment.parentId && !accepted;
  const bodyText = plainDocText(comment.body);
  const copyAction: SheetAction = {
    label: "拷贝",
    hidden: comment.deleted || !bodyText.trim(),
    onPress: () => void copyText(bodyText),
  };
  const actions: SheetAction[] = [
    copyAction,
    { label: bookmark.saved ? "取消收藏" : "收藏", hidden: comment.status !== "published", onPress: bookmark.toggle },
    {
      label: "编辑",
      hidden: !comment.canEdit,
      onPress: () => {
        const { rest, pictures } = splitPictures(comment.body);
        if (!isEditableDoc(rest)) return notice("这条评论有格式，请在网页版编辑。");
        photos.set(pictures.map((n) => ({ url: String(n.attrs?.src), name: String(n.attrs?.alt ?? ""), node: n })));
        setEditing(docToText(rest));
      },
    },
    {
      label: "删除",
      danger: true,
      hidden: !comment.canDelete,
      hint: mine ? undefined : "以版主身份删除，记入审核记录",
      onPress: () =>
        confirmAction(comment.parentId ? "确定删除这条回复？" : "确定删除这条评论？", comment.parentId ? undefined : "有回复时会显示「该评论已删除」。", "删除", () =>
          remove.mutate({ commentId: comment.id }),
        ),
    },
    { label: "举报评论", danger: true, hidden: mine, onPress: () => openReport({ type: "comment", id: comment.id, label: "评论" }) },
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

/** Key moment 3: the first reply on a member's first post, and the quick responses to it. */
export function useFirstReply(postId: string, commentId: string) {
  const queryClient = useQueryClient();
  const list = useQuery(orpc.comments.list.queryOptions({ input: { postId, limit: 100 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const [done, setDone] = useState<string[]>([]);
  const reply = list.data?.items.find((c) => c.id === commentId);
  const act = useMutation({
    mutationFn: async (kind: "heart" | "thanks" | "follow") => {
      if (kind === "heart") await client.reactions.toggle({ subjectType: "comment", subjectId: commentId, emoji: "❤️" });
      if (kind === "thanks") await client.comments.create({ postId, parentId: commentId, body: textToDoc("谢谢欢迎！") });
      if (kind === "follow") await client.members.follow({ actorId: reply!.author!.id });
      return kind;
    },
    onSuccess: (kind) => {
      setDone((d) => [...d, kind]);
      queryClient.invalidateQueries();
    },
  });
  const visible = !!reply?.author && reply.author.id !== me.data?.id;
  return { reply, visible, done, act };
}
