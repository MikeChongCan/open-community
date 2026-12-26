import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell, BellOff, BookmarkCheck, MessageSquareReply, MoreHorizontal, Pin, SmilePlus, X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { plural, t } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { intlTag, dayOf, formatClock } from "@terminus/client";
import { ActorAvatar, AgentBadge } from "@/components/actor";
import { Button } from "@/components/ui/button";
import { askToConfirm } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { EmptyState, ErrorState, SendFailed, SkeletonList, QueryState } from "@/components/ui/states";
import { Menu, MenuItem, menuRow } from "@/components/ui/menu";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/editor";
import { RichText } from "@/components/rich-text";
import { useSaved } from "@/components/saved";
import { client, orpc, isMissing } from "@/lib/api";
import { conversationName, formatChatTime, formatDayLabel, formatInboxTime, REPORT_REASONS, RESTRICTION_TEXT, unreadLabel, useTyping, type ChatMessage, type Conversation, type ReportReason } from "@/lib/chat";
import { docToText, isEmptyDoc, type Doc } from "@/lib/richtext";
import { chatPlace, discardMessage, isSending, resendMessage, sendMessage, unsent, useMessageDraft, writeMessage } from "@/lib/message-draft";
import { shouldSendTyping } from "@/lib/typing";
import { continues, firstNew, type NewMark } from "@/lib/message-list";
import { currentClass } from "@/components/ui/selected";
import { cn } from "@/lib/utils";
import { useViewerId } from "@/lib/viewer";

type Actor = ChatMessage["author"];

export { ActorAvatar, AgentBadge } from "@/components/actor";

/** A muted conversation's count is grey, as in iOS Messages. */
export const UnreadBadge = ({ count, muted, className }: { count: number; muted?: boolean; className?: string }) =>
  count > 0 ? (
    <span className={cn("ml-auto min-w-5 rounded-full px-1.5 text-center text-xs leading-5 font-medium", muted ? "bg-muted-foreground text-background" : "bg-primary text-primary-foreground", className)}>
      {unreadLabel(count)}
    </span>
  ) : null;

/** Who a conversation is with: a chat space's emoji, one face, or two overlapped faces for a group. */
export function ConversationAvatar({ conversation: c, meId }: { conversation: Conversation; meId?: string }) {
  if (c.space) return <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-sm">{c.space.emoji ?? "#"}</span>;
  const [first, second] = c.participants.filter((p) => p.id !== meId);
  if (!first) return <span className="size-9 shrink-0" />;
  if (c.kind !== "group" || !second) return <ActorAvatar actor={first} />;
  return (
    <span className="relative size-9 shrink-0">
      <ActorAvatar actor={first} size={24} className="absolute top-0 left-0" />
      <ActorAvatar actor={second} size={24} className="absolute right-0 bottom-0 rounded-full ring-2 ring-sidebar" />
    </span>
  );
}

/** Mute and unmute, for a DM or a group. */
export function useMute() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const onError = (error: Error) => toast({ message: error.message, tone: "error" });
  const mute = useMutation(orpc.chat.mute.mutationOptions({ onSuccess: () => (invalidate(), toast({ message: t`Conversation muted` })), onError }));
  const unmute = useMutation(orpc.chat.unmute.mutationOptions({ onSuccess: () => (invalidate(), toast({ message: t`Conversation unmuted` })), onError }));
  return (c: Conversation) => (c.muted ? unmute : mute).mutate({ roomId: c.id });
}

export function MuteMenuItem({ conversation: c, onClick }: { conversation: Conversation; onClick: () => void }) {
  const { t } = useLingui();
  return (
    <MenuItem className={menuRow} onClick={onClick}>
      {c.muted ? <Bell className="size-4 shrink-0" /> : <BellOff className="size-4 shrink-0" />}
      {c.muted ? t`Unmute` : t`Mute`}
    </MenuItem>
  );
}

/**
 * One row of the inbox: who, the last words, and when. From 1024px the actions take the time's place on hover or focus;
 * below it they are in the conversation's header.
 */
export function ConversationRow({ conversation: c, meId, active }: { conversation: Conversation; meId?: string; active?: boolean }) {
  const { t } = useLingui();
  const lead = c.participants.find((p) => p.id !== meId);
  const toggleMute = useMute();
  const menu = c.kind !== "space";
  const unread = c.unreadCount > 0 && !c.muted;
  const at = c.lastMessageAt ? new Date(c.lastMessageAt) : null;
  // A message of only pictures or videos has no words to show.
  const excerpt = c.lastMessage?.excerpt || t`Attachment`;
  return (
    <div className={cn("group relative flex min-h-14 items-center rounded-lg hover:bg-muted", active && currentClass)}>
      <Link to="/messages/$roomId" params={{ roomId: c.id }} search={{ thread: undefined }} className="flex min-w-0 flex-1 items-center gap-2.5 p-2">
        <ConversationAvatar conversation={c} meId={meId} />
        <span className="min-w-0 flex-1">
          {/* With large text the time takes a line of its own rather than leaving its row. */}
          <span className="flex flex-wrap items-center gap-x-1.5 text-sm font-medium">
            <span className="flex min-w-0 flex-[1_1_7rem] items-center gap-1.5">
              <span className={cn("truncate", unread && "font-semibold")}>{conversationName(c, meId)}</span>
              {c.muted && <BellOff className="size-3.5 shrink-0 text-muted-foreground" role="img" aria-label={t`Muted`} />}
              {c.kind === "dm" && lead?.kind === "agent" && <AgentBadge />}
              {c.pinned && <Pin className="size-3.5 shrink-0 text-muted-foreground" aria-label={t`Pinned`} />}
            </span>
            {at && (
              <time dateTime={at.toISOString()} className={cn("ml-auto shrink-0 pl-1 text-meta font-normal", !active && "text-muted-foreground", menu && "lg:group-focus-within:invisible lg:group-hover:invisible")}>
                {formatInboxTime(at)}
              </time>
            )}
          </span>
          <span className="flex items-center gap-2">
            <span className={cn("block min-w-0 flex-1 truncate text-meta", !active && !unread && "text-muted-foreground")}>
              {c.lastMessage ? (c.kind === "dm" ? excerpt : lastLine(c.lastMessage.author.displayName, excerpt)) : t`No messages yet`}
            </span>
            <UnreadBadge count={c.unreadCount} muted={c.muted} className="ml-0 shrink-0" />
          </span>
        </span>
      </Link>
      {menu && (
        <div className="pointer-events-none absolute top-1 right-1 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 has-data-popup-open:pointer-events-auto has-data-popup-open:opacity-100 max-lg:hidden">
          <Menu label={t`Conversation actions`} trigger={<MoreHorizontal className="size-4" />}>
            <MuteMenuItem conversation={c} onClick={() => toggleMute(c)} />
          </Menu>
        </div>
      )}
    </div>
  );
}

const QUICK_EMOJI = ["👍", "❤️", "😂", "🎉", "🙏", "👀"];

/** "Name: excerpt" in the inbox and the pinned strip. */
const lastLine = (name: string, excerpt: string) => t({ message: `${name}: ${excerpt}`, comment: "Author name and message excerpt in a chat list" });

function ReactionBar({ message, className }: { message: ChatMessage; className?: string }) {
  const queryClient = useQueryClient();
  const toggle = useMutation(orpc.reactions.toggle.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  if (message.reactions.length === 0) return null;
  return (
    <div className={cn("mt-1 flex flex-wrap gap-1", className)}>
      {message.reactions.map((r) => (
        <button
          key={r.emoji}
          type="button"
          className={cn("min-h-6 rounded-full border px-2 text-xs", r.reactedByMe ? "border-accent-foreground/30 bg-accent" : "hover:bg-muted")}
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
  const { t } = useLingui();
  const [other, setOther] = useState("");
  return (
    <Menu label={t`Add reaction`} trigger={<SmilePlus className="size-4" />}>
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
        <input aria-label={t`Other emoji`}
          className="h-8 w-24 rounded-lg border border-input bg-transparent px-2 text-sm"
          placeholder={t`Other emoji`}
          maxLength={32}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
        />
        <Button size="sm" type="submit" variant="outline" className="shrink-0">
          <Trans>Add</Trans>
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
  onMarkedUnread,
  grouped = false,
}: {
  message: ChatMessage;
  conversation: Conversation;
  onOpenThread?: (id: string) => void;
  /** Continues the previous message's author within a few minutes: no avatar and name, just the text. */
  grouped?: boolean;
  /** More actions for the "More" menu (report, …). */
  extraMenu?: (message: ChatMessage) => ReactNode;
  onMarkedUnread?: () => void;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() });
  const [editing, setEditing] = useState(false);
  const replies = message.replyCount;
  const lastReply = message.lastReplyAt ? formatChatTime(message.lastReplyAt) : "";
  const [draft, setDraft] = useState<Doc>(message.body);
  const react = useMutation(orpc.reactions.toggle.mutationOptions({ onSuccess: invalidate }));
  const edit = useMutation(orpc.chat.edit.mutationOptions({ onSuccess: () => (setEditing(false), invalidate()) }));
  const remove = useMutation(orpc.chat.delete.mutationOptions({ onSuccess: invalidate }));
  const pin = useMutation(orpc.chat.pin.mutationOptions({ onSuccess: invalidate }));
  const unread = useMutation(orpc.chat.markUnread.mutationOptions({ onSuccess: () => (onMarkedUnread?.(), invalidate()) }));
  const canPin = !message.parentId && (conversation.kind !== "space" || conversation.canModerate);
  const saved = useSaved("message", message.id, message.bookmarked);
  // Your own words are filled. From `shell` up everyone shares the left column; phones read like the apps: mine on the
  // right, everyone else's in bubbles on the left, and a DM names nobody.
  const mine = useViewerId() === message.author.id;
  const faceless = mine || conversation.kind === "dm";

  return (
    // Focusable, so a tap on a touch screen (no hover there) brings up the message's actions too.
    <div tabIndex={0} className={cn("group relative flex gap-2.5 rounded-lg px-2 outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background", grouped ? "py-0.5" : "py-1.5", mine && "max-shell:justify-end")}>
      {grouped ? (
        <span className={cn("flex w-9 shrink-0 items-start justify-center pt-1 text-xs text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100", faceless && "max-shell:hidden")} aria-hidden>
          {formatClock(message.createdAt)}
        </span>
      ) : (
        <ActorAvatar actor={message.author} className={cn(faceless && "max-shell:hidden")} />
      )}
      <div className={cn("min-w-0 flex-1 max-shell:flex max-shell:flex-col", mine ? "max-shell:items-end" : "max-shell:items-start")}>
        {(!grouped || message.editedAt || message.pinnedAt || saved.on) && (
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            {!grouped && (
              <>
                <span className={cn("flex min-w-0 items-center gap-1.5", faceless && "max-shell:sr-only")}>
                  <span className="min-w-0 font-medium wrap-anywhere">{message.author.displayName}</span>
                  {message.author.kind === "agent" && <AgentBadge />}
                </span>
                <span className="text-meta text-muted-foreground">{formatChatTime(message.createdAt)}</span>
              </>
            )}
            {message.editedAt && !message.deleted && <span className="text-meta text-muted-foreground">{t`(edited)`}</span>}
            {message.pinnedAt && <Pin className="size-3 text-muted-foreground" aria-label={t`Pinned`} />}
            {saved.on && !message.deleted && <BookmarkCheck className="size-3 text-primary" aria-label={t({ message: "Saved", context: "bookmark" })} />}
          </div>
        )}
        {message.deleted ? (
          <p className="text-sm text-muted-foreground italic">
            <Trans>Message deleted</Trans>
          </p>
        ) : editing ? (
          <div className="mt-1 w-full space-y-1.5">
            <RichTextEditor
              compact
              autoFocus
              label={t`Edit message`}
              value={message.body}
              onChange={setDraft}
              onSubmit={() => !isEmptyDoc(draft) && edit.mutate({ messageId: message.id, body: draft })}
              uploads={{ file: { purpose: "chat_attachment", roomId: message.roomId } }}
            />
            <div className="flex flex-wrap gap-1.5">
              <Button size="sm" disabled={isEmptyDoc(draft) || edit.isPending} onClick={() => edit.mutate({ messageId: message.id, body: draft })}>
                <Trans>Save</Trans>
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                <Trans>Cancel</Trans>
              </Button>
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "max-shell:max-w-[85%] max-shell:has-[.grid]:w-full max-shell:has-[iframe]:w-full",
              mine
                ? "mt-0.5 w-fit max-w-full rounded-xl bg-accent px-3 py-1.5 has-[iframe]:w-full"
                : "max-shell:w-fit max-shell:rounded-xl max-shell:border max-shell:bg-card max-shell:px-3 max-shell:py-1.5",
            )}
          >
            {/* On the accent fill a quote keeps ink, and code takes the card so it still reads as code. */}
            <RichText doc={message.body} compact className={cn("[&_.rt-embed]:max-w-md [&_img]:max-h-80", mine && "[&_blockquote]:text-foreground [&_code]:bg-card [&_pre]:bg-card")} />
          </div>
        )}
        <ReactionBar message={message} className={cn(mine && "max-shell:justify-end")} />
        {onOpenThread && message.replyCount > 0 && (
          <button type="button" className="mt-1 block min-h-6 text-meta font-medium text-foreground hover:underline" onClick={() => onOpenThread(message.id)}>
            <Plural value={replies} one="# reply" other="# replies" />
            {message.lastReplyAt && (
              <span className="font-normal text-muted-foreground">
                {" · "}
                <Trans>Last {lastReply}</Trans>
              </span>
            )}
          </button>
        )}
      </div>
      {!message.deleted && (
        // On a phone a bubble fills the row, so the actions sit above it, on its side (below the first one of a list).
        <div
          className={cn(
            "absolute top-1 right-2 z-10 hidden items-center gap-0.5 rounded-lg border bg-popover p-0.5 shadow-float group-focus-within:flex group-hover:flex",
            "max-shell:top-auto max-shell:bottom-full max-shell:group-first:top-full max-shell:group-first:bottom-auto",
            !mine && "max-shell:right-auto max-shell:left-2",
          )}
        >
          {conversation.canWrite && <EmojiPicker onPick={(emoji) => react.mutate({ subjectType: "message", subjectId: message.id, emoji })} />}
          {onOpenThread && conversation.canWrite && (
            <button type="button" aria-label={t`Reply in thread`} className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted" onClick={() => onOpenThread(message.id)}>
              <MessageSquareReply className="size-4" />
            </button>
          )}
          <Menu label={t`More`} trigger={<MoreHorizontal className="size-4" />}>
            <MenuItem onClick={saved.toggle}>{saved.on ? t`Unsave` : t({ message: "Save", context: "bookmark" })}</MenuItem>
            <MenuItem onClick={() => unread.mutate({ roomId: message.roomId, messageId: message.id })}>{t`Mark as unread`}</MenuItem>
            {canPin && <MenuItem onClick={() => pin.mutate({ messageId: message.id, pinned: !message.pinnedAt })}>{message.pinnedAt ? t`Unpin` : t`Pin`}</MenuItem>}
            {message.canEdit && (
              <MenuItem
                onClick={() => {
                  setDraft(message.body);
                  setEditing(true);
                }}
              >
                <Trans>Edit</Trans>
              </MenuItem>
            )}
            {message.canDelete && (
              <MenuItem danger onClick={async () => (await askToConfirm({ title: t`Delete this message?`, action: t`Delete message` })) && remove.mutate({ messageId: message.id })}>
                <Trans>Delete</Trans>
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
export function ChatComposer({
  roomId,
  parentId,
  placeholder,
  disabled,
  autoFocus,
  editorRef,
}: {
  roomId: string;
  parentId?: string;
  placeholder: string;
  disabled?: ReactNode;
  autoFocus?: boolean;
  editorRef?: RefObject<RichTextEditorHandle | null>;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const own = useRef<RichTextEditorHandle>(null);
  const editor = editorRef ?? own;
  const place = chatPlace(useViewerId(), roomId, parentId);
  const draft = useMessageDraft(place);
  const { body } = draft;
  const [uploading, setUploading] = useState(false);
  const lastTyping = useRef(0);
  const create = useMutation(orpc.chat.send.mutationOptions({ onSuccess: () => void queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  const send = async (doc: Doc, clientKey: string) => {
    const message = await create.mutateAsync({ roomId, parentId, body: doc, clientKey });
    // It had arrived before, and someone took it down since: without a word it would just vanish.
    if (message.deleted) toast({ message: t`Message deleted` });
  };
  if (disabled) return <div className="border-t p-3 text-center text-sm text-muted-foreground">{disabled}</div>;
  const submit = () => {
    if (isEmptyDoc(body) || uploading || isSending(draft)) return;
    void sendMessage(place, send);
    editor.current?.clear();
  };
  return (
    <div className="border-t p-3">
      {/* A message that did not go out stays in place with Resend / Delete (design system §5.1). */}
      {unsent(draft).map((message) => (
        <SendFailed
          key={message.id}
          // Where a sent message would be: the text column of the list above.
          className="mb-2 pl-[50px] max-shell:items-end max-shell:pl-0 max-shell:[&>p:last-child]:justify-end max-shell:[&>p:last-child]:text-right"
          text={docToText(message.body)}
          error={message.error}
          pending={message.sending}
          onRetry={() => void resendMessage(place, message.id, send)}
          onDiscard={() => discardMessage(place, message.id)}
        />
      ))}
      <RichTextEditor
        ref={editor}
        compact
        autoFocus={autoFocus}
        label={t`Message`}
        placeholder={placeholder}
        value={body}
        onChange={(doc) => {
          writeMessage(place, doc);
          if (shouldSendTyping(doc, lastTyping.current, Date.now())) {
            lastTyping.current = Date.now();
            client.chat.typing({ roomId }).catch(() => {});
          }
        }}
        onSubmit={submit}
        onUploadingChange={setUploading}
        uploads={{ file: { purpose: "chat_attachment", roomId } }}
        contentClassName="min-h-6"
        actions={
          // The press keeps the focus in the message box, so the on-screen keyboard stays up for the next message.
          <Button size="sm" disabled={isEmptyDoc(body) || uploading || isSending(draft)} onMouseDown={(e) => e.preventDefault()} onClick={submit}>
            <Trans>Send</Trans>
          </Button>
        }
      />
    </div>
  );
}

function TypingLine({ roomId, conversation, meId }: { roomId: string; conversation: Conversation; meId?: string }) {
  const ids = useTyping(roomId).filter((id) => id !== meId);
  if (ids.length === 0) return <div className="h-5" />;
  const found = ids.map((id) => conversation.participants.find((p) => p.id === id)?.displayName).filter((n): n is string => !!n);
  const names = new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(found);
  return (
    <div className="h-5 truncate px-4 text-meta text-muted-foreground">
      {found.length ? plural(found.length, { one: `${names} is typing…`, other: `${names} are typing…` }) : <Trans>Someone is typing…</Trans>}
    </div>
  );
}

/** Why the viewer cannot write in a conversation, or undefined when they can. */
export const cannotWrite = (c: Conversation) => {
  if (c.canWrite) return undefined;
  const level = c.requiredLevel;
  if (c.restriction === "level_too_low" && level) return t`Unlocks at level ${level}. You level up when members like your posts and comments.`;
  return c.restriction ? RESTRICTION_TEXT[c.restriction] : t`Join the space to send messages`;
};

/**
 * Runs `run` for each new `key` once the member can see it: now, or when this window is next visible and focused (`away`).
 */
function useWhenSeen(key: string | undefined, run: (away: boolean) => void) {
  useEffect(() => {
    if (!key) return;
    const seen = () => document.visibilityState === "visible" && document.hasFocus();
    if (seen()) return run(false);
    const stop = () => {
      window.removeEventListener("focus", later);
      document.removeEventListener("visibilitychange", later);
    };
    const later = () => {
      if (!seen()) return;
      stop();
      run(true);
    };
    window.addEventListener("focus", later);
    document.addEventListener("visibilitychange", later);
    return stop;
    // `run` is the latest render's; only a new key runs it again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/**
 * A conversation: pinned messages, the messages (newest at the bottom, older ones on demand), the composer. Marks the
 * conversation read as new messages arrive where the member can see them.
 */
/** Each conversation gets its own view and message box, so a draft never follows the reader to another one. */
export const ConversationView = (props: Parameters<typeof Room>[0]) => <Room key={props.conversation.id} {...props} />;

function Room({
  conversation,
  meId,
  onOpenThread,
  header,
  extraMenu,
  composerDisabled,
  autoFocus,
}: {
  conversation: Conversation;
  meId?: string;
  onOpenThread: (id: string) => void;
  header?: ReactNode;
  extraMenu?: (message: ChatMessage) => ReactNode;
  /** Why the viewer cannot write here, shown instead of the composer. */
  composerDisabled?: ReactNode;
  /** Put the caret in the message box on opening (a wide screen, where no keyboard covers the messages). */
  autoFocus?: boolean;
}) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const roomId = conversation.id;
  const roomName = conversationName(conversation, meId);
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
  const last = useRef<{ newest?: string; oldest?: string; height: number }>({ height: 0 });

  // Newest at the bottom: stay pinned there for new messages (and my own); when an older page is added above, keep what the reader was looking at.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !newest) return;
    const prev = last.current;
    const firstLoad = !prev.newest;
    const prepended = !firstLoad && prev.oldest !== oldest && prev.newest === newest;
    if (prepended) el.scrollTop += el.scrollHeight - prev.height;
    else if (firstLoad || stuck.current || items.at(-1)?.author.id === meId) el.scrollTop = el.scrollHeight;
    last.current = { newest, oldest, height: el.scrollHeight };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest, oldest]);
  // "New messages" stays where reading began: on opening, and again for what came while the window was away.
  const [newMark, setNewMark] = useState<NewMark>();
  const opened = useRef(false);
  useWhenSeen(newest && `${roomId}:${newest}`, (away) => {
    const move = away || !opened.current;
    opened.current = true;
    markRead.mutateAsync({ roomId }).then(
      ({ previous }) => move && setNewMark({ after: previous }),
      () => {},
    );
  });
  const firstNewAt = firstNew(items, newMark, meId, !!messages.hasNextPage);
  // The line arrives after the messages: a reader at the newest one stays there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [firstNewAt]);
  const composer = useRef<RichTextEditorHandle>(null);
  const disabled = composerDisabled ?? cannotWrite(conversation);
  const onScroll = () => {
    const el = scroller.current;
    if (el) stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  // The keyboard or a growing composer shrinks the list: a reader at the newest message stays there.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      {!!pins.data?.items.length && (
        <div className="border-b bg-sidebar px-4 py-2 text-sm">
          {pins.data.items.slice(0, 3).map((m) => (
            // A short window keeps one pinned line.
            <p key={m.id} className="flex min-w-0 items-center gap-1.5 truncate short-window:[&:nth-child(n+2)]:hidden">
              <Pin className="size-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{lastLine(m.author.displayName, m.bodyText)}</span>
            </p>
          ))}
        </div>
      )}
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] px-2 py-3">
        {messages.hasNextPage && (
          <div className="pb-2 text-center">
            <Button size="sm" variant="ghost" disabled={messages.isFetchingNextPage} onClick={() => messages.fetchNextPage()}>
              <Trans>Load earlier messages</Trans>
            </Button>
          </div>
        )}
        {!messages.data && <QueryState compact query={messages} skeleton={<SkeletonList className="border-0 bg-transparent" count={4} />} />}
        {messages.isSuccess && items.length === 0 && (
          <EmptyState
            compact
            icon={MessageSquareReply}
            title={t`No messages yet`}
            {...(disabled
              ? { noAction: "The message box says why the viewer cannot write" }
              : {
                  description: t`Say something to break the ice.`,
                  action: (
                    <Button size="sm" variant="outline" onClick={() => composer.current?.focus()}>
                      <Trans>Write a message</Trans>
                    </Button>
                  ),
                })}
          />
        )}
        {items.map((m, i) => {
          const day = dayOf(new Date(m.createdAt));
          return (
            <Fragment key={m.id}>
              {(i === 0 || day !== dayOf(new Date(items[i - 1]!.createdAt))) && <DateSeparator date={new Date(m.createdAt)} />}
              {i === firstNewAt && <NewSeparator />}
              <MessageItem
                message={m}
                conversation={conversation}
                onOpenThread={onOpenThread}
                extraMenu={extraMenu}
                onMarkedUnread={() => setNewMark({ from: m.id })}
                grouped={i !== firstNewAt && continues(items[i - 1], m)}
              />
            </Fragment>
          );
        })}
      </div>
      <TypingLine roomId={roomId} conversation={conversation} meId={meId} />
      <ChatComposer roomId={roomId} placeholder={t`Message ${roomName}`} disabled={disabled} autoFocus={autoFocus} editorRef={composer} />
    </div>
  );
}

/** Today / Yesterday / October 3 between the days of a conversation. */
function DateSeparator({ date }: { date: Date }) {
  return (
    <div role="separator" className="my-3 flex items-center gap-3 px-2 text-meta text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span className="font-medium">{formatDayLabel(date)}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** Where what waits for me starts, so it is blue (design §1). */
function NewSeparator() {
  return (
    <div role="separator" className="my-2 flex items-center gap-3 px-2 text-meta font-semibold text-accent-foreground">
      <span className="h-px flex-1 bg-primary" />
      <Trans>New messages</Trans>
      <span className="h-px flex-1 bg-primary" />
    </div>
  );
}

/** A thread beside (or, on phones, instead of) the conversation. */
/** One panel per thread, so a half-written reply stays with its thread. */
export const ThreadPanel = (props: Parameters<typeof Thread>[0]) => <Thread key={props.messageId} {...props} />;

function Thread({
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
  const { t } = useLingui();
  const thread = useQuery({ ...orpc.chat.thread.queryOptions({ input: { messageId, limit: 100 } }), retry: false });
  const title = conversation.space ? conversation.space.name : t`Conversation`;
  const replies = thread.data?.root.replyCount ?? 0;
  const queryClient = useQueryClient();
  const follow = useMutation(
    orpc.chat.followThread.mutationOptions({
      onSuccess: (r) => (queryClient.invalidateQueries({ queryKey: orpc.chat.key() }), toast({ message: r.following ? t`Following the thread. New replies will show up in "Threads".` : t`Unfollowed the thread` })),
      onError: (error) => toast({ message: error.message, tone: "error" }),
    }),
  );
  // Seeing a followed thread reads it. Keyed on the latest reply, so the refetch the read itself triggers does not read again.
  const rootId = thread.data?.root.id;
  const latestReply = thread.data?.items.at(-1)?.id;
  const following = thread.data?.following;
  const [newMark, setNewMark] = useState<NewMark>();
  const opened = useRef(false);
  useEffect(() => {
    if (!rootId || !latestReply || !following) return;
    const first = !opened.current;
    opened.current = true;
    client.chat.markThreadRead({ messageId: rootId }).then(
      ({ previous }) => {
        if (first) setNewMark({ after: previous });
        return queryClient.invalidateQueries({ queryKey: orpc.chat.threads.key() });
      },
      () => {},
    );
  }, [rootId, latestReply, following, queryClient]);
  const me = useViewerId();
  const replyItems = thread.data?.items ?? [];
  const firstNewAt = firstNew(replyItems, newMark, me, false);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="min-w-0 truncate text-body font-semibold">
          <Trans>Thread · {title}</Trans>
        </h2>
        <div className="flex shrink-0 items-center gap-1">
          {thread.data && (
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={thread.data.following}
              disabled={follow.isPending}
              onClick={() => follow.mutate({ messageId: thread.data.root.id, following: !thread.data.following })}
            >
              {thread.data.following ? <BellOff className="size-4" /> : <Bell className="size-4" />}
              {thread.data.following ? t`Unfollow` : t`Follow`}
            </Button>
          )}
          <button type="button" aria-label={t`Close thread`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" onClick={onClose}>
            <X className="size-4" />
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        {isMissing(thread.error) ? <ErrorState compact title={t`Can't find this message`} error={thread.error} /> : !thread.data && <QueryState compact query={thread} skeleton={<SkeletonList className="border-0 bg-transparent" count={2} />} />}
        {thread.data && (
          <>
            <MessageItem message={thread.data.root} conversation={conversation} extraMenu={extraMenu} />
            <div className="my-2 flex items-center gap-2 px-2 text-meta text-muted-foreground">
              <Plural value={replies} one="# reply" other="# replies" /> <span className="h-px flex-1 bg-border" />
            </div>
            {replyItems.map((m, i) => (
              <Fragment key={m.id}>
                {i === firstNewAt && <NewSeparator />}
                <MessageItem message={m} conversation={conversation} extraMenu={extraMenu} grouped={i !== firstNewAt && continues(replyItems[i - 1], m)} />
              </Fragment>
            ))}
          </>
        )}
      </div>
      {thread.data && !thread.data.root.deleted && (
        <ChatComposer roomId={conversation.id} parentId={thread.data.root.id} placeholder={t`Reply in thread`} disabled={cannotWrite(conversation)} />
      )}
    </div>
  );
}

/** New DM: one person opens a 1:1 conversation; two or more start a group DM (people only, up to 10). */
export function NewConversationDialog({ open, onOpenChange, onOpened }: { open: boolean; onOpenChange: (open: boolean) => void; onOpened: (roomId: string) => void }) {
  const { t } = useLingui();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Actor[]>([]);
  const people = useQuery({ ...orpc.chat.people.queryOptions({ input: { q: q || undefined, limit: 20 } }), enabled: open });
  const openDm = useMutation(orpc.chat.openDm.mutationOptions({ onSuccess: (c) => onOpened(c.id) }));
  const createGroup = useMutation(orpc.chat.createGroup.mutationOptions({ onSuccess: (c) => onOpened(c.id) }));
  const group = picked.length > 1;
  const error = openDm.error ?? createGroup.error;
  const start = () => (group ? createGroup.mutate({ actorIds: picked.map((p) => p.id) }) : picked[0] && openDm.mutate({ actorId: picked[0].id }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`New message`}>
      {picked.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {picked.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-sm">
              {p.displayName}
              <button type="button" aria-label={t`Remove ${p.displayName}`} onClick={() => setPicked(picked.filter((x) => x.id !== p.id))}>
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <input aria-label={t`Search members or Agents`}
        className="h-10 rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        placeholder={t`Search members or Agents`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        autoFocus
      />
      <div className="max-h-72 space-y-0.5 overflow-y-auto">
        {people.data?.items
          .filter((p) => !picked.some((x) => x.id === p.id))
          .map((p) => {
            // Agents talk 1:1, never in group DMs.
            const unavailable = p.kind === "agent" && picked.length > 0 ? t`Agent · Can't join group messages` : p.restriction ? RESTRICTION_TEXT[p.restriction] : null;
            return (
              <button
                key={p.id}
                type="button"
                disabled={!!unavailable || picked.length >= 9}
                className="flex w-full items-center gap-2.5 rounded-lg p-2 text-left hover:bg-muted disabled:opacity-60"
                onClick={() => {
                  setPicked(p.kind === "agent" ? [p] : [...picked.filter((x) => x.kind !== "agent"), p]);
                  setQ("");
                }}
              >
                <ActorAvatar actor={p} />
                <span className="min-w-0">
                  <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                    <span className="truncate">{p.displayName}</span> {p.kind === "agent" && <AgentBadge />}
                  </span>
                  <span className="block truncate text-meta text-muted-foreground">{unavailable ?? p.headline ?? `@${p.handle}`}</span>
                </span>
              </button>
            );
          })}
      </div>
      <p className="text-meta text-muted-foreground">
        <Trans>Up to 10 people. More than 2 makes it a group message.</Trans>
      </p>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
      <Button disabled={picked.length === 0 || openDm.isPending || createGroup.isPending} onClick={start}>
        <Trans>Start conversation</Trans>
      </Button>
    </Dialog>
  );
}

/**
 * Report a message or a member to the admins and moderators (design: report dialog). Reasons:
 * harassment, spam, guideline violation, other; a note is optional.
 */
export function ReportDialog({
  subject,
  open,
  onOpenChange,
}: {
  /** `label` names the member being reported; other subjects are named by their type. */
  subject: { type: "message" | "member" | "post" | "comment"; id: string; label?: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useLingui();
  const [reason, setReason] = useState<ReportReason>("harassment");
  const label = subject.label ?? "";
  const title =
    subject.type === "member" ? t`Report ${label}` : subject.type === "post" ? t`Report post` : subject.type === "comment" ? t`Report comment` : t`Report message`;
  const [note, setNote] = useState("");
  const report = useMutation(orpc.reports.create.mutationOptions());
  if (report.isSuccess) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title={t`Reported`} description={t`Admins and moderators will review it. They won't know who reported it.`}>
        <Button onClick={() => onOpenChange(false)}>
          <Trans>OK</Trans>
        </Button>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={t`Reports go to the admins and moderators.`}>
      <div className="space-y-1.5" role="radiogroup" aria-label={t`Reason for reporting`}>
        {(Object.keys(REPORT_REASONS) as ReportReason[]).map((r) => (
          <label key={r} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm has-checked:border-accent-foreground/40 has-checked:bg-accent">
            <input type="radio" name="reason" checked={reason === r} onChange={() => setReason(r)} />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
              <span>{REPORT_REASONS[r]}</span>
              {r === "guidelines" && (
                <a href="/rules" target="_blank" className="ml-auto text-meta text-accent-foreground hover:underline">
                  <Trans>See community rules</Trans>
                </a>
              )}
            </span>
          </label>
        ))}
      </div>
      <textarea aria-label={t`Additional details (optional)`}
        className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm"
        rows={3}
        maxLength={1000}
        placeholder={t`Additional details (optional)`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {report.error && <p className="text-sm text-destructive">{report.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          <Trans>Cancel</Trans>
        </Button>
        <Button variant="destructive" disabled={report.isPending} onClick={() => report.mutate({ subjectType: subject.type, subjectId: subject.id, reason, note: note || null })}>
          <Trans>Submit report</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

/** "Report message" in each message's menu (not on your own), and the dialog it opens. */
export function useReportMessage(meId: string | undefined) {
  const [reporting, setReporting] = useState<string | null>(null);
  const extraMenu = (m: ChatMessage) =>
    m.author.id !== meId ? (
      <MenuItem danger onClick={() => setReporting(m.id)}>
        <Trans>Report message</Trans>
      </MenuItem>
    ) : null;
  const dialog = reporting ? (
    <ReportDialog key={reporting} subject={{ type: "message", id: reporting }} open onOpenChange={(o) => !o && setReporting(null)} />
  ) : null;
  return { extraMenu, dialog };
}
