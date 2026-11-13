import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, MoreHorizontal } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flatPages, pageOptions, type Client } from "@terminus/client";
import { ReportDialog } from "@/components/chat";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { AuthorLine } from "@/components/post-card";
import { RichText } from "@/components/rich-text";
import { ReactionBar } from "@/components/reactions";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { Menu, MenuItem } from "@/components/ui/menu";
import { useSaved } from "@/components/saved";
import { ErrorState, SendFailed, SkeletonList } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";
import { COMMENT_SORTS } from "@/lib/posts";
import { docToText, EMPTY_DOC, isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";

type Comment = Awaited<ReturnType<Client["comments"]["create"]>>;

/** The post's space: images in comments are uploaded to it. */
const CommentSpace = createContext<string | undefined>(undefined);
const useImageUploads = () => {
  const spaceId = useContext(CommentSpace);
  return spaceId ? { image: { purpose: "post_image" as const, spaceId } } : undefined;
};

function CommentForm({ postId, parentId, onDone, autoFocus }: { postId: string; parentId?: string; onDone?: () => void; autoFocus?: boolean }) {
  const queryClient = useQueryClient();
  const uploads = useImageUploads();
  const editor = useRef<RichTextEditorHandle>(null);
  const [body, setBody] = useState<Doc>(EMPTY_DOC);
  const [uploading, setUploading] = useState(false);
  // A comment that did not go out stays in place with 重发 / 删除 (design system §5.1).
  const [failed, setFailed] = useState<Doc | null>(null);
  const create = useMutation(
    orpc.comments.create.mutationOptions({
      onSuccess: () => {
        setFailed(null);
        queryClient.invalidateQueries();
        onDone?.();
      },
      onError: (_e, input) => setFailed(input.body),
    }),
  );
  const send = (doc: Doc) => create.mutate({ postId, parentId, body: doc });
  return (
    <div className="space-y-2">
      {failed && (
        <SendFailed
          text={docToText(failed)}
          error={create.error}
          pending={create.isPending}
          onRetry={() => send(failed)}
          onDiscard={() => {
            setFailed(null);
            create.reset();
          }}
        />
      )}
      <RichTextEditor
        ref={editor}
        compact
        label={parentId ? "回复" : "写评论"}
        placeholder={parentId ? "回复……" : "写评论……"}
        autoFocus={autoFocus}
        onChange={setBody}
        onUploadingChange={setUploading}
        uploads={uploads}
        contentClassName={parentId ? "min-h-6" : "min-h-12"}
        actions={
          <Button
            size="sm"
            disabled={isEmptyDoc(body) || uploading || create.isPending}
            onClick={() => {
              send(body);
              setBody(EMPTY_DOC);
              editor.current?.clear();
            }}
          >
            发送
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
    <span className={cn("rounded-sm px-1.5 py-0.5 text-xs font-medium", comment.status === "pending" ? "bg-muted text-muted-foreground" : "bg-destructive/10 text-destructive")}>
      {comment.status === "pending" ? "等待审核，暂时只有你能看到" : "未通过审核"}
    </span>
  );
}

/** Its author edits a comment in place, in the same editor. */
function EditCommentForm({ comment, onDone }: { comment: Comment; onDone: () => void }) {
  const queryClient = useQueryClient();
  const uploads = useImageUploads();
  const [body, setBody] = useState<Doc>(comment.body);
  const [uploading, setUploading] = useState(false);
  const save = useMutation(
    orpc.comments.update.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries();
        onDone();
      },
    }),
  );
  return (
    <div className="space-y-2">
      <RichTextEditor compact label="编辑评论" value={comment.body} autoFocus onChange={setBody} onUploadingChange={setUploading} uploads={uploads} contentClassName="min-h-12" />
      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          取消
        </Button>
        <Button size="sm" disabled={isEmptyDoc(body) || uploading || save.isPending} onClick={() => save.mutate({ commentId: comment.id, body })}>
          保存
        </Button>
      </div>
    </div>
  );
}

/** The comment's "更多" menu: edit (its author), delete (its author, admins and moderators), report (everyone else). */
function CommentMenu({ comment, meId, onEdit, onReport }: { comment: Comment; meId?: string; onEdit: () => void; onReport: () => void }) {
  const queryClient = useQueryClient();
  const remove = useMutation(
    orpc.comments.delete.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries();
        toast({ message: "评论已删除" });
      },
      onError: (e) => toast({ message: e.message, tone: "error" }),
    }),
  );
  const saved = useSaved("comment", comment.id, comment.bookmarked);
  const mine = !!meId && comment.author?.id === meId;
  if (!meId) return null;
  return (
    <Menu label="更多" trigger={<MoreHorizontal className="size-4" />}>
      <MenuItem onClick={saved.toggle}>{saved.on ? "取消收藏" : "收藏"}</MenuItem>
      {comment.canEdit && <MenuItem onClick={onEdit}>编辑</MenuItem>}
      {comment.canDelete && (
        <MenuItem
          danger
          hint={mine ? undefined : "以版主身份删除，记入审核记录，可以恢复"}
          onClick={() => confirm(comment.parentId ? "确定删除这条回复？" : "确定删除这条评论？有回复时会显示「该评论已删除」。") && remove.mutate({ commentId: comment.id })}
        >
          删除
        </MenuItem>
      )}
      {!mine && (
        <MenuItem danger onClick={onReport}>
          举报评论
        </MenuItem>
      )}
    </Menu>
  );
}

/** A long comment is cut at about eight lines with 展开 (and 收起 again); short ones are untouched. */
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
        <button type="button" aria-expanded={expanded} className="mt-1 text-meta font-medium text-accent-foreground hover:underline" onClick={() => setExpanded((v) => !v)}>
          {expanded ? "收起" : "展开"}
        </button>
      )}
    </>
  );
}

function CommentBody({ comment, meId, actions }: { comment: Comment; meId?: string; actions?: ReactNode }) {
  const [reporting, setReporting] = useState(false);
  const [editing, setEditing] = useState(false);
  // Deleted, kept in place because replies hang under it.
  if (comment.deleted || !comment.author)
    return <p className="rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">该评论已删除</p>;
  return (
    <>
      <div className="flex items-start gap-2">
        <AuthorLine author={comment.author} date={comment.createdAt} viaAgent={comment.viaAgent} editedAt={comment.editedAt} />
        <HeldTag comment={comment} />
        <CommentMenu comment={comment} meId={meId} onEdit={() => setEditing(true)} onReport={() => setReporting(true)} />
      </div>
      <div className="pl-[46px]">
        {editing ? (
          <EditCommentForm comment={comment} onDone={() => setEditing(false)} />
        ) : (
          <>
            <ClampedBody>
              <RichText doc={comment.body} compact />
            </ClampedBody>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              {comment.status === "published" && <ReactionBar subjectType="comment" subjectId={comment.id} reactions={comment.reactions} compact />}
              {actions}
            </div>
          </>
        )}
      </div>
      {reporting && <ReportDialog subject={{ type: "comment", id: comment.id, label: "评论" }} open onOpenChange={setReporting} />}
    </>
  );
}

/** The accepted answer, and who may mark one (the post's author or a moderator). Agents skip answered posts. */
export type AnswerState = { acceptedCommentId: string | null; canAccept: boolean };

function AcceptAnswer({ postId, comment, answer }: { postId: string; comment: Comment; answer?: AnswerState }) {
  const queryClient = useQueryClient();
  const accept = useMutation(orpc.comments.acceptAnswer.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const accepted = answer?.acceptedCommentId === comment.id;
  if (accepted)
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-success">
        <CircleCheck className="size-3.5" /> 已采纳为答案
        {answer.canAccept && (
          <button type="button" className="font-normal text-muted-foreground hover:underline" disabled={accept.isPending} onClick={() => accept.mutate({ postId, commentId: null })}>
            取消
          </button>
        )}
      </span>
    );
  if (!answer?.canAccept || comment.status !== "published") return null;
  return (
    <Button variant="link" size="sm" className="h-auto p-0 text-muted-foreground" disabled={accept.isPending} onClick={() => accept.mutate({ postId, commentId: comment.id })}>
      采纳为答案
    </Button>
  );
}

function CommentItem({ comment, postId, replies, meId, highlightId, answer }: { comment: Comment; postId: string; replies: Comment[]; meId?: string; highlightId?: string; answer?: AnswerState }) {
  const [replying, setReplying] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // Two replies show; the rest fold behind 查看另外 N 条回复 (a linked-to reply opens them).
  const FOLDED = 2;
  const open = showAll || replies.length <= FOLDED || replies.slice(FOLDED).some((r) => r.id === highlightId);
  const shown = open ? replies : replies.slice(0, FOLDED);
  return (
    <div id={`comment-${comment.id}`} className={cn("space-y-1.5", highlightId === comment.id && "-mx-3 rounded-xl bg-accent/50 px-3 py-2")}>
      <CommentBody
        comment={comment}
        meId={meId}
        actions={
          comment.deleted ? undefined : (
          <>
            <Button variant="ghost" size="sm" className="h-8 px-2 text-muted-foreground" onClick={() => setReplying((v) => !v)}>
              回复
            </Button>
            <AcceptAnswer postId={postId} comment={comment} answer={answer} />
          </>
          )
        }
      />
      {(replies.length > 0 || replying) && (
        <div className="ml-[46px] space-y-4 border-l pt-2 pl-4">
          {shown.map((r) => (
            <div key={r.id} id={`comment-${r.id}`} className={cn("space-y-1", highlightId === r.id && "-mx-3 rounded-xl bg-accent/50 px-3 py-2")}>
              <CommentBody comment={r} meId={meId} />
            </div>
          ))}
          {!open && (
            <button type="button" className="text-sm font-medium text-accent-foreground hover:underline" onClick={() => setShowAll(true)}>
              查看另外 {replies.length - FOLDED} 条回复
            </button>
          )}
          {replying && <CommentForm postId={postId} parentId={comment.id} autoFocus onDone={() => setReplying(false)} />}
        </div>
      )}
    </div>
  );
}

/** Comments, oldest or latest first (the space's default until the reader picks). Closed: no form, the banner above explains. */
export function Comments({ postId, spaceId, disabled, highlightId, answer }: { postId: string; spaceId?: string; disabled: boolean; highlightId?: string; answer?: AnswerState }) {
  const [sort, setSort] = useState<"oldest" | "latest" | undefined>();
  const list = useInfiniteQuery(orpc.comments.list.infiniteOptions({ input: (cursor) => ({ postId, limit: 100, sort, cursor }), ...pageOptions, select: flatPages }));
  const me = useQuery(orpc.me.get.queryOptions());
  const items = list.data?.items ?? [];
  const topLevel = items.filter((c) => !c.parentId);
  const count = items.filter((c) => !c.deleted).length;
  const current = list.data?.sort ?? sort ?? "oldest";
  const highlighted = items.some((c) => c.id === highlightId);
  useEffect(() => {
    if (highlighted) document.getElementById(`comment-${highlightId}`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [highlighted, highlightId]);
  return (
    <CommentSpace value={spaceId}>
    <section className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-h2 font-semibold">评论 {count > 0 && <span className="text-muted-foreground">{count}{list.hasNextPage ? "+" : ""}</span>}</h2>
        <div className="flex gap-1" role="group" aria-label="评论排序">
          {(Object.keys(COMMENT_SORTS) as (keyof typeof COMMENT_SORTS)[]).map((v) => (
            <Button key={v} size="sm" variant={current === v ? "secondary" : "ghost"} onClick={() => setSort(v)}>
              {COMMENT_SORTS[v]}
            </Button>
          ))}
        </div>
      </div>
      {list.isPending && <SkeletonList className="border-0" count={2} />}
      {list.error && <ErrorState compact error={list.error} onRetry={() => list.refetch()} />}
      {list.isSuccess && topLevel.length === 0 && !disabled && <p className="text-sm text-muted-foreground">还没有评论，来说第一句吧。</p>}
      {topLevel.map((c) => (
        <CommentItem key={c.id} comment={c} postId={postId} replies={items.filter((r) => r.parentId === c.id)} meId={me.data?.id} highlightId={highlightId} answer={answer} />
      ))}
      <LoadMore query={list} />
      {!disabled && <CommentForm postId={postId} />}
    </section>
    </CommentSpace>
  );
}

/**
 * Key moment 3 (design v0.4): the first reply on a member's first post. A banner naming who replied, the reply
 * highlighted below, and quick responses: a heart, a short thanks, following them.
 */
export function FirstReplyBanner({ postId, commentId }: { postId: string; commentId: string }) {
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
  if (!reply?.author || reply.author.id === me.data?.id) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-accent bg-accent/40 px-4 py-3 text-sm">
      <span className="mr-auto">
        <span className="font-medium">{reply.author.displayName}</span> 回复了你的第一篇帖子
      </span>
      <Button size="sm" variant="outline" disabled={act.isPending || done.includes("heart")} onClick={() => act.mutate("heart")}>
        ❤️ 谢谢
      </Button>
      <Button size="sm" variant="outline" disabled={act.isPending || done.includes("thanks")} onClick={() => act.mutate("thanks")}>
        {done.includes("thanks") ? "已回复" : "回复「谢谢欢迎！」"}
      </Button>
      {reply.author.kind === "human" && (
        <Button size="sm" variant="ghost" disabled={act.isPending || done.includes("follow")} onClick={() => act.mutate("follow")}>
          {done.includes("follow") ? "已关注" : `关注${reply.author.displayName}`}
        </Button>
      )}
      {act.error && <span className="w-full text-destructive">{act.error.message}</span>}
    </div>
  );
}
