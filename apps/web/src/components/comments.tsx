import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, CircleCheck, MoreHorizontal, X } from "lucide-react";
import { createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { flatPages, pageOptions, type Client } from "@terminus/client";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { ReportDialog } from "@/components/chat";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { MemberHoverCard, MemberTags } from "@/components/members";
import { RichText } from "@/components/rich-text";
import { useReactionSet } from "@/components/reactions";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { Menu, MenuItem } from "@/components/ui/menu";
import { useSaved } from "@/components/saved";
import { SendFailed, SkeletonList, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { commentPlace, discardMessage, isSending, readMessageDraft, resendMessage, sendMessage, unsent, useMessageDraft, writeMessage } from "@/lib/message-draft";
import { newKey } from "@/lib/new-key";
import { COMMENT_SORTS, formatFull, formatRelative } from "@/lib/posts";
import { docToText, isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";
import { usePress } from "@/lib/optimistic";
import { commentsChanged } from "@/lib/refresh";
import { useReact } from "@/lib/toggles";
import { useViewerId } from "@/lib/viewer";
import { useVisibleViewport } from "@/lib/viewport";
import { cn, scrollBehavior } from "@/lib/utils";
import { textActionClass } from "@/components/ui/text-action";
import { Badge } from "@/components/ui/badge";
import { askToConfirm } from "@/components/ui/confirm-dialog";

type Comment = Awaited<ReturnType<Client["comments"]["create"]>>;

/** The post's space: images in comments are uploaded to it. */
const CommentSpace = createContext<string | undefined>(undefined);
const useImageUploads = () => {
  const spaceId = useContext(CommentSpace);
  return spaceId ? { image: { purpose: "post_image" as const, spaceId } } : undefined;
};

function CommentForm({ postId, parentId, onDone, autoFocus, ref }: { postId: string; parentId?: string; onDone?: () => void; autoFocus?: boolean; ref?: Ref<RichTextEditorHandle> }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const uploads = useImageUploads();
  const editor = useRef<RichTextEditorHandle>(null);
  useImperativeHandle(ref, () => ({ clear: () => editor.current?.clear(), focus: () => editor.current?.focus(), setContent: (doc) => editor.current?.setContent(doc) }), []);
  const place = commentPlace(useViewerId(), postId, parentId);
  const draft = useMessageDraft(place);
  const { body } = draft;
  const [uploading, setUploading] = useState(false);
  const create = useMutation(orpc.comments.create.mutationOptions({ onSuccess: () => commentsChanged(queryClient) }));
  const send = async (doc: Doc, clientKey: string) => {
    const comment = await create.mutateAsync({ postId, parentId, body: doc, clientKey });
    // It had arrived before, and someone took it down since: without a word it would just vanish.
    if (comment.deleted) toast({ message: t`This comment was deleted` });
  };
  // The form goes away once nothing in it is left to send: not under the next comment, or beside one that failed.
  const finish = (sent: boolean) => {
    const left = readMessageDraft(place);
    if (sent && isEmptyDoc(left.body) && left.outgoing.length === 0) onDone?.();
  };
  return (
    <div className="space-y-2">
      {/* A comment that did not go out stays in place with Resend / Delete (design system §5.1). */}
      {unsent(draft).map((comment) => (
        <SendFailed
          key={comment.id}
          text={docToText(comment.body)}
          error={comment.error}
          pending={comment.sending}
          onRetry={() => void resendMessage(place, comment.id, send).then(finish)}
          onDiscard={() => discardMessage(place, comment.id)}
        />
      ))}
      <RichTextEditor
        ref={editor}
        compact
        label={parentId ? t({ message: "Reply", context: "noun" }) : t`Write a comment`}
        placeholder={parentId ? t`Reply…` : t`Write a comment…`}
        autoFocus={autoFocus}
        value={body}
        onChange={(doc) => writeMessage(place, doc)}
        onUploadingChange={setUploading}
        uploads={uploads}
        contentClassName={parentId ? "min-h-6" : "min-h-12"}
        actions={
          <Button
            size="sm"
            disabled={isEmptyDoc(body) || uploading || isSending(draft)}
            onClick={() => {
              void sendMessage(place, send).then(finish);
              editor.current?.clear();
            }}
          >
            <Trans>Send</Trans>
          </Button>
        }
      />
    </div>
  );
}

/** Held comments are shown to their author only, marked as waiting (or not approved). */
function HeldTag({ comment }: { comment: Comment }) {
  if (comment.status === "published") return null;
  return (
    <Badge tone={comment.status === "pending" ? "neutral" : "danger"} className="min-w-0 shrink whitespace-normal">
      {comment.status === "pending" ? <Trans>Waiting for review. Only you can see it for now.</Trans> : <Trans>Not approved</Trans>}
    </Badge>
  );
}

/** Its author edits a comment in place, in the same editor. */
function EditCommentForm({ comment, onDone }: { comment: Comment; onDone: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const uploads = useImageUploads();
  const [body, setBody] = useState<Doc>(comment.body);
  const [uploading, setUploading] = useState(false);
  const save = useMutation(
    orpc.comments.update.mutationOptions({
      onSuccess: () => {
        void commentsChanged(queryClient);
        onDone();
      },
    }),
  );
  return (
    <div className="space-y-2">
      <RichTextEditor compact label={t`Edit comment`} value={comment.body} autoFocus onChange={setBody} onUploadingChange={setUploading} uploads={uploads} contentClassName="min-h-12" />
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          <Trans>Cancel</Trans>
        </Button>
        <Button size="sm" disabled={isEmptyDoc(body) || uploading || save.isPending} onClick={() => save.mutate({ commentId: comment.id, body })}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </div>
  );
}

/** The comment's "More" menu: edit (its author), delete (its author, admins and moderators), report (everyone else). */
function CommentMenu({ comment, meId, onEdit, onReport }: { comment: Comment; meId?: string; onEdit: () => void; onReport: () => void }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const remove = useMutation(
    orpc.comments.delete.mutationOptions({
      onSuccess: () => {
        void commentsChanged(queryClient);
        toast({ message: t`Comment deleted` });
      },
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  const saved = useSaved("comment", comment.id, comment.bookmarked);
  const mine = !!meId && comment.author?.id === meId;
  if (!meId) return null;
  return (
    <Menu label={t`More`} trigger={<MoreHorizontal className="size-4" aria-hidden />}>
      <MenuItem onClick={saved.toggle}>{saved.on ? t`Unsave` : t({ message: "Save", context: "bookmark" })}</MenuItem>
      {comment.canEdit && <MenuItem onClick={onEdit}>{t`Edit`}</MenuItem>}
      {comment.canDelete && (
        <MenuItem
          danger
          hint={mine ? undefined : t`Deleting as a moderator. It's recorded in the moderation log and can be restored.`}
          onClick={async () => (await askToConfirm({ ...(comment.parentId ? { title: t`Delete this reply?`, action: t`Delete reply` } : { title: t`Delete this comment?`, description: t`If it has replies, it will show "This comment was deleted".`, action: t`Delete comment` }) })) && remove.mutate({ commentId: comment.id })}
        >
          <Trans>Delete</Trans>
        </MenuItem>
      )}
      {!mine && (
        <MenuItem danger onClick={onReport}>
          <Trans>Report comment</Trans>
        </MenuItem>
      )}
    </Menu>
  );
}

/** Text action under a comment (Like, Reply): 14px, at least 24px tall, hover fill, not a solid button. */
const commentAction =
  "inline-flex min-h-6 items-center rounded-md px-1.5 text-sm font-medium text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50";

/** A long comment is cut at about eight lines with "Show more" (and "Show less" again); short ones are untouched. */
const CLAMP_PX = 176;
function ClampedBody({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > CLAMP_PX + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const clamped = long && !expanded;
  return (
    <>
      <div ref={ref} style={clamped ? { maxHeight: CLAMP_PX } : undefined} className={cn(clamped && "overflow-hidden [mask-image:linear-gradient(to_bottom,black_75%,transparent)]")}>
        {children}
      </div>
      {long && (
        <button type="button" aria-expanded={expanded} className={cn("mt-1 inline-flex min-h-6 items-center text-sm", textActionClass)} onClick={() => setExpanded((v) => !v)}>
          {expanded ? <Trans>Show less</Trans> : <Trans>Show more</Trans>}
        </button>
      )}
    </>
  );
}

/** The comment header: 32px avatar, name and relative time on one line. */
function CommentHeader({ comment, meId, onEdit, onReport }: { comment: Comment; meId?: string; onEdit: () => void; onReport: () => void }) {
  const { t } = useLingui();
  const author = comment.author;
  if (!author) return null;
  const editedOn = comment.editedAt ? formatFull(comment.editedAt) : "";
  const agentName = comment.viaAgent?.displayName;
  return (
    <div className="flex items-start gap-2.5">
      <ActorAvatar actor={author} size={32} viaAgent={comment.viaAgent} />
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="flex items-start gap-1">
          <p className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 text-sm leading-5">
            <MemberHoverCard actorId={author.id} className="rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none">
              {author.displayName}
            </MemberHoverCard>
            {comment.createdAt && (
              <>
                <span aria-hidden className="text-muted-foreground">
                  ·
                </span>
                <time dateTime={comment.createdAt.toISOString()} title={formatFull(comment.createdAt)} className="text-muted-foreground">
                  {formatRelative(comment.createdAt)}
                </time>
              </>
            )}
            {author.kind === "agent" && <AgentBadge />}
            <MemberTags tags={author.tags} max={1} />
            {comment.editedAt && (
              <span title={t`Edited ${editedOn}`} className="text-meta text-muted-foreground">
                · <Trans>Edited</Trans>
              </span>
            )}
            {comment.viaAgent && (
              <span className="text-meta text-muted-foreground">
                · <Trans>via {agentName}</Trans>
              </span>
            )}
            <HeldTag comment={comment} />
          </p>
          <CommentMenu comment={comment} meId={meId} onEdit={onEdit} onReport={onReport} />
        </div>
      </div>
    </div>
  );
}

/** Like as a text action. Same toggle as the reaction bar: the community's like, or its first enabled reaction. */
function CommentLike({ comment }: { comment: Comment }) {
  const { t } = useLingui();
  const set = useReactionSet();
  const react = useReact("comment", comment.id);
  const enabled = set.data?.reactions.filter((r) => r.enabled);
  const primary = enabled?.find((r) => r.key === "like") ?? enabled?.[0] ?? (set.data ? undefined : { emoji: "👍", label: t({ message: "Like", context: "reaction" }) });
  if (!primary) return null;
  const mine = comment.reactions.find((r) => r.emoji === primary.emoji);
  const on = !!mine?.reactedByMe;
  const others = comment.reactions.filter((r) => r.emoji !== primary.emoji);
  return (
    <>
      <button type="button" aria-pressed={on} onClick={() => void react(primary.emoji, !on)} className={cn(commentAction, on && "font-semibold text-primary")}>
        {primary.label}
        {!!mine?.count && <span className="ml-1 tabular-nums">{mine.count}</span>}
      </button>
      {others.map((r) => (
        <button
          key={r.emoji}
          type="button"
          aria-pressed={r.reactedByMe}
          title={set.data?.reactions.find((x) => x.emoji === r.emoji)?.label ?? r.emoji}
          onClick={() => void react(r.emoji, !r.reactedByMe)}
          className={cn(commentAction, "gap-1", r.reactedByMe && "font-semibold text-primary")}
        >
          <span>{r.emoji}</span>
          <span className="tabular-nums">{r.count}</span>
        </button>
      ))}
    </>
  );
}

function CommentBody({ comment, meId, actions }: { comment: Comment; meId?: string; actions?: ReactNode }) {
  const [reporting, setReporting] = useState(false);
  const [editing, setEditing] = useState(false);
  // Deleted, kept in place because replies hang under it.
  if (comment.deleted || !comment.author)
    return (
      <p className="text-sm text-muted-foreground">
        <Trans>This comment was deleted</Trans>
      </p>
    );
  return (
    <>
      <CommentHeader comment={comment} meId={meId} onEdit={() => setEditing(true)} onReport={() => setReporting(true)} />
      <div className="mt-1 pl-[42px]">
        {editing ? (
          <EditCommentForm comment={comment} onDone={() => setEditing(false)} />
        ) : (
          <>
            <ClampedBody>
              <RichText doc={comment.body} compact />
            </ClampedBody>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
              {comment.status === "published" && <CommentLike comment={comment} />}
              {actions}
            </div>
          </>
        )}
      </div>
      {reporting && <ReportDialog subject={{ type: "comment", id: comment.id }} open onOpenChange={setReporting} />}
    </>
  );
}

/** The accepted answer, and who may mark one (the post's author or a moderator). Agents skip answered posts. */
export type AnswerState = { acceptedCommentId: string | null; canAccept: boolean };

function AcceptAnswer({ postId, comment, answer }: { postId: string; comment: Comment; answer?: AnswerState }) {
  const queryClient = useQueryClient();
  const accept = useMutation(orpc.comments.acceptAnswer.mutationOptions({ onSuccess: () => commentsChanged(queryClient) }));
  const accepted = answer?.acceptedCommentId === comment.id;
  if (accepted)
    return (
      <span className="inline-flex min-h-6 items-center gap-1.5 text-meta font-medium text-success">
        <CircleCheck className="size-3.5 shrink-0" /> <Trans>Accepted answer</Trans>
        {answer.canAccept && (
          <button type="button" className={cn(commentAction, "font-normal")} disabled={accept.isPending} onClick={() => accept.mutate({ postId, commentId: null })}>
            <Trans>Undo</Trans>
          </button>
        )}
      </span>
    );
  if (!answer?.canAccept || comment.status !== "published") return null;
  return (
    <button type="button" className={commentAction} disabled={accept.isPending} onClick={() => accept.mutate({ postId, commentId: comment.id })}>
      <Trans>Accept as answer</Trans>
    </button>
  );
}

function CommentItem({ comment, postId, replies, meId, highlightId, answer }: { comment: Comment; postId: string; replies: Comment[]; meId?: string; highlightId?: string; answer?: AnswerState }) {
  const [writing, setReplying] = useState(false);
  // A reply that did not go out stays in view, whether its form was closed or its page left.
  const replying = unsent(useMessageDraft(commentPlace(meId, postId, comment.id))).length > 0 || writing;
  const [showAll, setShowAll] = useState(false);
  // Two replies show; the rest fold behind "View N more replies" (a linked-to reply opens them).
  const FOLDED = 2;
  const open = showAll || replies.length <= FOLDED || replies.slice(FOLDED).some((r) => r.id === highlightId);
  const shown = open ? replies : replies.slice(0, FOLDED);
  const more = replies.length - FOLDED;
  return (
    <div id={`comment-${comment.id}`} className={cn("border-t border-border py-4 first:border-t-0 first:pt-0", highlightId === comment.id && "-mx-3 rounded-xl bg-accent/50 px-3")}>
      <CommentBody
        comment={comment}
        meId={meId}
        actions={
          comment.deleted ? undefined : (
          <>
            <button type="button" aria-expanded={replying} className={commentAction} onClick={() => setReplying(!replying)}>
              <Trans context="verb">Reply</Trans>
            </button>
            <AcceptAnswer postId={postId} comment={comment} answer={answer} />
          </>
          )
        }
      />
      {(replies.length > 0 || replying) && (
        <div className="mt-3 ml-[42px] space-y-4 border-l border-border pl-3">
          {shown.map((r) => (
            <div key={r.id} id={`comment-${r.id}`} className={cn(highlightId === r.id && "-mx-2 rounded-xl bg-accent/50 px-2 py-1")}>
              <CommentBody comment={r} meId={meId} />
            </div>
          ))}
          {!open && (
            <button type="button" className={cn("inline-flex min-h-6 items-center text-sm", textActionClass)} onClick={() => setShowAll(true)}>
              <Plural value={more} one="View # more reply" other="View # more replies" />
            </button>
          )}
          {replying && <CommentForm postId={postId} parentId={comment.id} autoFocus onDone={() => setReplying(false)} />}
        </div>
      )}
    </div>
  );
}

/**
 * Comments, oldest or latest first (the space's default until the reader picks). Closed: no form, the banner above
 * explains. On the post's page (`anchor` set, null for the top) the box stays within reach below lg, as a bar at the
 * bottom of the window. Each post gets its own, so neither the box nor the sort follows the reader to another one.
 */
export const Comments = (props: Parameters<typeof Thread>[0]) => <Thread key={props.postId} {...props} />;

function Thread({
  postId,
  spaceId,
  disabled,
  highlightId,
  answer,
  anchor,
  ref,
}: {
  postId: string;
  spaceId?: string;
  disabled: boolean;
  highlightId?: string;
  answer?: AnswerState;
  /** The post's page: `write` arrives at the comment box, `comments` at the newest comment. */
  anchor?: "write" | "comments" | null;
  ref?: Ref<CommentBoxHandle>;
}) {
  const { t } = useLingui();
  const [sort, setSort] = useState<"oldest" | "latest" | undefined>(anchor === "comments" ? "latest" : undefined);
  const list = useInfiniteQuery(orpc.comments.list.infiniteOptions({ input: (cursor) => ({ postId, limit: 100, sort, cursor }), ...pageOptions, select: flatPages }));
  const me = useQuery(orpc.me.get.queryOptions());
  const items = list.data?.items ?? [];
  const topLevel = items.filter((c) => !c.parentId);
  const count = items.filter((c) => !c.deleted).length;
  const current = list.data?.sort ?? sort ?? "oldest";
  const highlighted = items.some((c) => c.id === highlightId);
  const section = useRef<HTMLElement>(null);
  const box = useRef<CommentBoxHandle>(null);
  useImperativeHandle(ref, () => ({ write: () => (box.current ? box.current.write() : section.current?.scrollIntoView({ block: "start", behavior: scrollBehavior() })) }), []);
  useEffect(() => {
    if (highlighted) document.getElementById(`comment-${highlightId}`)?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
  }, [highlighted, highlightId]);
  // Arriving at an anchor: once the list is there to scroll to, and after the router has put the page at its top.
  useEffect(() => {
    if (!anchor || !list.isSuccess) return;
    const frame = requestAnimationFrame(() => (anchor === "write" ? box.current?.write() : section.current?.scrollIntoView({ block: "start" })));
    return () => cancelAnimationFrame(frame);
  }, [anchor, list.isSuccess]);
  return (
    <CommentSpace value={spaceId}>
      <section ref={section} id="comments" className="scroll-mt-20 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-h2 font-semibold">
            <Trans>Comments</Trans>{" "}
            {count > 0 && (
              <span className="text-muted-foreground">
                {count}
                {list.hasNextPage ? "+" : ""}
              </span>
            )}
          </h2>
          {count >= 3 && (
            <div className="flex gap-1" role="group" aria-label={t`Sort comments`}>
              {(Object.keys(COMMENT_SORTS) as (keyof typeof COMMENT_SORTS)[]).map((v) => (
                <Button key={v} size="sm" variant={current === v ? "selected" : "ghost"} onClick={() => setSort(v)}>
                  {COMMENT_SORTS[v]}
                </Button>
              ))}
            </div>
          )}
        </div>
        {!list.data && <QueryState compact query={list} skeleton={<SkeletonList className="border-0 bg-transparent" count={2} />} />}
        {list.isSuccess && topLevel.length === 0 && !disabled && (
          <p className="text-sm text-muted-foreground">
            <Trans>No comments yet. Be the first to say something.</Trans>
          </p>
        )}
        <div>
          {topLevel.map((c) => (
            <CommentItem key={c.id} comment={c} postId={postId} replies={items.filter((r) => r.parentId === c.id)} meId={me.data?.id} highlightId={highlightId} answer={answer} />
          ))}
        </div>
        <LoadMore query={list} />
        {!disabled && (anchor === undefined ? <CommentForm postId={postId} /> : <CommentBox postId={postId} ref={box} />)}
      </section>
    </CommentSpace>
  );
}

export type CommentBoxHandle = { write: () => void };

/**
 * The post page's comment box. From lg it is the form at the end of the thread. Below lg it is a bar fixed to the bottom:
 * one line until pressed, then the editor, above the on-screen keyboard and the safe area. The form is the same one in
 * both, so nothing typed is lost when the window changes.
 */
function CommentBox({ postId, ref }: { postId: string; ref?: Ref<CommentBoxHandle> }) {
  const me = useQuery(orpc.me.get.queryOptions());
  const [open, setOpen] = useState(false);
  const editor = useRef<RichTextEditorHandle>(null);
  const form = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const failed = unsent(useMessageDraft(commentPlace(useViewerId(), postId))).length > 0;
  const visible = useVisibleViewport();
  const keyboard = visible ? Math.max(0, window.innerHeight - visible.top - visible.height) : 0;
  const { t } = useLingui();
  const write = () => {
    // Shown before it is focused, inside the press, so a phone raises its keyboard.
    flushSync(() => setOpen(true));
    form.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() });
    editor.current?.focus();
  };
  useImperativeHandle(ref, () => ({ write }), []);
  const close = () => {
    flushSync(() => setOpen(false));
    bar.current?.focus();
  };
  return (
    <>
      {/* Room for the bar, so the last comment can scroll clear of it. */}
      <div className="h-12 shell:hidden" aria-hidden />
      <div
        data-comment-bar
        className="max-shell:fixed max-shell:inset-x-0 max-shell:bottom-0 max-shell:z-30 max-shell:m-0 max-shell:border-t max-shell:bg-background max-shell:max-h-dvh max-shell:overflow-y-auto max-shell:px-4 max-shell:pt-1.5 max-shell:pb-[calc(env(safe-area-inset-bottom)+0.375rem)]"
        style={keyboard ? { bottom: keyboard, maxHeight: visible?.height } : undefined}
        onKeyDown={(e) => e.key === "Escape" && close()}
      >
        <div className="mx-auto max-w-[680px]">
          <div role="status" className="shell:hidden">
            {!open && (
              <button
                ref={bar}
                type="button"
                onClick={write}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2.5 rounded-full border border-input bg-card pr-4 pl-2 text-left text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  failed && "border-destructive text-destructive",
                )}
              >
                {failed ? <AlertCircle className="mx-1 size-5 shrink-0" aria-hidden /> : me.data && <ActorAvatar actor={me.data} size={28} />}
                <span className={cn("min-w-0 flex-1", !failed && "truncate")}>{failed ? <Trans>Your comment was not sent</Trans> : <Trans>Write a comment</Trans>}</span>
              </button>
            )}
          </div>
          <div ref={form} className={cn(!open && "max-shell:hidden")}>
            <div className="flex justify-end shell:hidden">
              <Button size="touch" variant="ghost" aria-label={t`Close`} onClick={close}>
                <X />
              </Button>
            </div>
            <CommentForm postId={postId} ref={editor} onDone={() => setOpen(false)} />
          </div>
        </div>
      </div>
    </>
  );
}

/**
 * Key moment 3 (design v0.4): the first reply on a member's first post. A banner naming who replied, the reply
 * highlighted below, and quick responses: a heart, a short thanks, following them.
 */
export function FirstReplyBanner({ postId, commentId }: { postId: string; commentId: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const list = useQuery(orpc.comments.list.queryOptions({ input: { postId, limit: 100 } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const react = useReact("comment", commentId);
  const press = usePress();
  const [following, setFollowing] = useState(false);
  const reply = list.data?.items.find((c) => c.id === commentId);
  const thanks = t`Thanks for the welcome!`;
  // One thanks, however often the button is pressed until it gets across.
  const [thanksKey] = useState(newKey);
  const thank = useMutation(
    orpc.comments.create.mutationOptions({
      onSuccess: () => commentsChanged(queryClient),
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  if (!reply?.author || reply.author.id === me.data?.id) return null;
  const author = reply.author;
  const name = author.displayName;
  const hearted = reply.reactions.some((r) => r.emoji === "❤️" && r.reactedByMe);
  const replied = thank.isPending || thank.isSuccess;
  const follow = () =>
    press(
      {
        key: `follow-member:${author.id}`,
        shown: false,
        show: setFollowing,
        write: (on: boolean) => (on ? client.members.follow({ actorId: author.id }) : client.members.unfollow({ actorId: author.id })),
        settled: () => queryClient.invalidateQueries({ queryKey: orpc.members.key() }),
        failed: (e) => toast({ message: e.message, tone: "error" }),
      },
      true,
    );
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-accent bg-accent/40 px-4 py-3 text-sm">
      <span className="mr-auto">
        <Trans>
          <span className="font-medium">{name}</span> replied to your first post
        </Trans>
      </span>
      <Button size="sm" variant="outline" disabled={hearted} onClick={() => void react("❤️", true)}>
        ❤️ <Trans>Thanks</Trans>
      </Button>
      <Button size="sm" variant="outline" disabled={replied} onClick={() => thank.mutate({ postId, parentId: commentId, body: textToDoc(thanks), clientKey: thanksKey })}>
        {replied ? <Trans>Replied</Trans> : <Trans>Reply "{thanks}"</Trans>}
      </Button>
      {author.kind === "human" && (
        <Button size="sm" variant="ghost" disabled={following} onClick={() => void follow()}>
          {following ? <Trans>Following</Trans> : <Trans>Follow {name}</Trans>}
        </Button>
      )}
    </div>
  );
}
