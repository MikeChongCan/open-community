import type { LayoutChangeEvent } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useIsFocused, type Link } from "expo-router";
import { useEffect, useState, type ComponentProps } from "react";
import { docToText, formatDate, formatFull, formatRelative, isBlockable, REVIEW_REASONS, formatList, visibleMeta, zonedParts } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { copyText } from "@/lib/clipboard";
import { confirmAction, notice } from "@/lib/confirm";
import { useOptimistic } from "@/lib/optimistic";
import { useRefreshPosts } from "@/lib/post-keys";
import { flagPatch } from "@/lib/patches";
import { plainDocText } from "@/lib/plain-doc";
import { shareLink } from "@/lib/share";
import { formatShortRelative } from "@/lib/short-relative";
import type { Post } from "@/lib/types";
import { useMentions } from "@/components/mention-hooks";
import { docMentions, isEditableDoc } from "@/components/mention-text";
import { useReactionSet, useToggleReaction } from "@/components/reaction-hooks";
import { useSavedToggle } from "@/components/saved-hooks";
import { openReport } from "@/components/report";
import type { SheetAction } from "@/components/ui";
import { ph, plural, t } from "@lingui/core/macro";

export type PostCardProps = {
  post: Post;
  detail?: boolean;
  spaceName?: string;
  variant?: "feed" | "space";
  /** On the post's own page: the Comment button goes to the field and the comments. */
  onComment?: () => void;
  /** On the post's own page: the bar's title once the page title has scrolled away, and where that title ends. */
  navTitle?: string;
  navScrolled?: boolean;
  onTitleLayout?: (e: LayoutChangeEvent) => void;
};
type PostAction = SheetAction & {
  id: string;
  icon: ComponentProps<typeof Link.MenuAction>["icon"];
  disabled?: boolean;
  selected?: boolean;
};
/** One save toggle shared by the card button, the more menu and the link context menu. */
export function useBookmark(post: Pick<Post, "id" | "bookmarked">) {
  return { toggle: useSavedToggle("post", post.id, post.bookmarked).toggle };
}

/** Opening a post reads what was waiting about it, wherever it was opened from; a new comment while there, too. */
function useReadOnOpen(post: Post, detail: boolean) {
  const queryClient = useQueryClient();
  const open = useIsFocused() && detail;
  const { mutate } = useMutation(orpc.notifications.markPostRead.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.notifications.key() }) }));
  useEffect(() => {
    if (open) mutate({ postId: post.id });
  }, [open, post.id, post.commentCount, mutate]);
}

/** Action handlers and permissions are identical on every platform and in every menu. */
export function usePostCard({ post, detail = false, spaceName, onComment }: PostCardProps) {
  useReadOnOpen(post, detail);
  const me = useQuery(orpc.me.get.queryOptions());
  const [editing, setEditing] = useState(false);
  const [pickingReaction, setPickingReaction] = useState(false);
  const [showReactions, setShowReactions] = useState(false);
  const reactionSet = useReactionSet();
  const toggleReaction = useToggleReaction();
  const optimistic = useOptimistic();
  const refresh = useRefreshPosts();
  const opts = { onSuccess: () => refresh(), onError: (e: Error) => notice(e.message) };
  const moderate = useMutation(orpc.posts.moderate.mutationOptions(opts));
  const publish = useMutation(orpc.posts.publish.mutationOptions(opts));
  // Null means hidden from this viewer: nothing is drawn for it, never a placeholder or a zero.
  const { author: writer, date, likes, comments } = visibleMeta(post);
  const author = writer?.displayName ?? "";
  const block = useMutation(orpc.chat.block.mutationOptions({
    onSuccess: () => notice(t`Blocked ${author}. You can unblock them in Privacy and messages.`),
    onError: (e) => notice(e.message),
  }));
  const remove = useMutation(orpc.posts.delete.mutationOptions({
    ...opts,
    onSuccess: () => {
      void refresh();
      if (detail) router.back();
    },
  }));
  const bookmark = useBookmark(post);
  const published = post.status === "published";
  const isMine = !!me.data && me.data.id === writer?.id;
  const showLikes = likes !== null;
  const showComments = comments !== null;
  const showEngagement = post.status !== "pending" && post.status !== "rejected";
  const enabledReactions = (reactionSet.data?.reactions ?? []).filter((r) => r.enabled);
  const likeEmoji = enabledReactions.find((r) => r.emoji === "👍")?.emoji ?? enabledReactions[0]?.emoji ?? "👍";
  const liked = post.reactions.some((r) => r.emoji === likeEmoji && r.reactedByMe);
  const totalReactions = likes ?? 0;
  const toggleLike = () => toggleReaction({ subjectType: "post", subjectId: post.id, emoji: likeEmoji, reacted: liked });
  const following = {
    toggle: () =>
      optimistic({
        key: `follow-post:${post.id}`,
        from: post.following,
        to: !post.following,
        roots: [orpc.posts.key(), orpc.feed.key(), orpc.events.key()],
        patch: (on) => flagPatch(post.id, "following", on),
        send: (on) => (on ? client.posts.follow({ postId: post.id }) : client.posts.unfollow({ postId: post.id })),
      }),
  };
  const copyContent = [post.title?.trim(), plainDocText(post.body).trim()].filter(Boolean).join("\n");
  const actions: PostAction[] = [
    { id: "react", label: t`Add reaction`, icon: "face.smiling", onPress: () => setPickingReaction(true), hidden: !showEngagement },
    { id: "reactions", label: t`See reactions`, icon: "person.2", onPress: () => setShowReactions(true), hidden: !showEngagement || !showLikes || totalReactions === 0 },
    { id: "bookmark", label: post.bookmarked ? t`Unsave` : t({ message: "Save", context: "bookmark" }), icon: post.bookmarked ? "bookmark.fill" : "bookmark", selected: post.bookmarked, onPress: bookmark.toggle, hidden: !published },
    { id: "copy", label: t`Copy text`, icon: "doc.on.doc", onPress: () => void copyText(copyContent), hidden: !copyContent },
    { id: "follow", label: post.following ? t`Unfollow` : t`Follow post`, icon: post.following ? "bell.slash" : "bell", selected: post.following, hint: post.following ? undefined : t`Get notified about new comments`, onPress: following.toggle, hidden: !published },
    { id: "share", label: t`Share link`, icon: "square.and.arrow.up", onPress: () => { void shareLink(`/posts/${post.id}`, post.title ?? undefined); } },
    { id: "edit", label: t`Edit`, icon: "pencil", onPress: () => setEditing(true), hidden: !post.canEdit },
    { id: "publish", label: t`Publish now`, icon: "paperplane", onPress: () => publish.mutate({ postId: post.id }), disabled: publish.isPending, hidden: !post.canModerate || (post.status !== "draft" && post.status !== "scheduled") },
    { id: "pin", label: post.pinnedAt ? t`Unpin` : t`Pin`, icon: post.pinnedAt ? "pin.slash" : "pin", hint: t`Pin to the top of the space`, onPress: () => moderate.mutate({ postId: post.id, pinned: !post.pinnedAt }), disabled: moderate.isPending, hidden: !post.canModerate },
    {
      id: "comments", label: post.commentsClosed ? t`Reopen comments` : t`Close comments`, icon: post.commentsClosed ? "lock.open" : "lock",
      hint: post.commentsClosed ? undefined : t`Existing comments stay, but no one can add new ones`,
      onPress: () => moderate.mutate({ postId: post.id, commentsClosed: !post.commentsClosed }), disabled: moderate.isPending, hidden: !post.canModerate,
    },
    {
      id: "block", label: t`Block author`, icon: "person.slash", hint: t`They can't message you anymore and won't be notified`,
      onPress: () => confirmAction(t`Block ${author}?`, undefined, t`Block`, () => { if (writer) block.mutate({ actorId: writer.id }); }),
      disabled: block.isPending, hidden: !me.data || isMine || me.data.kind !== "human" || post.canModerate || !writer || !isBlockable(writer),
    },
    { id: "report", label: t`Report post`, icon: "flag", danger: true, onPress: () => openReport({ type: "post", id: post.id, label: t({ message: "Post", context: "noun" }) }), hidden: !me.data || isMine },
    { id: "delete", label: t`Delete post`, icon: "trash", danger: true, onPress: () => confirmAction(t`Delete this post?`, undefined, t`Delete`, () => remove.mutate({ postId: post.id })), disabled: remove.isPending, hidden: !post.canEdit },
  ];
  // MoreMenu also consumes these handlers; guard pending actions even on renderers without disabled items.
  const guardedActions = actions.map((action) => ({ ...action, onPress: () => { if (!action.disabled) action.onPress(); } }));
  const relativeTime = date ? formatRelative(date) : "";
  const detailDate = date
    ? formatDate(
        date,
        zonedParts(date).year === zonedParts(new Date()).year
          ? { month: "long", day: "numeric" }
          : { month: "long", day: "numeric", year: "numeric" },
      )
    : "";
  const shortRelativeTime = date ? formatShortRelative(date) : "";
  const meta = [
    relativeTime,
    spaceName && t`Posted in ${spaceName}`,
    post.viaAgent && t`via ${ph({ agent: post.viaAgent.displayName })}`,
  ].filter(Boolean).join(" · ");
  const tags = [
    ...(post.pinnedAt ? [{ id: "pinned", label: t`Pinned`, icon: "pin.fill" }] : []),
    ...(post.status === "draft" ? [{ id: "draft", label: t`Draft`, icon: "doc" }] : []),
    ...(post.status === "scheduled" && post.publishedAt ? [{ id: "scheduled", label: t`Scheduled · ${ph({ when: formatFull(post.publishedAt) })}`, icon: "clock" }] : []),
  ];
  return {
    actions: guardedActions,
    bookmark,
    following,
    editing,
    closeEditor: () => setEditing(false),
    pickingReaction,
    closeReactionPicker: () => setPickingReaction(false),
    showReactions,
    openReactions: () => setShowReactions(true),
    closeReactions: () => setShowReactions(false),
    liked,
    toggleLike,
    totalReactions,
    relativeTime,
    detailDate,
    shortRelativeTime,
    meta,
    tags,
    published,
    /** Null: hidden from the viewer, and the time with it. */
    author: writer,
    showLikes,
    showComments,
    showEngagement,
    href: { pathname: "/posts/[postId]" as const, params: { postId: post.id } },
    open: () => { if (!detail) router.push({ pathname: "/posts/[postId]", params: { postId: post.id } }); },
    comment: () => (detail ? onComment?.() : router.push({ pathname: "/posts/[postId]", params: { postId: post.id, write: "1" } })),
  };
}

export function getPostReview(post: Post) {
  if (!post.review || (post.status !== "pending" && post.status !== "rejected")) return null;
  if (post.status === "rejected") return {
    rejected: true,
    title: t`This post didn't pass review. Only you and admins can see it.`,
    description: post.review.note ? t`Reason: ${ph({ note: post.review.note })}` : undefined,
  };
  const why = formatList(post.review.reasons.map((r) => REVIEW_REASONS[r]));
  return {
    rejected: false,
    title: t`Awaiting review`,
    description: why
      ? t`Others can see this post once an admin or moderator approves it (${why}). For now, only you, admins and moderators can see it.`
      : t`Others can see this post once an admin or moderator approves it. For now, only you, admins and moderators can see it.`,
  };
}

/** What a post summary was made from: "From the post and 3 comments · Excerpt" (an excerpt when no model wrote it). */
export function summaryBasis(data: { basedOn: { comments: number }; generated: boolean }) {
  const comments = data.basedOn.comments;
  const from = comments ? plural(comments, { one: "From the post and # comment", other: "From the post and # comments" }) : t`From the post`;
  return data.generated ? from : [from, t({ message: "Excerpt", comment: "A post summary quoted from the text, not written by AI" })].join(" · ");
}

/** "3 comments": the comment button's accessibility label. */
export const commentCountLabel = (count: number) => plural(count, { one: "# comment", other: "# comments" });

export function usePostSummary(postId: string) {
  const [open, setOpen] = useState(false);
  const summary = useQuery({ ...orpc.posts.summary.queryOptions({ input: { postId } }), enabled: open, retry: false });
  return { open, reveal: () => setOpen(true), summary };
}

export function usePostEditor(post: Post, onClose: () => void) {
  const refresh = useRefreshPosts();
  const [title, setTitle] = useState(post.title ?? "");
  const [text, setText] = useState(() => docToText(post.body));
  const mentions = useMentions(text, setText, docMentions(post.body));
  const save = useMutation(orpc.posts.update.mutationOptions({ onSuccess: () => (refresh(), onClose()) }));
  return {
    plain: isEditableDoc(post.body), title, setTitle, text, setText, mentions, error: save.error,
    pending: save.isPending,
    submit: () => save.mutate({ postId: post.id, title: title.trim() || null, body: mentions.toDoc(text.trim()) }),
  };
}
