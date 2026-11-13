import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { orpc } from "@/lib/api";
import type { Post } from "@/lib/types";
import { useConfirmDiscard } from "@/lib/discard";
import { useRichEditor } from "@/components/rich-editor";
import { pollInput, type PollDraft } from "@/components/poll";

/**
 * 发帖's state and actions, shared by the web/Android and iOS composers: the spaces you may post in, an optional
 * title, rich text (a native WYSIWYG editor, see rich-editor.ts) with photos uploaded right away, topics and a poll. The space's settings decide titles and required
 * topics. Unsaved writing asks before the sheet closes.
 */
export function useCompose() {
  const params = useLocalSearchParams<{ spaceId?: string }>();
  const queryClient = useQueryClient();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const postable = spaces.data?.spaces.filter((s) => s.isMember && (s.type === "posts" || s.type === "images")) ?? [];
  const [spaceId, setSpaceId] = useState<string | undefined>(params.spaceId);
  const chosen = spaceId ?? postable[0]?.id;
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: chosen! } }), enabled: !!chosen });
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: chosen! } }), enabled: !!chosen });
  const [title, setTitle] = useState("");
  const editor = useRichEditor({ uploadTarget: chosen ? { purpose: "post_image", spaceId: chosen } : null });
  const [sending, setSending] = useState(false);
  const [topicIds, setTopicIds] = useState<string[]>([]);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const leave = useConfirmDiscard(editor.hasContent || !!title.trim() || !!poll, "放弃这篇帖子？");
  const create = useMutation(
    orpc.posts.create.mutationOptions({
      onSuccess: async (post) => {
        await queryClient.invalidateQueries();
        // Close the compose sheet, then open the post on the stack behind it (not inside the sheet). Android: each
        // step waits a frame, or react-native-screens throws "ScreenStackFragment added into a non-stack container"
        // (the sheet's header was still updating as it was removed, then the post landed in the closing sheet).
        leave(() => {
          requestAnimationFrame(() => {
            const open = () => void router.push({ pathname: "/posts/[postId]", params: { postId: post.id } });
            if (!router.canDismiss()) return open();
            router.dismiss();
            requestAnimationFrame(open);
          });
        });
      },
    }),
  );
  const s = space.data;
  const settings = s?.postSettings;
  const items = (topics.data?.items ?? []).filter((t) => s?.canModerate || !t.adminOnly);
  const needsTopic = !!settings?.topicRequired && items.length > 0 && topicIds.length === 0;
  const pollData = poll ? pollInput(poll) : null;
  const canSubmit = !!s?.canPost && editor.hasContent && !editor.uploading && !needsTopic && (!poll || !!pollData) && !create.isPending && !create.isSuccess && !sending;

  const chooseSpace = (id: string) => {
    setSpaceId(id);
    setTopicIds([]);
    void editor.clearImages();
  };
  const toggleTopic = (id: string) => setTopicIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const submit = async () => {
    if (!chosen || !canSubmit) return;
    setSending(true);
    try {
      const body = await editor.toDoc();
      create.mutate({ spaceId: chosen, title: settings?.allowTitles ? title.trim() || undefined : undefined, body, topicIds, poll: pollData ?? undefined });
    } finally {
      setSending(false);
    }
  };

  return {
    spaces,
    postable,
    chosen,
    chooseSpace,
    space: s,
    settings,
    topics: items,
    topicIds,
    toggleTopic,
    title,
    setTitle,
    editor,
    poll,
    setPoll,
    canSubmit,
    submit,
    pending: create.isPending,
    error: create.error,
  };
}

/** The edit sheet's gutters and the field's padding around the text (post-card-editor.tsx). */
const EDIT_SHEET_INSET = 72;

export type ComposeState = ReturnType<typeof useCompose>;

/**
 * 编辑帖子's state: the post's document loaded into the rich editor (formatting, images and mentions kept as they
 * are) and saved back as a document.
 */
export function usePostEditing(post: Post, onClose: () => void) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(post.title ?? "");
  const editor = useRichEditor({ initial: post.body, uploadTarget: { purpose: "post_image", spaceId: post.spaceId }, inset: EDIT_SHEET_INSET });
  const save = useMutation(orpc.posts.update.mutationOptions({ onSuccess: () => (queryClient.invalidateQueries(), onClose()) }));
  return {
    title,
    setTitle,
    editor,
    error: save.error,
    pending: save.isPending,
    canSave: editor.ready && editor.hasContent && !editor.uploading && !save.isPending,
    submit: async () => save.mutate({ postId: post.id, title: title.trim() || null, body: await editor.toDoc() }),
  };
}
