import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { flatPages, formatDate, pageOptions } from "@terminus/client";
import { createFileRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { ChevronDown, FileClock, MessageSquarePlus, MoreHorizontal, X } from "lucide-react";
import { useState } from "react";
import { ConversationView, ThreadPanel, useReportMessage } from "@/components/chat";
import { NewPostDialog, StartPostRow } from "@/components/composer";
import { EventsView } from "@/components/events";
import { GroupPaywallCard } from "@/components/group-sales";
import { PostCard } from "@/components/post-card";
import { RestrictedAction } from "@/components/restricted-action";
import { CommunityRail } from "@/components/right-rail";
import { SpaceSettingsDialog } from "@/components/space-settings";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/ui/input";
import { Menu, MenuItem } from "@/components/ui/menu";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, NotFound, QueryState, Skeleton, SkeletonList } from "@/components/ui/states";
import { cn } from "@/lib/utils";
import { orpc, isMissing } from "@/lib/api";
import { POST_SORTS, type PostSort } from "@/lib/posts";
import { commerce, commerceKeys, useCommerceEnabled } from "@/lib/commerce";
import { isChatScreen } from "@/lib/chat";
import { useMoreAtEnd } from "@/lib/scroll";
import { membershipChanged } from "@/lib/refresh";

import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { intlTag } from "@terminus/client";
import { selectedClass } from "@/components/ui/selected";

export const Route = createFileRoute("/_app/spaces/$spaceId")({ component: Space });

type Detail = NonNullable<ReturnType<typeof useSpace>["data"]>;
const useSpace = (spaceId: string) => useQuery({ ...orpc.spaces.get.queryOptions({ input: { spaceId } }), retry: false });

function Space() {
  const { t } = useLingui();
  const { spaceId } = Route.useParams();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const space = useSpace(spaceId);
  const [sort, setSort] = useState<PostSort | undefined>();
  const [topicId, setTopicId] = useState<string | undefined>();
  // Moderators switch between published posts and their drafts / scheduled posts.
  const [status, setStatus] = useState<"draft" | "scheduled" | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  // A crowded topic row fades where it goes on, and a line keeps it apart from the sort.
  const [topicRow, moreTopics] = useMoreAtEnd("x");
  const canView = !!space.data?.canView;
  const chat = isChatScreen(space.data);
  // Event spaces list their events (with a calendar) instead of a feed of posts.
  const isPostSpace = space.data?.type === "posts";
  const isEventSpace = space.data?.type === "events";
  const posts = useInfiniteQuery({ ...orpc.posts.list.infiniteOptions({ input: (cursor) => ({ spaceId, limit: 20, sort, topicId, status, cursor }), ...pageOptions, select: flatPages }), enabled: canView && isPostSpace });
  const topics = useQuery({ ...orpc.topics.list.queryOptions({ input: { spaceId } }), enabled: canView && isPostSpace });
  const join = useMutation(orpc.spaces.join.mutationOptions({ onSuccess: () => membershipChanged(queryClient) }));
  const navigate = useNavigate();

  // Secret spaces (and deleted or unknown ones) look the same to non-members: not found.
  if (isMissing(space.error)) return <NotFound />;
  if (!space.data) return <QueryState query={space} skeleton={<SpaceSkeleton />} />;
  const s = space.data;
  // Course spaces open as courses.
  if (s.type === "course") return <Navigate to="/courses/$courseId" params={{ courseId: s.id }} replace />;
  const isAdmin = me.data?.role === "admin";
  const canChooseSort = s.postSettings.membersCanChooseSort || s.canModerate;
  const requiredLevel = s.levelLock?.requiredLevel;
  const currentLevel = s.levelLock?.level;
  const sortLabel = posts.data ? POST_SORTS[posts.data.sort] : "";
  const members = s.memberCount;
  const mayPost = s.canPost && s.isMember && isPostSpace;
  const topicItems = topics.data?.items ?? [];
  // Nothing written yet: no sorting or filtering of nothing, and one button to write.
  const bare = !status && !topicId && posts.isSuccess && posts.data.items.length === 0;
  const showTopics = canView && isPostSpace && topicItems.length > 0 && !status && !bare;
  const showSort = canView && isPostSpace && !!posts.data && !status && !bare;
  const chip = (on: boolean) =>
    cn(
      "inline-flex h-8 shrink-0 items-center rounded-md px-2 text-meta font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3",
      on ? selectedClass : "text-muted-foreground hover:bg-muted",
    );
  const membership = () => (
    <>
      <Plural value={members} one="# member" other="# members" />
      {s.visibility === "private" && ` · ${t`Private space`}`}
      {s.visibility === "secret" && ` · ${t`Secret space`}`}
    </>
  );
  const sortValue = posts.data?.sort ?? sort ?? s.postSettings.defaultSort;

  return (
    // At xl, with a rail: the header and the feed are one column and the 300px rail stands beside both, level with the
    // header (pure CSS). Otherwise one column. A chat space fits the window: the header keeps its height, the conversation the rest.
    <div className={cn("min-w-0 xl:has-[[data-rail]]:grid xl:has-[[data-rail]]:grid-cols-[minmax(0,1fr)_300px] xl:has-[[data-rail]]:gap-x-6 xl:has-[[data-rail]]:space-y-0", chat ? "flex min-h-0 flex-1 flex-col xl:grid-rows-[auto_minmax(0,1fr)]" : "space-y-4 max-lg:space-y-0 xl:grid-rows-[auto_1fr]")}>
      {/* Flat where what is under it is flat: below lg for a list of posts, below sm for a conversation. */}
      <div className={cn("min-w-0", chat ? "shrink-0 max-sm:px-4 max-sm:py-2 sm:rounded-xl sm:border sm:bg-card sm:px-6 sm:py-3 short-window:py-1" : "max-lg:pb-3 lg:rounded-xl lg:border lg:bg-card lg:px-6 lg:py-3")}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {s.emoji && (
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted" aria-hidden>
                {s.emoji}
              </span>
            )}
            {/* On a phone a conversation's name stays on one line with an ellipsis, so the header costs the same at any length. */}
            <h1 className={cn("min-w-0 font-sans text-title-sm font-semibold tracking-normal break-words", chat ? "line-clamp-2 flex-1 max-sm:line-clamp-1 short-window:line-clamp-1" : "line-clamp-2 sm:line-clamp-none")}>{s.name}</h1>
            <p className={cn("min-w-0 truncate text-meta text-muted-foreground", chat && "max-sm:basis-full short-window:hidden")}>{membership()}</p>
          </div>
          {(isAdmin || s.canModerate) && (
            <Menu trigger={<MoreHorizontal className="size-4" />} label={t`Space settings`}>
              {s.canModerate && isPostSpace && <HeldPostItems spaceId={spaceId} onShow={setStatus} />}
              <MenuItem onClick={() => setSettingsOpen(true)}>
                <Trans>Space settings</Trans>
              </MenuItem>
            </Menu>
          )}
        </div>
        {s.description && <p className="mt-1 line-clamp-2 text-sm whitespace-pre-line text-muted-foreground short-window:hidden">{s.description}</p>}
      </div>

      {/* Row 2 at xl: the feed column. */}
      <div className={cn("min-w-0 xl:pt-4", chat ? "flex min-h-0 flex-1 flex-col space-y-4 overflow-y-auto pt-2 sm:pt-4 short-window:pt-0" : "space-y-4 max-lg:space-y-0")}>
      {s.lock && <LockScreen space={s} />}
      {s.canView && !s.isMember && (
        <RestrictedAction
          title={t`You haven't joined this space yet`}
          reason={s.type === "chat" ? t`Feel free to look around. Join to send messages.` : t`Feel free to look around. Join to post and comment.`}
          blocked={s.type === "chat" ? t`Send messages` : t({ message: "Post", context: "verb" })}
          action={{ label: t`Join space`, onClick: () => join.mutate({ spaceId }), disabled: join.isPending }}
        />
      )}
      {s.levelLock && s.isMember && (isPostSpace || isEventSpace) && (
        <RestrictedAction
          title={t`Reach level ${requiredLevel} to post`}
          reason={t`You're at level ${currentLevel}. Likes from members on your posts and comments level you up. Until then, you can read posts and comments here.`}
          blocked={t({ message: "Post", context: "verb" })}
          action={{ label: t`See how to level up`, onClick: () => navigate({ to: "/leaderboard" }) }}
        />
      )}
      {s.canWrite && s.isMember && isPostSpace && !s.canPost && !s.levelLock && <p className="text-sm text-muted-foreground max-lg:py-2">{t`This is an announcement space. Only admins and moderators post here, but you can comment on posts.`}</p>}
      {mayPost && !status && !bare && me.data && (
        <StartPostRow actor={me.data} onClick={() => setComposing(true)} className="max-lg:mb-3" />
      )}
      {status && (
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg bg-muted pr-1 pl-3 max-lg:my-2">
          <h2 className="text-sm font-semibold">{status === "draft" ? t`Drafts` : t`Scheduled`}</h2>
          <Button size="icon" variant="ghost" aria-label={t`Back to published posts`} onClick={() => setStatus(undefined)}>
            <X />
          </Button>
        </div>
      )}
      {(showTopics || showSort) && (
        <div className="flex min-w-0 items-center gap-2 max-lg:-mx-4 max-lg:border-b max-lg:px-4 max-lg:py-1">
          {showTopics ? (
            <div
              ref={topicRow}
              data-more={moreTopics || undefined}
              className="flex h-9 min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] data-more:[mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]"
              role="group"
              aria-label={t`Filter by topic`}
            >
              <button type="button" className={chip(!topicId)} onClick={() => setTopicId(undefined)}>
                <Trans context="filter">All</Trans>
              </button>
              {topicItems.map((topic) => (
                <button key={topic.id} type="button" className={chip(topicId === topic.id)} onClick={() => setTopicId(topic.id)}>
                  {topic.name}
                </button>
              ))}
            </div>
          ) : (
            <span className="flex-1" />
          )}
          {showSort && showTopics && <span className="h-5 w-px shrink-0 bg-border" aria-hidden />}
          {showSort &&
            (canChooseSort ? (
              <Menu
                label={`${t`Sort`}: ${POST_SORTS[sortValue]}`}
                triggerClassName="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-input bg-card pr-2 pl-2.5 text-meta font-medium whitespace-nowrap text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-muted"
                className="min-w-40"
                trigger={
                  <>
                    {POST_SORTS[sortValue]}
                    <ChevronDown className="size-4" aria-hidden />
                  </>
                }
              >
                {Object.entries(POST_SORTS).map(([v, label]) => (
                  <MenuItem key={v} className={v === sortValue ? "font-semibold" : undefined} onClick={() => setSort(v as PostSort)}>
                    {label}
                  </MenuItem>
                ))}
              </Menu>
            ) : (
              <span className="shrink-0 text-meta whitespace-nowrap text-muted-foreground">{t`Sorted by ${sortLabel}`}</span>
            ))}
        </div>
      )}
      {chat && <ChatSpace key={s.id} spaceId={s.id} meId={me.data?.id} />}
      {canView && isEventSpace && <EventsView spaceId={s.id} canCreate={s.canPost && s.isMember} />}
      {canView && isPostSpace && (
        <>
          <QueryState
            query={posts}
            skeleton={<SkeletonList variant="cards" count={2} />}
            isEmpty={(d) => d.items.length === 0}
            empty={
              <EmptyState
                icon={status ? FileClock : MessageSquarePlus}
                title={status === "draft" ? t`No drafts` : status === "scheduled" ? t`No scheduled posts` : t`No posts here yet`}
                description={status ? undefined : mayPost ? t`Write the first one and get the conversation started.` : t`New posts will show up here.`}
                {...(status
                  ? {
                      action: (
                        <Button size="sm" variant="outline" onClick={() => setStatus(undefined)}>
                          <Trans>Show published posts</Trans>
                        </Button>
                      ),
                    }
                  : mayPost
                    ? {
                        action: (
                          <Button size="sm" onClick={() => setComposing(true)}>
                            <Trans>Write the first post</Trans>
                          </Button>
                        ),
                      }
                    : { noAction: "Joining or the level gate, where it applies, is offered above the list" })}
                className="max-lg:mt-4"
              />
            }
          >
            {(data) => (
              <div className="max-lg:space-y-0 lg:space-y-4">
                {data.items.map((post) => (
                  <PostCard key={post.id} post={post} byActivity={data.sort === "activity"} />
                ))}
                <LoadMore query={posts} />
              </div>
            )}
          </QueryState>
        </>
      )}
      {settingsOpen && <SpaceSettingsDialog space={s} isAdmin={isAdmin} open onOpenChange={setSettingsOpen} />}
      {composing && <NewPostDialog open onOpenChange={setComposing} spaceId={s.id} />}
      </div>

      {/* Beside both rows at xl. */}
      <CommunityRail className={cn("xl:col-start-2 xl:row-span-2 xl:row-start-1", chat ? "min-h-0 overflow-y-auto" : "sticky top-20 self-start")} />
    </div>
  );
}

/** The staff's drafts and scheduled posts, counted when the menu opens. */
function HeldPostItems({ spaceId, onShow }: { spaceId: string; onShow: (status: "draft" | "scheduled") => void }) {
  const { t } = useLingui();
  const drafts = useQuery(orpc.posts.list.queryOptions({ input: { spaceId, status: "draft", limit: 100 } }));
  const scheduled = useQuery(orpc.posts.list.queryOptions({ input: { spaceId, status: "scheduled", limit: 100 } }));
  const items = [
    ["draft", t`Drafts`, drafts.data],
    ["scheduled", t`Scheduled`, scheduled.data],
  ] as const;
  return (
    <>
      {items.map(([status, label, data]) => (
        <MenuItem key={status} className="flex-row items-center justify-between gap-3" onClick={() => onShow(status)}>
          <span>{label}</span>
          {!!data?.items.length && (
            <span className="text-meta font-normal text-muted-foreground tabular-nums">
              {data.items.length}
              {data.nextCursor ? "+" : ""}
            </span>
          )}
        </MenuItem>
      ))}
    </>
  );
}

/** A chat space: its conversation, with a thread taking its place while open. */
function ChatSpace({ spaceId, meId }: { spaceId: string; meId?: string }) {
  const room = useQuery(orpc.chat.spaceRoom.queryOptions({ input: { spaceId } }));
  const [thread, setThread] = useState<string>();
  const report = useReportMessage(meId);
  if (!room.data) return <QueryState query={room} skeleton={<Skeleton className="min-h-0 flex-1 rounded-xl" />} />;
  return (
    // At least the header, one message and the composer; less than that and the column scrolls.
    <div className="min-h-44 flex-1 overflow-hidden border-t sm:rounded-xl sm:border">
      {thread ? (
        <ThreadPanel conversation={room.data} messageId={thread} onClose={() => setThread(undefined)} extraMenu={report.extraMenu} />
      ) : (
        <ConversationView conversation={room.data} meId={meId} onOpenThread={setThread} extraMenu={report.extraMenu} />
      )}
      {report.dialog}
    </div>
  );
}

function SpaceSkeleton() {
  const { t } = useLingui();
  return (
    <div className="min-w-0 space-y-4 xl:grid xl:grid-cols-[minmax(0,1fr)_300px] xl:gap-x-6 xl:space-y-0" role="status" aria-busy aria-label={t`Loading`}>
      <div className="space-y-2 sm:rounded-xl sm:border sm:bg-card sm:px-6 sm:py-3">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-4 w-1/3" />
      </div>
      <div className="min-w-0 space-y-4 xl:pt-4">
        <SkeletonList variant="cards" count={2} />
      </div>
    </div>
  );
}

const day = (d: Date) => formatDate(d, { month: "long", day: "numeric" });

/**
 * Lock screen of a private space for non-members: the listed groups that open it first (join free, or buy a plan; needs
 * the commerce module), then the usual way forward — ask to join (or the request's state), or contact an admin when the
 * space takes no requests.
 */
function LockScreen({ space }: { space: Detail }) {
  return (
    <div className="space-y-4">
      <SpaceOffers spaceId={space.id} />
      <JoinRequest space={space} />
    </div>
  );
}

/** The groups that open this space and can be joined or bought; nothing without the module, offers or on an error. */
function SpaceOffers({ spaceId }: { spaceId: string }) {
  const commerceEnabled = useCommerceEnabled();
  const offers = useQuery({ queryKey: commerceKeys.spaceOffers(spaceId), queryFn: () => commerce.spaceOffers({ spaceId }), enabled: commerceEnabled === true, retry: false });
  if (!offers.data?.items.length) return null;
  return (
    <>
      {offers.data.items.map((g) => (
        <GroupPaywallCard key={g.accessGroupId} group={g} />
      ))}
    </>
  );
}

function JoinRequest({ space }: { space: Detail }) {
  const { t } = useLingui();
  const name = space.name;
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  const invalidate = () => membershipChanged(queryClient);
  const ask = useMutation(orpc.spaces.requestJoin.mutationOptions({ onSuccess: invalidate }));
  const withdraw = useMutation(orpc.spaces.withdrawJoinRequest.mutationOptions({ onSuccess: invalidate }));
  const lock = space.lock!;
  const request = lock.request;
  const admins = lock.contacts.length ? new Intl.ListFormat(intlTag(), { type: "conjunction" }).format(lock.contacts.map((c) => c.displayName)) : t`an admin`;

  if (lock.joinMode === "contact_admin") {
    return <RestrictedAction title={t`${name} is a private space`} reason={t`This space doesn't take join requests. Ask ${admins} to add you.`} blocked={t`View content`} />;
  }
  if (request?.status === "pending") {
    const date = day(request.createdAt);
    return (
      <RestrictedAction
        title={t`Request sent`}
        reason={t`You asked to join on ${date}. You'll get a notification once ${admins} responds.`}
        blocked={t`Request pending`}
        action={{ label: t`Withdraw request`, onClick: () => withdraw.mutate({ spaceId: space.id }), disabled: withdraw.isPending }}
      />
    );
  }
  const waitUntil = request?.status === "rejected" ? request.reapplyAfter : null;
  if (request?.status === "rejected" && (!waitUntil || waitUntil > new Date())) {
    const note = request.reviewNote;
    const after = waitUntil ? day(waitUntil) : "";
    const again = waitUntil ? t`You can apply again after ${after}.` : t`You can't apply again.`;
    return (
      <RestrictedAction
        title={t`Your last request was declined`}
        reason={note ? t`Admin's note: ${note}. ${again}` : again}
        blocked={t`Ask to join`}
      />
    );
  }
  return (
    <RestrictedAction
      title={t`${name} is a private space`}
      reason={t`Join to see the discussion. Admins will see why you want to join.`}
      blocked={t`View content`}
      action={{ label: t`Ask to join`, onClick: () => ask.mutate({ spaceId: space.id, message: message || undefined }), disabled: ask.isPending }}
    >
      <textarea aria-label={t`A note for the admins (optional)`}
        className={inputClass}
        rows={2}
        maxLength={1000}
        placeholder={t`A note for the admins (optional)`}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      {ask.error && <p className="text-sm text-destructive">{ask.error.message}</p>}
    </RestrictedAction>
  );
}

