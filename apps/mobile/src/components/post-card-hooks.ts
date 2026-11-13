import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, type Link } from "expo-router";
import { useState, type ComponentProps } from "react";
import { docToText, formatRelative, isBlockable, REVIEW_REASONS } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { plainDocText } from "@/lib/plain-doc";
import { shareLink } from "@/lib/share";
import type { Post } from "@/lib/types";
import { useMentions } from "@/components/mention-hooks";
import { docMentions, isEditableDoc } from "@/components/mention-text";
import { openReport } from "@/components/report";
import type { SheetAction } from "@/components/ui";

export type PostCardProps = { post: Post; detail?: boolean; spaceName?: string };
type PostAction = SheetAction & {
  id: string;
  icon: ComponentProps<typeof Link.MenuAction>["icon"];
  disabled?: boolean;
  selected?: boolean;
};

/** One bookmark mutation shared by the card button, more menu and link context menu. */
export function useBookmark(post: Pick<Post, "id" | "bookmarked">) {
  const queryClient = useQueryClient();
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? client.posts.bookmark({ postId: post.id }) : client.posts.unbookmark({ postId: post.id })),
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (e) => notice(e.message),
  });
  return {
    toggle: () => {
      if (toggle.isPending) return;
      haptics.selection();
      toggle.mutate(!post.bookmarked);
    },
    pending: toggle.isPending,
  };
}

/** Action handlers and permissions are identical on every platform and in every menu. */
export function usePostCard({ post, detail = false, spaceName }: PostCardProps) {
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const [editing, setEditing] = useState(false);
  const opts = { onSuccess: () => queryClient.invalidateQueries(), onError: (e: Error) => notice(e.message) };
  const moderate = useMutation(orpc.posts.moderate.mutationOptions(opts));
  const publish = useMutation(orpc.posts.publish.mutationOptions(opts));
  const follow = useMutation(orpc.posts.follow.mutationOptions(opts));
  const unfollow = useMutation(orpc.posts.unfollow.mutationOptions(opts));
  const block = useMutation(orpc.chat.block.mutationOptions({
    onSuccess: () => notice(`已屏蔽 ${post.author.displayName}，可以在「隐私与私信」里取消`),
    onError: (e) => notice(e.message),
  }));
  const remove = useMutation(orpc.posts.delete.mutationOptions({
    ...opts,
    onSuccess: () => {
      queryClient.invalidateQueries();
      if (detail) router.back();
    },
  }));
  const bookmark = useBookmark(post);
  const published = post.status === "published";
  const isMine = me.data?.id === post.author.id;
  const following = {
    pending: follow.isPending || unfollow.isPending,
    toggle: () => {
      if (!follow.isPending && !unfollow.isPending) (post.following ? unfollow : follow).mutate({ postId: post.id });
    },
  };
  const copyContent = [post.title?.trim(), plainDocText(post.body).trim()].filter(Boolean).join("\n");
  const actions: PostAction[] = [
    { id: "copy", label: "拷贝文字", icon: "doc.on.doc", onPress: () => void copyText(copyContent), hidden: !copyContent },
    { id: "bookmark", label: post.bookmarked ? "取消收藏" : "收藏", icon: post.bookmarked ? "bookmark.fill" : "bookmark", selected: post.bookmarked, onPress: bookmark.toggle, disabled: bookmark.pending, hidden: !published },
    { id: "follow", label: post.following ? "取消关注" : "关注帖子", icon: post.following ? "bell.slash" : "bell", selected: post.following, hint: post.following ? undefined : "有新评论时通知你", onPress: following.toggle, disabled: following.pending, hidden: !published },
    { id: "share", label: "分享链接", icon: "square.and.arrow.up", onPress: () => { void shareLink(`/posts/${post.id}`, post.title ?? undefined); } },
    { id: "edit", label: "编辑", icon: "pencil", onPress: () => setEditing(true), hidden: !post.canEdit },
    { id: "publish", label: "立即发布", icon: "paperplane", onPress: () => publish.mutate({ postId: post.id }), disabled: publish.isPending, hidden: !post.canModerate || (post.status !== "draft" && post.status !== "scheduled") },
    { id: "pin", label: post.pinnedAt ? "取消置顶" : "置顶", icon: post.pinnedAt ? "pin.slash" : "pin", hint: "空间内置顶", onPress: () => moderate.mutate({ postId: post.id, pinned: !post.pinnedAt }), disabled: moderate.isPending, hidden: !post.canModerate },
    {
      id: "comments", label: post.commentsClosed ? "重新开放评论" : "关闭评论", icon: post.commentsClosed ? "lock.open" : "lock",
      hint: post.commentsClosed ? undefined : "已有评论保留，不能再评论",
      onPress: () => moderate.mutate({ postId: post.id, commentsClosed: !post.commentsClosed }), disabled: moderate.isPending, hidden: !post.canModerate,
    },
    {
      id: "block", label: "屏蔽作者", icon: "person.slash", hint: "对方不能再私信你，也不会收到提示",
      onPress: () => confirmAction(`屏蔽 ${post.author.displayName}？`, undefined, "屏蔽", () => block.mutate({ actorId: post.author.id })),
      disabled: block.isPending, hidden: !me.data || isMine || me.data.kind !== "human" || post.canModerate || !isBlockable(post.author),
    },
    { id: "report", label: "举报帖子", icon: "flag", danger: true, onPress: () => openReport({ type: "post", id: post.id, label: "帖子" }), hidden: !me.data || isMine },
    { id: "delete", label: "删除帖子", icon: "trash", danger: true, onPress: () => confirmAction("确定删除这篇帖子？", undefined, "删除", () => remove.mutate({ postId: post.id })), disabled: remove.isPending, hidden: !post.canEdit },
  ];
  // MoreMenu also consumes these handlers; guard pending actions even on renderers without disabled items.
  const guardedActions = actions.map((action) => ({ ...action, onPress: () => { if (!action.disabled) action.onPress(); } }));
  const meta = [
    post.publishedAt && formatRelative(post.publishedAt),
    spaceName && `发布于 ${spaceName}`,
    post.viaAgent && `经由 ${post.viaAgent.displayName} 代发`,
  ].filter(Boolean).join(" · ");
  const tags = [
    ...(post.pinnedAt ? [{ id: "pinned", label: "已置顶", icon: "pin.fill" }] : []),
    ...(post.status === "draft" ? [{ id: "draft", label: "草稿", icon: "doc" }] : []),
    ...(post.status === "scheduled" && post.publishedAt ? [{ id: "scheduled", label: `定时 · ${formatRelative(post.publishedAt)}`, icon: "clock" }] : []),
  ];
  return {
    actions: guardedActions, bookmark, following, editing, closeEditor: () => setEditing(false), meta, tags, published,
    showAuthor: !post.authorHidden || post.canModerate,
    showLikes: !post.likesHidden || post.canModerate,
    showComments: !post.commentsHidden || post.canModerate,
    showEngagement: post.status !== "pending" && post.status !== "rejected",
    href: { pathname: "/posts/[postId]" as const, params: { postId: post.id } },
    open: () => { if (!detail) router.push({ pathname: "/posts/[postId]", params: { postId: post.id } }); },
  };
}

export function getPostReview(post: Post) {
  if (!post.review || (post.status !== "pending" && post.status !== "rejected")) return null;
  if (post.status === "rejected") return {
    rejected: true,
    title: "这篇帖子没有通过审核，只有你和管理员能看到。",
    description: post.review.note ? `原因：${post.review.note}` : undefined,
  };
  const why = post.review.reasons.map((r) => REVIEW_REASONS[r]).join("、");
  return {
    rejected: false,
    title: "等待审核",
    description: `管理员或版主通过后，其他人才能看到这篇帖子${why ? `（${why}）` : ""}。现在只有你和管理员、版主能看到。`,
  };
}

export function usePostSummary(postId: string) {
  const [open, setOpen] = useState(false);
  const summary = useQuery({ ...orpc.posts.summary.queryOptions({ input: { postId } }), enabled: open, retry: false });
  return { open, reveal: () => setOpen(true), summary };
}

export function usePostEditor(post: Post, onClose: () => void) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(post.title ?? "");
  const [text, setText] = useState(() => docToText(post.body));
  const mentions = useMentions(text, setText, docMentions(post.body));
  const save = useMutation(orpc.posts.update.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), onClose()) }));
  return {
    plain: isEditableDoc(post.body), title, setTitle, text, setText, mentions, error: save.error,
    pending: save.isPending,
    submit: () => save.mutate({ postId: post.id, title: title.trim() || null, body: mentions.toDoc(text.trim()) }),
  };
}
