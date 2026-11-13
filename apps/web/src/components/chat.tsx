import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell, BellOff, MessageSquareReply, MoreHorizontal, Pin, SmilePlus, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { levelUnlockText } from "@/components/levels";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { EmptyState, ErrorState, SendFailed, SkeletonList } from "@/components/ui/states";
import { Menu, MenuItem } from "@/components/ui/menu";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { RichText } from "@/components/rich-text";
import { client, orpc } from "@/lib/api";
import { conversationName, formatChatTime, formatDayLabel, REPORT_REASONS, RESTRICTION_TEXT, unreadLabel, useTyping, type ChatMessage, type Conversation, type ReportReason } from "@/lib/chat";
import { docToText, EMPTY_DOC, isEmptyDoc, type Doc } from "@/lib/richtext";
import { cn } from "@/lib/utils";

type Actor = ChatMessage["author"];

export { ActorAvatar, AgentBadge } from "@/components/actor";

/** A muted conversation's count is grey, as in iOS Messages. */
export const UnreadBadge = ({ count, muted, className }: { count: number; muted?: boolean; className?: string }) =>
  count > 0 ? (
    <span className={cn("ml-auto min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-medium", muted ? "bg-muted-foreground text-background" : "bg-primary text-primary-foreground", className)}>
      {unreadLabel(count)}
    </span>
  ) : null;

/** One row of the inbox. */
export function ConversationRow({ conversation: c, meId, active }: { conversation: Conversation; meId?: string; active?: boolean }) {
  const others = c.participants.filter((p) => p.id !== meId);
  const lead = others[0];
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const onError = (error: Error) => toast({ message: error.message, tone: "error" });
  const mute = useMutation(
    orpc.chat.mute.mutationOptions({
      onSuccess: () => (invalidate(), toast({ message: "已静音对话" })),
      onError,
    }),
  );
  const unmute = useMutation(
    orpc.chat.unmute.mutationOptions({
      onSuccess: () => (invalidate(), toast({ message: "已取消静音" })),
      onError,
    }),
  );
  return (
    <div className={cn("flex min-h-14 items-center gap-1 rounded-[10px] pr-1 hover:bg-muted", active && "bg-accent")}>
      <Link to="/messages/$roomId" params={{ roomId: c.id }} search={{ thread: undefined }} className="flex min-w-0 flex-1 items-center gap-2.5 p-2">
        {c.space ? (
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-muted text-sm">{c.space.emoji ?? "#"}</span>
        ) : lead ? (
          <ActorAvatar actor={lead} />
        ) : (
          <span className="size-9" />
        )}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <span className="truncate">{conversationName(c, meId)}</span>
            {c.muted && <BellOff className="size-3.5 shrink-0 text-muted-foreground" role="img" aria-label="已静音" />}
            {c.kind === "dm" && lead?.kind === "agent" && <AgentBadge />}
            {c.pinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label="置顶" />}
          </span>
          <span className="block truncate text-meta text-muted-foreground">
            {c.lastMessage ? `${c.kind === "dm" ? "" : `${c.lastMessage.author.displayName}：`}${c.lastMessage.excerpt}` : "还没有消息"}
          </span>
        </span>
        <UnreadBadge count={c.unreadCount} muted={c.muted} className="ml-0" />
      </Link>
      {c.kind !== "space" && (
        <Menu label="对话操作" trigger={<MoreHorizontal className="size-4" />}>
          <MenuItem onClick={() => (c.muted ? unmute : mute).mutate({ roomId: c.id })}>
            <span className="flex items-center gap-2">
              {c.muted ? <Bell className="size-4" /> : <BellOff className="size-4" />}
              {c.muted ? "取消静音" : "静音"}
            </span>
          </MenuItem>
        </Menu>
      )}
    </div>
  );
}

const QUICK_EMOJI = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];

function ReactionBar({ message }: { message: ChatMessage }) {
  const queryClient = useQueryClient();
  const toggle = useMutation(orpc.reactions.toggle.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  if (message.reactions.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {message.reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          className={cn("h-6 rounded-full border px-2 text-xs", r.reactedByMe ? "border-accent-foreground/30 bg-accent" : "hover:bg-muted")}
          onClick={() => toggle.mutate({ subjectType: "message", subjectId: message.id, emoji: r.emoji })}
        >
          {r.emoji} {r.count}
        </button>
      ))}
    </div>
  );
}

/** Pick one of the common emoji, or type any other. */
function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [other, setOther] = useState("");
  return (
    <Menu label="添加表情回应" trigger={<SmilePlus className="size-4" />}>
      <div className="flex gap-1 p-1">
        {QUICK_EMOJI.map((e) => (
          <button key={e} type="button" className="size-8 rounded-md text-lg hover:bg-muted" onClick={() => onPick(e)}>
            {e}
          </button>
        ))}
      </div>
      <form
        className="flex gap-1 p-1"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (other.trim()) onPick(other.trim());
          setOther("");
        }}
      >
        <input
          className="h-8 w-24 rounded-md border border-input bg-transparent px-2 text-sm"
          placeholder="其他表情"
          maxLength={32}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <Button size="sm" type="submit" variant="outline">
          添加
        </Button>
      </form>
    </Menu>
  );
}

export function MessageItem({
  message,
  conversation,
  onOpenThread,
  extraMenu,
  grouped = false,
}: {
  message: ChatMessage;
  conversation: Conversation;
  onOpenThread?: (id: string) => void;
  /** Continues the previous message's author within a few minutes: no avatar and name, just the text. */
  grouped?: boolean;
  /** More actions for the "更多" menu (report, …). */
  extraMenu?: (message: ChatMessage) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Doc>(message.body);
  const react = useMutation(orpc.reactions.toggle.mutationOptions({ onSuccess: invalidate }));
  const edit = useMutation(orpc.chat.edit.mutationOptions({ onSuccess: () => (setEditing(false), invalidate()) }));
  const remove = useMutation(orpc.chat.delete.mutationOptions({ onSuccess: invalidate }));
  const pin = useMutation(orpc.chat.pin.mutationOptions({ onSuccess: invalidate }));
  const unread = useMutation(orpc.chat.markUnread.mutationOptions({ onSuccess: invalidate }));
  const canPin = !message.parentId && (conversation.kind !== "space" || conversation.canModerate);

  return (
    // Focusable, so a tap on a touch screen (no hover there) brings up the message's actions too.
    <div tabIndex={0} className={cn("group relative flex gap-2.5 rounded-lg px-2 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50", grouped ? "py-0.5" : "py-1.5")}>
      {grouped ? (
        <span className="flex w-9 shrink-0 items-start justify-center pt-1 text-xs text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100" aria-hidden>
          {formatClock(message.createdAt)}
        </span>
      ) : (
        <ActorAvatar actor={message.author} />
      )}
      <div className="min-w-0 flex-1">
        {(!grouped || message.editedAt || message.pinnedAt) && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            {!grouped && (
              <>
                <span className="font-medium">{message.author.displayName}</span>
                {message.author.kind === "agent" && <AgentBadge />}
                <span className="text-meta text-muted-foreground">{formatChatTime(message.createdAt)}</span>
              </>
            )}
            {message.editedAt && !message.deleted && <span className="text-xs text-muted-foreground">（已编辑）</span>}
            {message.pinnedAt && <Pin className="size-3 text-muted-foreground" aria-label="已置顶" />}
          </div>
        )}
        {message.deleted ? (
          <p className="text-sm text-muted-foreground italic">消息已删除</p>
        ) : editing ? (
          <div className="mt-1 space-y-1.5">
            <RichTextEditor
              compact
              autoFocus
              label="编辑消息"
              value={message.body}
              onChange={setDraft}
              onSubmit={() => !isEmptyDoc(draft) && edit.mutate({ messageId: message.id, body: draft })}
              uploads={{ file: { purpose: "chat_attachment", roomId: message.roomId } }}
            />
            <div className="flex gap-1.5">
              <Button size="sm" disabled={isEmptyDoc(draft) || edit.isPending} onClick={() => edit.mutate({ messageId: message.id, body: draft })}>
                保存
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                取消
              </Button>
            </div>
          </div>
        ) : (
          <>
            <RichText doc={message.body} compact className="[&_.rt-embed]:max-w-md [&_img]:max-h-80" />
          </>
        )}
        <ReactionBar message={message} />
        {onOpenThread && message.replyCount > 0 && (
          <button type="button" className="mt-1 text-meta font-medium text-accent-foreground hover:underline" onClick={() => onOpenThread(message.id)}>
            {message.replyCount} 条回复{message.lastReplyAt && <span className="font-normal text-muted-foreground"> · 最近 {formatChatTime(message.lastReplyAt)}</span>}
          </button>
        )}
      </div>
      {!message.deleted && (
        <div className="absolute top-1 right-2 hidden items-center gap-0.5 rounded-lg border bg-background p-0.5 shadow-sm group-focus-within:flex group-hover:flex">
          {conversation.canWrite && <EmojiPicker onPick={(emoji) => react.mutate({ subjectType: "message", subjectId: message.id, emoji })} />}
          {onOpenThread && conversation.canWrite && (
            <button type="button" aria-label="在线程中回复" className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={() => onOpenThread(message.id)}>
              <MessageSquareReply className="size-4" />
            </button>
          )}
          <Menu label="更多" trigger={<MoreHorizontal className="size-4" />}>
            <MenuItem onClick={() => unread.mutate({ roomId: message.roomId, messageId: message.id })}>标为未读</MenuItem>
            {canPin && <MenuItem onClick={() => pin.mutate({ messageId: message.id, pinned: !message.pinnedAt })}>{message.pinnedAt ? "取消置顶" : "置顶"}</MenuItem>}
            {message.canEdit && (
              <MenuItem
                onClick={() => {
                  setDraft(message.body);
                  setEditing(true);
                }}
              >
                编辑
              </MenuItem>
            )}
            {message.canDelete && (
              <MenuItem danger onClick={() => confirm("删除这条消息？") && remove.mutate({ messageId: message.id })}>
                删除
              </MenuItem>
            )}
            {extraMenu?.(message)}
          </Menu>
        </div>
      )}
    </div>
  );
}

/** The message box. Enter sends, Shift+Enter starts a new line; typing tells the others (at most every 3 s). */
export function ChatComposer({ roomId, parentId, placeholder, disabled }: { roomId: string; parentId?: string; placeholder: string; disabled?: ReactNode }) {
  const queryClient = useQueryClient();
  const editor = useRef<RichTextEditorHandle>(null);
  const [body, setBody] = useState<Doc>(EMPTY_DOC);
  const [uploading, setUploading] = useState(false);
  // A message that did not go out stays in place with 重发 / 删除 (design system §5.1).
  const [failed, setFailed] = useState<Doc | null>(null);
  const lastTyping = useRef(0);
  const send = useMutation(
    orpc.chat.send.mutationOptions({
      onSuccess: () => {
        setFailed(null);
        queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
      },
      onError: (_e, input) => setFailed(input.body),
    }),
  );
  if (disabled) return <div className="border-t p-3 text-center text-sm text-muted-foreground">{disabled}</div>;
  const submit = () => {
    if (isEmptyDoc(body) || uploading || send.isPending) return;
    send.mutate({ roomId, parentId, body });
    setBody(EMPTY_DOC);
    editor.current?.clear();
  };
  return (
    <div className="border-t p-3">
      {failed && (
        <SendFailed
          className="mb-2"
          text={docToText(failed)}
          error={send.error}
          pending={send.isPending}
          onRetry={() => send.mutate({ roomId, parentId, body: failed })}
          onDiscard={() => {
            setFailed(null);
            send.reset();
          }}
        />
      )}
      <RichTextEditor
        ref={editor}
        compact
        label="消息"
        placeholder={placeholder}
        onChange={(doc) => {
          setBody(doc);
          if (Date.now() - lastTyping.current > 3000) {
            lastTyping.current = Date.now();
            client.chat.typing({ roomId }).catch(() => {});
          }
        }}
        onSubmit={submit}
        onUploadingChange={setUploading}
        uploads={{ file: { purpose: "chat_attachment", roomId } }}
        contentClassName="min-h-6"
        actions={
          <Button size="sm" disabled={isEmptyDoc(body) || uploading || send.isPending} onClick={submit}>
            发送
          </Button>
        }
      />
    </div>
  );
}

function TypingLine({ roomId, conversation, meId }: { roomId: string; conversation: Conversation; meId?: string }) {
  const ids = useTyping(roomId).filter((id) => id !== meId);
  if (ids.length === 0) return <div className="h-5" />;
  const names = ids.map((id) => conversation.participants.find((p) => p.id === id)?.displayName).filter(Boolean);
  return <div className="h-5 px-4 text-xs text-muted-foreground">{names.length ? `${names.join("、")} 正在输入…` : "有人正在输入…"}</div>;
}

/**
 * A conversation: pinned messages, the messages (newest at the bottom, older ones on demand), the
 * composer. Marks the conversation read as new messages arrive while it is open.
 */
/** Why the viewer cannot write in a conversation, or undefined when they can. */
export const cannotWrite = (c: Conversation) => {
  if (c.canWrite) return undefined;
  if (c.restriction === "level_too_low" && c.requiredLevel) return `${levelUnlockText(c.requiredLevel)}：成员给你的帖子和评论点赞可以升级`;
  return c.restriction ? RESTRICTION_TEXT[c.restriction] : "加入空间后才能发消息";
};

export function ConversationView({
  conversation,
  meId,
  onOpenThread,
  header,
  extraMenu,
  composerDisabled,
}: {
  conversation: Conversation;
  meId?: string;
  onOpenThread: (id: string) => void;
  header?: ReactNode;
  extraMenu?: (message: ChatMessage) => ReactNode;
  /** Why the viewer cannot write here, shown instead of the composer. */
  composerDisabled?: ReactNode;
}) {
  const queryClient = useQueryClient();
  const roomId = conversation.id;
  const messages = useInfiniteQuery(
    orpc.chat.messages.infiniteOptions({
      input: (cursor: string | undefined) => ({ roomId, limit: 50, cursor }),
      initialPageParam: undefined,
      getNextPageParam: (last) => last.nextCursor ?? undefined,
    }),
  );
  const pins = useQuery(orpc.chat.pins.queryOptions({ input: { roomId } }));
  const markRead = useMutation(orpc.chat.markRead.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.conversations.key() }) }));
  const items = (messages.data?.pages.flatMap((p) => p.items) ?? []).slice().reverse();
  const newest = items.at(-1)?.id;
  const oldest = items[0]?.id;
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true); // pinned to the bottom until the reader scrolls up
  const last = useRef<{ roomId?: string; newest?: string; oldest?: string; height: number }>({ height: 0 });

  // Newest at the bottom: stay pinned there for new messages (and my own); when an older page is added above, keep what the reader was looking at.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !newest) return;
    const prev = last.current;
    const firstLoad = prev.roomId !== roomId || !prev.newest;
    const prepended = !firstLoad && prev.oldest !== oldest && prev.newest === newest;
    if (prepended) el.scrollTop += el.scrollHeight - prev.height;
    else if (firstLoad || stuck.current || items.at(-1)?.author.id === meId) el.scrollTop = el.scrollHeight;
    last.current = { roomId, newest, oldest, height: el.scrollHeight };
    if (!prepended) markRead.mutate({ roomId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest, oldest, roomId]);
  const onScroll = () => {
    const el = scroller.current;
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      {!!pins.data?.items.length && (
        <div className="border-b bg-sidebar px-4 py-2 text-sm">
          {pins.data.items.slice(0, 3).map((m) => (
            <p key={m.id} className="flex items-center gap-1.5 truncate">
              <Pin className="size-3 shrink-0 text-muted-foreground" />
              <span className="font-medium">{m.author.displayName}：</span>
              <span className="truncate text-muted-foreground">{m.bodyText}</span>
            </p>
          ))}
        </div>
      )}
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] px-2 py-3">
        {messages.hasNextPage && (
          <div className="pb-2 text-center">
            <Button size="sm" variant="ghost" disabled={messages.isFetchingNextPage} onClick={() => messages.fetchNextPage()}>
              加载更早的消息
            </Button>
          </div>
        )}
        {messages.isPending && <SkeletonList className="border-0" count={4} />}
        {messages.error && <ErrorState compact error={messages.error} onRetry={() => messages.refetch()} />}
        {messages.isSuccess && items.length === 0 && <EmptyState compact icon={MessageSquareReply} title="还没有消息" description="说点什么，打个招呼吧。" />}
        {items.map((m, i) => {
          const day = new Date(m.createdAt).toDateString();
          return (
            <Fragment key={m.id}>
              {(i === 0 || day !== new Date(items[i - 1]!.createdAt).toDateString()) && <DateSeparator date={new Date(m.createdAt)} />}
              <MessageItem message={m} conversation={conversation} onOpenThread={onOpenThread} extraMenu={extraMenu} grouped={continues(items[i - 1], m)} />
            </Fragment>
          );
        })}
      </div>
      <TypingLine roomId={roomId} conversation={conversation} meId={meId} />
      <ChatComposer roomId={roomId} placeholder={`发消息给 ${conversationName(conversation, meId)}`} disabled={composerDisabled ?? cannotWrite(conversation)} />
    </div>
  );
}

/** The same author writing again within five minutes on the same day reads as one group, like Slack. */
const formatClock = (d: Date | string) => new Date(d).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const GROUP_MS = 5 * 60_000;
function continues(prev: ChatMessage | undefined, m: ChatMessage) {
  if (!prev || prev.author.id !== m.author.id || prev.deleted || m.deleted) return false;
  const a = new Date(prev.createdAt);
  const b = new Date(m.createdAt);
  return a.toDateString() === b.toDateString() && b.getTime() - a.getTime() < GROUP_MS;
}

/** 今天 / 昨天 / 10月3日 between the days of a conversation. */
function DateSeparator({ date }: { date: Date }) {
  return (
    <div role="separator" className="my-3 flex items-center gap-3 px-2 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span className="rounded-full bg-muted px-2.5 py-0.5">{formatDayLabel(date)}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** A thread beside (or, on phones, instead of) the conversation. */
export function ThreadPanel({
  conversation,
  messageId,
  onClose,
  extraMenu,
}: {
  conversation: Conversation;
  messageId: string;
  onClose: () => void;
  extraMenu?: (message: ChatMessage) => ReactNode;
}) {
  const thread = useQuery({ ...orpc.chat.thread.queryOptions({ input: { messageId, limit: 100 } }), retry: false });
  const title = conversation.space ? conversation.space.name : "对话";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between border-b px-4 py-3">
        <h2 className="text-body font-semibold">线程 · {title}</h2>
        <button type="button" aria-label="关闭线程" className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {thread.isPending && <SkeletonList className="border-0" count={2} />}
        {thread.isError && <ErrorState compact title="找不到这条消息" error={thread.error} />}
        {thread.data && (
          <>
            <MessageItem message={thread.data.root} conversation={conversation} extraMenu={extraMenu} />
            <div className="my-2 flex items-center gap-2 px-2 text-xs text-muted-foreground">
              {thread.data.root.replyCount} 条回复 <span className="h-px flex-1 bg-border" />
            </div>
            {thread.data.items.map((m) => (
              <MessageItem key={m.id} message={m} conversation={conversation} extraMenu={extraMenu} />
            ))}
          </>
        )}
      </div>
      {thread.data && !thread.data.root.deleted && (
        <ChatComposer roomId={conversation.id} parentId={thread.data.root.id} placeholder="在线程中回复" disabled={cannotWrite(conversation)} />
      )}
    </div>
  );
}

/** New DM: one person opens a 1:1 conversation; two or more start a group DM (people only, up to 10). */
export function NewConversationDialog({ open, onOpenChange, onOpened }: { open: boolean; onOpenChange: (open: boolean) => void; onOpened: (roomId: string) => void }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Actor[]>([]);
  const people = useQuery({ ...orpc.chat.people.queryOptions({ input: { q: q || undefined, limit: 20 } }), enabled: open });
  const openDm = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (c) => onOpened(c.id) }));
  const createGroup = useMutation(orpc.chat.createGroup.mutationOptions({ onSuccess: (c) => onOpened(c.id) }));
  const group = picked.length > 1;
  const error = openDm.error ?? createGroup.error;
  const start = () => (group ? createGroup.mutate({ actorIds: picked.map((p) => p.id) }) : picked[0] && openDm.mutate({ actorId: picked[0].id }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="新建私信">
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-sm">
              {p.displayName}
              <button type="button" aria-label={`移除 ${p.displayName}`} onClick={() => setPicked(picked.filter((x) => x.id !== p.id))}>
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        className="h-10 rounded-[10px] border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        placeholder="搜索成员或 Agent"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      <div className="max-h-72 space-y-0.5 overflow-y-auto">
        {people.data?.items
          .filter((p) => !picked.some((x) => x.id === p.id))
          .map((p) => {
            // Agents talk 1:1, never in group DMs.
            const unavailable = p.kind === "agent" && picked.length > 0 ? "Agent · 不能加入群组私信" : p.restriction ? RESTRICTION_TEXT[p.restriction] : null;
            return (
              <button
                key={p.id}
                type="button"
                disabled={!!unavailable || picked.length >= 9}
                className="flex w-full items-center gap-2.5 rounded-[10px] p-2 text-left hover:bg-muted disabled:opacity-60"
                onClick={() => {
                  setPicked(p.kind === "agent" ? [p] : [...picked.filter((x) => x.kind !== "agent"), p]);
                  setQ("");
                }}
              >
                <ActorAvatar actor={p} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {p.displayName} {p.kind === "agent" && <AgentBadge />}
                  </span>
                  <span className="block truncate text-meta text-muted-foreground">{unavailable ?? p.headline ?? `@${p.handle}`}</span>
                </span>
              </button>
            );
          })}
      </div>
      <p className="text-xs text-muted-foreground">最多 10 人。超过 2 人会建成群组私信。</p>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <Button disabled={picked.length === 0 || openDm.isPending || createGroup.isPending} onClick={start}>
        开始对话
      </Button>
    </Dialog>
  );
}

/**
 * Report a message or a member to the admins and moderators (design: 举报对话框). Reasons:
 * harassment, spam, guideline violation, other; a note is optional.
 */
export function ReportDialog({
  subject,
  open,
  onOpenChange,
}: {
  subject: { type: "message" | "member" | "post" | "comment"; id: string; label: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [reason, setReason] = useState<ReportReason>("harassment");
  const [note, setNote] = useState("");
  const report = useMutation(orpc.reports.create.mutationOptions());
  if (report.isSuccess) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title="已举报" description="管理员和版主会查看并处理。对方不会知道是谁举报的。">
        <Button onClick={() => onOpenChange(false)}>好的</Button>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`举报${subject.label}`} description="举报会交给管理员和版主处理。">
      <div className="space-y-1.5" role="radiogroup" aria-label="举报原因">
        {(Object.keys(REPORT_REASONS) as ReportReason[]).map((r) => (
          <label key={r} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm has-checked:border-accent-foreground/40 has-checked:bg-accent">
            <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
            {REPORT_REASONS[r]}
            {r === "guidelines" && (
              <a href="/rules" target="_blank" className="ml-auto text-xs text-accent-foreground hover:underline">
                查看社区规则
              </a>
            )}
          </label>
        ))}
      </div>
      <textarea
        className="w-full rounded-[10px] border border-input bg-transparent px-3 py-2 text-sm"
        rows={3}
        maxLength={1000}
        placeholder="补充说明（可选）"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {report.error && <p className="text-sm text-destructive">{report.error.message}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button variant="destructive" disabled={report.isPending} onClick={() => report.mutate({ subjectType: subject.type, subjectId: subject.id, reason, note: note || null })}>
          提交举报
        </Button>
      </div>
    </Dialog>
  );
}

/** "举报消息" in each message's menu (not on your own), and the dialog it opens. */
export function useReportMessage(meId: string | undefined) {
  const [reporting, setReporting] = useState<string | null>(null);
  const extraMenu = (m: ChatMessage) =>
    m.author.id !== meId ? (
      <MenuItem danger onClick={() => setReporting(m.id)}>
        举报消息
      </MenuItem>
    ) : null;
  const dialog = reporting ? (
    <ReportDialog key={reporting} subject={{ type: "message", id: reporting, label: "消息" }} open onOpenChange={(o) => !o && setReporting(null)} />
  ) : null;
  return { extraMenu, dialog };
}
