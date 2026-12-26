import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { BarChart3, CalendarClock, ImageUp, PenLine, X } from "lucide-react";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatDateTime, uploadFile } from "@terminus/client";
import { joinSentences, usesSpaces } from "@terminus/i18n";
import { ActorAvatar } from "@/components/actor";
import { RichTextEditor } from "@/components/editor";
import { PollEditor } from "@/components/poll";
import { TopicChips } from "@/components/topic-picker";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { selectClass } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { toast, undoToast } from "@/components/ui/toast";
import { UploadButton, type TrackUpload } from "@/components/uploads";
import { client, orpc } from "@/lib/api";
import { composerStatus } from "@/lib/composer-status";
import { emptyPoll, pollInput } from "@/lib/poll-draft";
import { formatTime, fromLocalInput, toLocalInput, type Post, type SpaceDetail } from "@/lib/posts";
import { blockedBy, claimDraft, discardDraft, filesForSpace, isEmptyDraft, isRetry, keepsDrafts, openIn, openOther, placeUpload, rememberFile, replaceDraft, sendDraft, sendHow, settleDelivery, startUpload, topicsFor, UnrecordedSend, usePostDraft, writeDraft, type Blocker, type FilePurpose, type OtherDraft, type Place, type PostDraft, type Save, type SendKind } from "@/lib/post-draft";
import { useLocale } from "@/lib/i18n";
import { postsChanged } from "@/lib/refresh";
import { isEmptyDoc, type RichNode } from "@/lib/richtext";
import { PHONE_QUERY } from "@/lib/shell";
import { cn } from "@/lib/utils";

/** Reasons about the time itself: while one of them blocks the post, nothing may promise when it goes out. */
const TIME_BLOCKERS = new Set<Blocker>(["cannotSchedule", "pastTime", "pollClosed", "pollBeforePublish"]);

/** The row that opens the composer, where writing starts on Home and in a space. */
export function StartPostRow({ actor, onClick, className }: { actor: Parameters<typeof ActorAvatar>[0]["actor"]; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      data-start-post
      onClick={onClick}
      className={cn(
        "flex min-h-14 w-full min-w-0 items-center gap-3 rounded-xl border border-input bg-card py-2 pr-2.5 pl-4 text-left text-body text-muted-foreground outline-none hover:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      <ActorAvatar actor={actor} size={36} />
      <span className="line-clamp-2 min-w-0 flex-1 leading-5">
        <Trans>Start a post</Trans>
      </span>
      {/* Drawn as the page's next step, and named for what a press does: it opens the composer, where "Post" sends. The
          whole row is the one control, so this is not a second tab stop. */}
      <span className={buttonVariants({ size: "sm" })} aria-hidden>
        <PenLine /> <Trans context="verb">Write</Trans>
      </span>
    </button>
  );
}

/**
 * The post spaces the viewer can start a post in. Staff can post in any space they joined; a member can where members
 * post and their level is enough. For the rest (a space they moderate) the server is asked.
 */
function usePostableSpaces(enabled: boolean) {
  const spaces = useQuery({ ...orpc.spaces.list.queryOptions(), enabled });
  const me = useQuery({ ...orpc.me.get.queryOptions(), enabled });
  const joined = spaces.data?.spaces.filter((s) => s.isMember && s.type === "posts") ?? [];
  const staff = me.data?.role === "admin" || me.data?.role === "moderator";
  const sure = (s: (typeof joined)[number]) => staff || (s.postSettings.membersCanPost && s.writeMinLevel <= (me.data?.level ?? 1));
  const asked = useQueries({ queries: (me.data ? joined.filter((s) => !sure(s)) : []).map((s) => orpc.spaces.get.queryOptions({ input: { spaceId: s.id } })) });
  const allowed = new Set(asked.flatMap((q) => (q.data?.canPost ? [q.data.id] : [])));
  return { spaces: joined.filter((s) => sure(s) || allowed.has(s.id)), ready: spaces.isSuccess && me.isSuccess && asked.every((q) => !q.isPending), me: me.data };
}

/** Whether the composer is the phone's full-height sheet. */
function usePhone() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(PHONE_QUERY);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => window.matchMedia(PHONE_QUERY).matches,
  );
}

/**
 * A new post: title, text, then where it goes. Opened from a space, an empty draft goes there; elsewhere the member
 * chooses. The draft is kept (see post-draft.ts) until it is published or thrown away. It shows once this tab knows which
 * draft is its own. On a phone it is a full-height sheet whose top bar holds the way out and the one button that sends.
 */
export function NewPostDialog({ open, onOpenChange, spaceId: from }: { open: boolean; onOpenChange: (open: boolean) => void; spaceId?: string }) {
  const { t } = useLingui();
  const { spaces, ready, me } = usePostableSpaces(open);
  const text = useRef<HTMLDivElement>(null);
  const [claimed, setClaimed] = useState(false);
  const owner = me?.id;
  useEffect(() => {
    if (!open || !owner) return setClaimed(false);
    let wanted = true;
    void claimDraft(owner).then(() => {
      if (!wanted) return;
      settleDelivery(owner, "sent");
      writeDraft(owner, (d) => openIn(d, from ?? null));
      setClaimed(true);
    });
    return () => void (wanted = false);
    // `from` is where it was opened: a page changing under an open composer moves nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, owner]);
  const scheduling = usePostDraft(owner ?? "").draft.publishAt !== null;
  const phone = usePhone();
  const title = phone && scheduling ? t`Scheduled post` : t`New post`;
  return (
    <Dialog sheet open={open && claimed} onOpenChange={onOpenChange} title={title} className="w-[40rem]" initialFocus={() => text.current?.querySelector<HTMLElement>("[contenteditable]") ?? null}>
      {me && (
        <div ref={text} className="contents">
          <PostForm owner={me.id} title={title} from={from ?? null} spaces={spaces} ready={ready} setOpen={onOpenChange} />
        </div>
      )}
    </Dialog>
  );
}

/** What tells one waiting draft from another: its title, or how its text starts. */
function firstWords(draft: PostDraft): string {
  if (draft.title.trim()) return draft.title.trim();
  const walk = (node: RichNode): string => node.text ?? node.content?.map(walk).join(" ") ?? "";
  return walk(draft.body as RichNode).trim().slice(0, 80) || (draft.poll?.question.trim() ?? "");
}

type Choice = { id: string; name: string; emoji: string | null };

function PostForm({ owner, title, from, spaces, ready, setOpen }: { owner: string; title: string; from: string | null; spaces: Choice[]; ready: boolean; setOpen: (open: boolean) => void }) {
  const { t } = useLingui();
  const locale = useLocale();
  const queryClient = useQueryClient();
  const { draft, edition, delivery, discarded, uploads, arrivals, save, version, others, elsewhere } = usePostDraft(owner);
  const saveShown = useSettledSave(save, version, edition);
  /** Another draft was asked for and this one, not being on the device, stayed. */
  const [stayed, setStayed] = useState(false);
  // Once these words are saved, that refusal is history: a later failure does not bring it back.
  if (stayed && save === "saved") setStayed(false);
  // So is a send the device could not record.
  const unrecorded = delivery.state === "failed" && delivery.error instanceof UnrecordedSend;
  useEffect(() => {
    if (unrecorded && save === "saved") settleDelivery(owner, "failed");
  }, [unrecorded, save, owner]);
  const phone = usePhone();
  const community = useQuery(orpc.community.about.queryOptions()).data?.name;
  const picked = draft.spaceId ?? undefined;
  const set = (patch: Partial<PostDraft>) => writeDraft(owner, (d) => ({ ...d, ...patch }));
  // Null once this form is closed; the request it started goes on without it.
  const form = useRef<HTMLDivElement>(null);
  const [firstEdition] = useState(edition);
  const space = useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId: picked! } }), enabled: !!picked });
  const chosen: SpaceDetail | undefined = picked && space.data?.id === picked && space.data.canPost ? space.data : undefined;
  const settings = chosen?.postSettings;
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId: picked! } }), enabled: !!chosen });
  const topicItems = chosen ? (topics.data?.items ?? []) : [];
  const topicIds = topicsFor(draft);
  // A space the member can no longer post in stays in the menu only while it is the one they opened or chose.
  const choices = chosen && !spaces.some((s) => s.id === chosen.id) ? [chosen, ...spaces] : spaces;

  const upload = async (file: File, purpose: FilePurpose, spaceId: string) =>
    (await uploadFile(client, { body: file, contentType: file.type, size: file.size, name: file.name }, { purpose, spaceId })).url;

  const outcome = (post: Post) => {
    const when = post.publishedAt ? formatTime(post.publishedAt) : "";
    if (post.status === "draft") return t`Saved as a draft. Find it under Drafts in the space menu.`;
    if (post.status === "scheduled") return t`Will be published ${when}.`;
    if (post.status === "pending") return t`Your post is waiting for review.`;
    return t`Your post is published.`;
  };
  const withRest = (post: Post) => joinSentences(locale, [outcome(post), t`What you changed since then is still here.`]);

  const create = useMutation({
    mutationFn: (kind: SendKind) => {
      const how = sendHow(draft, kind);
      return sendDraft(owner, async (sent, clientKey) => {
        const { body, coverUrl } = await filesForSpace(sent, chosen!.id, upload);
        return client.posts.create({
          spaceId: chosen!.id,
          title: sent.title.trim() || undefined,
          body,
          coverUrl: coverUrl || undefined,
          topicIds: topicsFor(sent),
          poll: sent.poll ? (pollInput(sent.poll) ?? undefined) : undefined,
          ...how,
          clientKey,
        });
      }, how);
    },
    onSuccess: (sent) => {
      if (!sent) return;
      void postsChanged(queryClient);
      if (!form.current) toast({ message: sent.cleared ? outcome(sent.post) : withRest(sent.post) });
      else if (sent.cleared) {
        if (sent.post.status === "draft" || sent.post.status === "scheduled") toast({ message: outcome(sent.post) });
        setOpen(false);
      }
    },
    onError: () => {
      if (!form.current) toast({ message: t`Your post wasn't sent. Start a post to find it and try again.`, tone: "error", duration: 8000 });
    },
  });
  const sending = delivery.state === "sending";
  /** Set by a press that adds a poll or a time, so that it, not what was already there, is scrolled to. */
  const addedHere = useRef(false);
  const spaceSelect = useRef<HTMLSelectElement>(null);

  /**
   * Offers a discarded draft back. What took its place stays as a draft of its own; where nothing can be written down,
   * it is offered back in turn, so nothing written is lost.
   */
  const offerBack = (undo: () => Promise<PostDraft | "unsaved" | null>) =>
    undoToast(t`Draft discarded`, async () => {
      const replaced = await undo();
      // Signed out since, or a send is on its way.
      if (!replaced) return;
      setOpen(true);
      // What is written now is not on the device yet, so it stays; the discarded draft is offered again.
      if (replaced === "unsaved") {
        toast({ message: t`What you're writing isn't saved on this device yet, so the discarded draft wasn't put back.`, tone: "error", duration: 8000 });
        offerBack(undo);
      } else if (keepsDrafts || isEmptyDraft(replaced)) toast({ message: t`Draft restored` });
      else offerBack(() => replaceDraft(owner, replaced));
    });
  const otherSpace = from && !isEmptyDraft(draft) && draft.spaceId !== from ? spaces.find((s) => s.id === from) : undefined;
  const otherSpaceName = otherSpace?.name;
  const open = async (other: OtherDraft) => {
    const result = await openOther(owner, other.id);
    setStayed(result === "unsaved");
    // The last act's refusal replaces the one before it.
    if (result === "unsaved") settleDelivery(owner, "failed");
    if (result === "unavailable") toast({ message: t`That draft can't be opened now. It may be open in another tab.`, tone: "error" });
  };

  const scheduling = draft.publishAt !== null;
  const kind: SendKind = scheduling ? "schedule" : "publish";
  const place: Place | null = chosen
    ? { ...chosen.postSettings, canModerate: chosen.canModerate, hasTopics: topicItems.length > 0, spaceId: chosen.id }
    : null;
  const blockedNow = (as: SendKind) => blockedBy(draft, as, { place, uploading: uploads > 0, now: Date.now() });
  const blocker = blockedNow(kind);
  const publishAt = draft.publishAt ? new Date(fromLocalInput(draft.publishAt)) : null;
  useRedrawAt(publishAt);
  /** Asked again at the press: a time that was ahead when this was drawn may not be any more. */
  const submit = (as: SendKind) => {
    if (blockedNow(as)) return;
    setStayed(false);
    create.mutate(as);
  };
  const track: TrackUpload = () => {
    const end = startUpload(owner);
    return (arrived) => {
      const wanted = end();
      // An open composer says so itself.
      if (wanted && !arrived && !form.current) toast({ message: t`A file in your post didn't upload. Start a post to add it again.`, tone: "error", duration: 8000 });
      return wanted;
    };
  };
  const noPlace = ready && choices.length === 0;

  const reasons: Record<Blocker, string | null> = {
    uploading: t`Still uploading. You can send it when that's done.`,
    // The space is still being asked about, or says below why not.
    space: picked ? null : t`Choose a space to publish.`,
    scheduling: null,
    cannotSchedule: t`You can't schedule posts in this space. Cancel scheduling to publish now.`,
    empty: t`Write something to send this.`,
    title: t`Posts in this space have no title. Clear the title or choose another space.`,
    cover: t`Posts in this space have no cover image. Remove it or choose another space.`,
    files: t`Add the pictures and files again, or post to the space you added them in.`,
    poll: t`Finish the poll (a question and two options) or remove it.`,
    pollClosed: t`The poll's deadline has passed. Pick a later one.`,
    pollBeforePublish: t`The poll would close before the post goes out. Pick a later deadline, or an earlier time.`,
    topic: t`Pick a topic.`,
    noTime: t`Pick the date and time.`,
    pastTime: t`That time has already passed. Pick a later time.`,
  };
  // Nothing to explain about a composer nobody has written in, unless a time is being set.
  const reason = blocker && !noPlace && (!isEmptyDraft(draft) || scheduling || uploads > 0) ? reasons[blocker] : null;
  const wrong = blocker === "cannotSchedule" || blocker === "title" || blocker === "cover" || blocker === "files" || blocker === "pollClosed" || blocker === "pollBeforePublish" || blocker === "pastTime";

  /** What became of the last try, and how to get out of it. */
  const failure = (() => {
    if (sending) return null;
    if (unrecorded) return t`Not sent: this device couldn't save it safely. Try again in a moment.`;
    if (draft.unconfirmed) {
      // Which of the two to say depends on the space's answer (a retry is the same words to the same space).
      if (picked && space.isPending) return null;
      const again = chosen && (isRetry(draft, blocker ? {} : sendHow(draft, kind)) || (!scheduling && isRetry(draft, { draft: true })));
      return again
        ? t`It may not have been sent. Send it again: it won't post twice.`
        : t`Your earlier try may have been sent. Check the space first.`;
    }
    return delivery.state === "failed" ? delivery.error.message : null;
  })();


  const spaceName = chosen?.name;
  const audience = !chosen ? null : chosen.visibility === "open" ? (community ? t`Everyone in ${community} can see it.` : null) : t`Only members of ${spaceName} and the community's staff can see it.`;
  const when = publishAt ? formatDateTime(publishAt, { year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }) : "";
  const statusLine = composerStatus({
    refusedSwitch: stayed ? t`Not opened: this draft isn't saved yet. Try again, or discard it.` : null,
    failure,
    blocked: blocker ? { text: reason, wrong } : null,
    sent: delivery.state === "sent" ? (isEmptyDraft(draft) ? outcome(delivery.post) : withRest(delivery.post)) : null,
    when: !scheduling ? (chosen ? t`Publishes now.` : null) : publishAt && !(blocker && TIME_BLOCKERS.has(blocker)) ? t`Goes out ${when}.` : null,
    audience,
    topics: chosen && draft.topics && draft.topics.spaceId !== chosen.id && draft.topics.ids.length > 0 ? t`Topics you picked for another space won't be added.` : null,
    saved: isEmptyDraft(draft) || !saveShown ? null : saveShown === "saved" ? t`Saved on this device.` : saveShown === "saving" ? t`Saving…` : t`Not saved on this device: keep this page open.`,
    elsewhere: isEmptyDraft(draft) && elsewhere ? t`A draft is open in another tab.` : null,
  });
  const tones = { problem: "text-destructive", plain: "text-foreground", fact: undefined };

  /** On a phone a part added from the foot of the sheet can be above what is showing. */
  const reveal = (part: HTMLDivElement | null) => {
    if (part && phone && addedHere.current) part.scrollIntoView({ block: "nearest" });
  };

  const send = (
    <Button size="sm" data-send={kind} pending={sending} disabled={!!blocker} onClick={() => submit(kind)}>
      {scheduling ? (
        phone ? (
          <Trans>Schedule</Trans>
        ) : (
          <>
            <CalendarClock /> <Trans>Schedule post</Trans>
          </>
        )
      ) : (
        <Trans context="verb">Publish</Trans>
      )}
    </Button>
  );
  const where = (
    <>
      <select
        ref={spaceSelect}
        aria-label={t`Post to`}
        className={cn(selectClass, "max-w-full min-w-0")}
        value={chosen ? chosen.id : ""}
        onChange={(e) => {
          set({ spaceId: e.target.value });
          settleDelivery(owner, "failed");
        }}
      >
        <option value="" disabled>
          {t`Choose a space`}
        </option>
        {choices.map((s) => (
          <option key={s.id} value={s.id}>
            {s.emoji ? `${s.emoji} ` : ""}
            {s.name}
          </option>
        ))}
      </select>
      {otherSpace && (
        <Button size="wrap" variant="link" className="px-1 max-shell:min-h-11" disabled={sending}
          // The button goes with the press; the keyboard goes to what it changed.
          onClick={() => (set({ spaceId: otherSpace.id }), spaceSelect.current?.focus())}
        >
          <Trans>Post in {otherSpaceName} instead</Trans>
        </Button>
      )}
    </>
  );
  /** The one line about where this goes and how it stands, next to the button that sends it. */
  const status = (
    <p role="status" className="text-meta text-pretty text-muted-foreground empty:hidden">
      {statusLine.map(({ text, tone }, i) => (
        <Fragment key={i}>
          {i > 0 && usesSpaces(locale) && " "}
          <span className={tones[tone]}>{text}</span>
        </Fragment>
      ))}
    </p>
  );
  const extras = (
    <>
      {!draft.poll && (
        <Button size="sm" variant="ghost" onClick={() => ((addedHere.current = true), set({ poll: emptyPoll() }))}>
          <BarChart3 /> <Trans>Poll</Trans>
        </Button>
      )}
      {!isEmptyDraft(draft) ? (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground"
          disabled={sending}
          onClick={() => {
            const { undo, certain } = discardDraft(owner);
            offerBack(undo);
            setOpen(false);
            void certain.then((sure) => {
              if (!sure) toast({ message: t`The draft is off this page, but a copy couldn't be removed from this device. It may come back.`, tone: "error", duration: 20_000 });
            });
          }}
        >
          <Trans>Discard</Trans>
        </Button>
      ) : (
        // The toast is gone in seconds and far away by keyboard; the row that opens the composer has the focus.
        discarded && (
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => void replaceDraft(owner, discarded)}>
            <Trans>Restore draft</Trans>
          </Button>
        )
      )}
      {others.length > 0 && !sending && uploads === 0 && (
        <Menu label={t`Other drafts`} align="start" triggerClassName={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground max-shell:h-11")} trigger={<OtherDraftsLabel count={others.length} />}>
          {others.map((other) => (
            <MenuItem key={other.id} onClick={() => void open(other)} hint={formatTime(new Date(other.updatedAt))}>
              <span className="line-clamp-2 wrap-anywhere">{firstWords(other.draft) || t`Untitled draft`}</span>
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
  const later = !scheduling && chosen?.canModerate && (
    <>
      <Button size="sm" variant="ghost" disabled={!!blockedNow("draft") || sending} onClick={() => submit("draft")}>
        <Trans>Save draft</Trans>
      </Button>
      <Button size="sm" variant="ghost" onClick={() => ((addedHere.current = true), set({ publishAt: "" }))}>
        <CalendarClock /> <Trans>Schedule</Trans>
      </Button>
    </>
  );
  const touch = "max-shell:[&_button]:h-11 max-shell:[&_select]:h-11";

  return (
    <div ref={form} className="flex flex-col gap-3 max-shell:min-h-0 max-shell:flex-1 max-shell:gap-0">
      {phone && (
        <>
          <header className={cn("grid grid-cols-[minmax(max-content,1fr)_minmax(0,auto)_minmax(max-content,1fr)] items-center gap-2 border-b px-2 pt-[max(0.375rem,env(safe-area-inset-top))] pb-1.5", touch)}>
            <DialogPrimitive.Close aria-label={t`Close`} className={cn(buttonVariants({ variant: "ghost", size: "touch" }), "justify-self-start")}>
              <X />
            </DialogPrimitive.Close>
            <span aria-hidden className="truncate text-center font-semibold">
              {title}
            </span>
            <div className="justify-self-end">{send}</div>
          </header>
          <div className={cn("space-y-1.5 border-b px-4 py-2", touch)}>
            <div className="flex flex-wrap items-center gap-x-2">{where}</div>
            {status}
          </div>
        </>
      )}
      <div key="fields" className="flex flex-col gap-3 max-shell:min-h-0 max-shell:flex-1 max-shell:overflow-y-auto max-shell:overscroll-contain max-shell:px-4 max-shell:pt-3 max-shell:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-shell:*:shrink-0">
        {(settings?.allowTitles !== false || !!draft.title) && (
          <input
            aria-label={t`Title`}
            className="w-full rounded-sm bg-transparent font-sans text-h2 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            placeholder={t`Title (optional)`}
            value={draft.title}
            onChange={(e) => set({ title: e.target.value })}
          />
        )}
        <RichTextEditor
          key={`${edition}.${arrivals}`}
          value={draft.body}
          autoFocus={edition !== firstEdition}
          bare
          label={t`Body`}
          onChange={(body) => set({ body })}
          track={track}
          uploads={chosen && { image: { purpose: "post_image", spaceId: chosen.id }, file: { purpose: "post_attachment", spaceId: chosen.id } }}
          noUploads={chosen ? undefined : t`Choose a space before adding pictures or files.`}
          onUploaded={(url, file, target, unplaced) => {
            writeDraft(owner, (d) => rememberFile(d, url, file, target.spaceId!));
            if (unplaced) placeUpload(owner, unplaced);
          }}
          contentClassName="min-h-28"
          tools={
            chosen?.postSettings.allowCover && (
              <UploadButton
                target={{ purpose: "post_cover", spaceId: chosen.id }}
                label={t`Add a cover image`}
                track={track}
                onUploaded={(u, file) => writeDraft(owner, (d) => ({ ...rememberFile(d, u.url, file, chosen.id), coverUrl: u.url }))}
                className="[&_button]:size-8 [&_button]:px-0 [&_button]:text-muted-foreground max-shell:[&_button]:size-11"
              >
                <ImageUp />
              </UploadButton>
            )
          }
        />
        {!!draft.coverUrl && (
          <div className="relative w-40 shrink-0">
            <img src={draft.coverUrl} alt={t`Cover image`} className="aspect-[2/1] w-full rounded-xl border bg-muted object-cover" />
            <Button size="icon-sm" variant="outline" className="absolute top-1 right-1" aria-label={t`Remove cover image`} onClick={() => set({ coverUrl: "" })}>
              <X />
            </Button>
          </div>
        )}
        {topicItems.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-meta text-muted-foreground">{settings?.topicRequired ? <Trans>Topics (required), up to 5</Trans> : <Trans>Topics, up to 5</Trans>}</p>
            <TopicChips topics={topicItems} selected={topicIds} onChange={(ids) => set({ topics: { spaceId: chosen!.id, ids } })} multiple canUseAdminOnly={chosen!.canModerate} />
          </div>
        )}
        {draft.poll && (
          <div ref={reveal}>
            <PollEditor value={draft.poll} onChange={(poll) => set({ poll })} onRemove={() => set({ poll: null })} />
          </div>
        )}
        {scheduling && (
          <div ref={reveal} className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
              <span className="text-muted-foreground">
                <Trans>Publish at</Trans>
              </span>
              <input
                type="datetime-local"
                className="max-w-full min-w-0 rounded-lg border border-input bg-transparent px-2 py-1 text-sm max-shell:h-11"
                min={toLocalInput(new Date())}
                value={draft.publishAt ?? ""}
                disabled={sending}
                aria-invalid={blocker === "pastTime" || undefined}
                onChange={(e) => set({ publishAt: e.target.value })}
              />
            </label>
            <Button size="sm" variant="ghost" className="max-shell:h-11" disabled={sending} onClick={() => set({ publishAt: null })}>
              <X /> <Trans>Cancel scheduling</Trans>
            </Button>
          </div>
        )}
        {noPlace && (
          <p className="text-sm text-muted-foreground">
            <Trans>
              You haven't joined any space you can post in yet.{" "}
              <Link to="/spaces" onClick={() => setOpen(false)} className="text-accent-foreground underline">
                Browse spaces
              </Link>
            </Trans>
          </p>
        )}
        {picked && space.data?.id === picked && !space.data.canPost && (
          <p className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
            {space.data.levelLock ? <LevelLockNotice requiredLevel={space.data.levelLock.requiredLevel} level={space.data.levelLock.level} /> : <Trans>Only admins and moderators can post in this space. Choose another one.</Trans>}
          </p>
        )}
        {phone && (
          <div className={cn("flex flex-wrap items-center gap-2", touch)}>
            {extras}
            {later}
          </div>
        )}
      </div>
      {!phone && (
        <>
          {status}
          <div className="flex flex-wrap items-center gap-2">
            {where}
            {extras}
            {/* Wraps as one, so the button that sends never ends up alone at the far side. */}
            <div className="ml-auto flex flex-wrap justify-end gap-2">
              {later}
              {send}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function OtherDraftsLabel({ count }: { count: number }) {
  return <Trans>Other drafts ({count})</Trans>;
}

/** How long the draft has to be left alone before "Saving…" gives way to "Saved". */
const QUIET = 1_000;

/**
 * The save state as it is shown. Writing takes milliseconds, so "Saved" after every key would flicker: once a draft has
 * been changed here, "Saving…" holds until the typing pauses. Only the good news waits; "saved" is never shown early.
 */
function useSettledSave(save: Save | null, version: number, edition: number): Save | null {
  const [settled, setSettled] = useState({ edition, version });
  // Another draft was put on screen: how it stands is news at once.
  if (settled.edition !== edition) setSettled({ edition, version });
  const waiting = save === "saved" && settled.edition === edition && settled.version !== version;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setSettled({ edition, version }), QUIET);
    return () => clearTimeout(timer);
  }, [waiting, edition, version]);
  return waiting ? "saving" : save;
}

/** Draws again once `at` has passed, so a time that was ahead stops being offered. */
function useRedrawAt(at: Date | null) {
  const [, redraw] = useState(0);
  const time = at?.getTime();
  useEffect(() => {
    if (time === undefined || time <= Date.now()) return;
    // A timer holds at most 2^31 ms; a later time is asked about again then.
    const timer = setTimeout(() => redraw((n) => n + 1), Math.min(time - Date.now() + 1, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });
}

function LevelLockNotice({ requiredLevel, level }: { requiredLevel: number; level: number }) {
  return (
    <Trans>
      Posting in this space unlocks at level {requiredLevel}. You're level {level} now.
    </Trans>
  );
}
