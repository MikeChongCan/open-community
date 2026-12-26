import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { router, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard } from "react-native";
import { client, orpc } from "@/lib/api";
import type { Post } from "@/lib/types";
import { notice } from "@/lib/confirm";
import { useKeepDraft } from "@/lib/discard";
import { drafts } from "@/lib/draft-store";
import { haptics } from "@/lib/haptics";
import { sendOnce } from "@/lib/send-once";
import { useRefreshPosts } from "@/lib/post-keys";
import { createPostSends } from "@/lib/post-sends";
import { postSpaces } from "@/lib/posting";
import { docImageSources, type Doc } from "@/lib/rich-html";
import { useRichEditor } from "@/components/rich-editor";
import { pollInput, type PollDraft } from "@/components/poll";

type PostDraft = { title?: string; spaceId?: string; topicIds?: string[]; poll?: PollDraft | null; body?: Doc };

const openPostDraft = createPostSends<PostDraft>(drafts, randomUUID);

/**
 * New post's state and actions, shared by the web/Android and iOS composers: the spaces you may post in, an optional
 * title, rich text (a native WYSIWYG editor, see rich-editor.ts) with photos uploaded right away, topics and a poll.
 * The space's settings decide titles and required topics. What is written is kept as a draft until posted or deleted;
 * while it is being posted it cannot be changed, also in a composer opened meanwhile. Mounted once the member is known.
 */
export function useCompose() {
  const { t } = useLingui();
  const params = useLocalSearchParams<{ spaceId?: string }>();
  const me = useQuery(orpc.me.get.queryOptions());
  const [draft] = useState(() => openPostDraft(`post:new:${me.data?.community.id ?? ""}`));
  const { saved } = draft;
  const { sending, postId, error } = useSyncExternalStore(draft.subscribe, draft.state);
  const posted = draft.done();
  const queryClient = useQueryClient();
  const refresh = useRefreshPosts();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const postable = postSpaces(spaces.data?.spaces, me.data);
  // A draft's pictures belong to its space: it opens there, and moving them is the person's choice.
  const [startSpace] = useState<string | undefined>(() => (saved?.spaceId && docImageSources(saved.body).length ? saved.spaceId : (params.spaceId ?? saved?.spaceId)));
  const [spaceId, setSpaceId] = useState(startSpace);
  const chosen = spaceId ?? postable[0]?.id;
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: chosen! } }), enabled: !!chosen });
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: chosen! } }), enabled: !!chosen });
  const [title, setTitle] = useState(saved?.title ?? "");
  const editor = useRichEditor({ initial: saved?.body, uploadTarget: chosen ? { purpose: "post_image", spaceId: chosen } : null });
  const [preparing, setPreparing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveFailures, setMoveFailures] = useState(0);
  // Topics belong to a space: another one's would be refused, or posted unseen.
  const [topicIds, setTopicIds] = useState<string[]>(startSpace === saved?.spaceId ? (saved?.topicIds ?? []) : []);
  const [poll, setPoll] = useState<PollDraft | null>(saved?.poll ?? null);
  const written = editor.hasContent || !!title.trim() || !!poll;
  const keep = async () => {
    if (!editor.ready) return;
    const body = await editor.toDoc();
    draft.save(written ? { title, spaceId: chosen, topicIds, poll, body } : undefined);
  };
  // Saved a moment after each change, so a failed send, a killed app or a closed sheet loses nothing.
  const latest = useRef(keep);
  useLayoutEffect(() => {
    latest.current = keep;
  });
  useEffect(() => {
    const timer = setTimeout(() => void latest.current(), 600);
    return () => clearTimeout(timer);
  }, [title, chosen, topicIds, poll, editor.plain]);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") void latest.current().then(drafts.flush);
    });
    return () => sub.remove();
  }, []);
  // Closing during a send asks nothing: the post goes on, and its draft stays if it fails.
  const leave = useKeepDraft(written && !sending && !posted, { keep, discard: draft.discard });
  // Close the compose sheet, then open the post on the stack behind it (not inside the sheet). Android: each step waits
  // a frame, or react-native-screens throws "ScreenStackFragment added into a non-stack container" (the sheet's header
  // was still updating as it was removed, then the post landed in the closing sheet).
  const openPosted = useRef(() => {});
  useLayoutEffect(() => {
    openPosted.current = () =>
      leave(() => {
        requestAnimationFrame(() => {
          const open = () => void router.push({ pathname: "/posts/[postId]", params: { postId: postId! } });
          if (!router.canDismiss()) return open();
          router.dismiss();
          requestAnimationFrame(open);
        });
      });
  });
  useEffect(() => {
    if (posted) openPosted.current();
  }, [posted]);
  const s = space.data;
  const settings = s?.postSettings;
  const items = (topics.data?.items ?? []).filter((t) => s?.canModerate || !t.adminOnly);
  const needsTopic = !!settings?.topicRequired && items.length > 0 && topicIds.length === 0;
  const pollData = poll ? pollInput(poll) : null;
  const canSubmit = !!s?.canPost && editor.ready && editor.hasContent && !editor.uploading && !needsTopic && (!poll || !!pollData) && !sending && !posted && !preparing && !moving;
  // The space it opened in stays on offer even when only its own moderators may post there.
  const current = spaces.data?.spaces.find((x) => x.id === chosen);
  const choices = current && s?.canPost && !postable.some((x) => x.id === current.id) ? [current, ...postable] : postable;

  const chooseSpace = async (id: string) => {
    if (id === chosen || moving) return;
    setMoving(true);
    try {
      await editor.moveImages({ purpose: "post_image", spaceId: id });
      setSpaceId(id);
      setTopicIds([]);
    } catch {
      setMoveFailures((n) => n + 1);
      notice(t`Couldn't move your pictures to that space, so it stays as it was. Try again.`);
    } finally {
      setMoving(false);
    }
  };
  const toggleTopic = (id: string) => setTopicIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const submit = async () => {
    if (!chosen || !canSubmit) return;
    setPreparing(true);
    Keyboard.dismiss();
    try {
      const body = await editor.toDoc();
      const input = { spaceId: chosen, title: settings?.allowTitles ? title.trim() || undefined : undefined, body, topicIds, poll: pollData ?? undefined };
      const post = await draft.send({ title, spaceId: chosen, topicIds, poll, body }, (clientKey) => sendOnce(queryClient, () => client.posts.create({ ...input, clientKey })));
      if (post) return void refresh();
      const failure = draft.state().error;
      if (!failure || draft.watched() || !draft.kept()) return;
      haptics.error();
      const reason = failure.message;
      notice(t`Your post is kept as a draft. ${reason}`);
    } finally {
      setPreparing(false);
    }
  };

  return {
    spaces,
    choices,
    chosen,
    chooseSpace,
    /** Changes when a move failed, so a picker that already shows the new space redraws with the old one. */
    moveFailures,
    moving,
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
    /** On its way to the server: nothing can be changed until it has answered. */
    sending: sending || posted,
    error,
    /** The space could not be asked whether it takes the post: without this, Post stays off with no reason given. */
    unreachable: s ? null : (space.error ?? spaces.error),
    retry: () => void Promise.all([spaces.refetch(), chosen ? space.refetch() : null]),
  };
}

/** The edit sheet's gutters and the field's padding around the text (post-card-editor.tsx). */
const EDIT_SHEET_INSET = 72;

export type ComposeState = ReturnType<typeof useCompose>;

/**
 * Edit post's state: the post's document loaded into the rich editor (formatting, images and mentions kept as they
 * are) and saved back as a document.
 */
export function usePostEditing(post: Post, onClose: () => void) {
  const refresh = useRefreshPosts();
  const [title, setTitle] = useState(post.title ?? "");
  const editor = useRichEditor({ initial: post.body, uploadTarget: { purpose: "post_image", spaceId: post.spaceId }, inset: EDIT_SHEET_INSET });
  const save = useMutation(orpc.posts.update.mutationOptions({ onSuccess: () => (refresh(), onClose()) }));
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
