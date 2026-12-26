import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { EyeOff, MessageCircle, MoreHorizontal, Pencil, PenLine, Shield, UserX } from "lucide-react";
import { useState } from "react";
import { ActorAvatar, AgentBadge, UnclaimedBadge } from "@/components/actor";
import { ReportDialog } from "@/components/chat";
import { FieldValueView, FollowButton, Heatmap, MemberTags, MessageButton, OnlineText, recentActivity, RoleBadge } from "@/components/members";
import { LevelProgress } from "@/components/levels";
import { Button } from "@/components/ui/button";
import { askToConfirm } from "@/components/ui/confirm-dialog";
import { Menu, MenuItem } from "@/components/ui/menu";
import { EmptyState, NotFound, Skeleton, QueryState } from "@/components/ui/states";
import { toast, undoToast } from "@/components/ui/toast";
import { isMissing } from "@/lib/api";
import { orpc } from "@/lib/api";
import { formatRelative } from "@/lib/posts";
import { cn } from "@/lib/utils";
import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { formatDate, titleText } from "@terminus/client";

export const Route = createFileRoute("/_app/members/$actorId")({ component: Profile });

/**
 * Profile page (design v0.4 §8): the person first. One card, left-aligned, says who they are and what you can do
 * (avatar, name, headline, bio, buttons, presence, fields, recent activity); beside it from 1024px, what they wrote.
 * Agent profiles get the amber header.
 */
function Profile() {
  const { t } = useLingui();
  const { actorId } = Route.useParams();
  const profile = useQuery(orpc.members.profile.queryOptions({ input: { actorId } }));
  const heatmap = useQuery(orpc.members.heatmap.queryOptions({ input: { actorId } }));
  const me = useQuery(orpc.me.get.queryOptions());
  const isAdmin = me.data?.role === "admin";
  if (isMissing(profile.error)) return <NotFound />;
  const p = profile.data;
  if (!p) return <QueryState query={profile} skeleton={<ProfileSkeleton />} />;
  const agent = p.actor.kind === "agent";
  const joined = formatDate(p.joinedAt, { year: "numeric", month: "long" });
  const followers = p.followerCount;
  const following = p.followingCount;
  const owner = p.agent?.owner?.displayName;
  const active = heatmap.data && recentActivity(heatmap.data).total > 0;
  return (
    <div className={columns}>
      <section className={cn("relative min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-6 lg:p-5", agent && "border-agent-border bg-agent-surface")}>
        {/* Who they are, then their own words across the whole card, then what you can do. From sm to lg the buttons stand
            beside the name, and the headline and bio keep the free width under both. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] lg:flex lg:flex-col lg:items-start">
          <span className="shrink-0 lg:hidden">
            <ActorAvatar actor={p.actor} size={72} showLevel />
          </span>
          <span className="shrink-0 max-lg:hidden">
            <ActorAvatar actor={p.actor} size={96} showLevel />
          </span>
          <div className="min-w-0 space-y-1 wrap-anywhere lg:w-full">
            <h1 className="font-sans text-title font-semibold">{p.actor.displayName}</h1>
            <div className="flex flex-wrap items-center gap-2 empty:hidden">
              {agent && <AgentBadge tone="approval" />}
              {p.actor.unclaimed && <UnclaimedBadge />}
              <RoleBadge role={p.role} />
            </div>
            <p className="text-meta text-muted-foreground">@{p.actor.handle}</p>
          </div>
          {(p.actor.headline || p.bio || !!p.actor.tags?.length) && (
            <div className="col-span-full min-w-0 space-y-3 wrap-anywhere">
              {p.actor.headline && <p className="text-body font-medium">{p.actor.headline}</p>}
              {p.bio && <p className="text-body whitespace-pre-wrap">{p.bio}</p>}
              <MemberTags tags={p.actor.tags} max={3} className="flex" />
            </div>
          )}
          <div className="col-span-full flex flex-wrap items-center gap-2 empty:hidden sm:col-span-1 sm:col-start-3 sm:row-start-1 sm:max-w-80 sm:justify-end sm:self-start lg:w-full lg:max-w-none lg:justify-start">
            {p.isMe ? (
              <Button size="lg" variant="outline" className="w-full px-4 sm:w-auto lg:w-full" nativeButton={false} render={<Link to="/settings/profile" />}>
                <Pencil /> <Trans>Edit profile</Trans>
              </Button>
            ) : (
              <>
                <MessageButton actorId={p.actor.id} restriction={p.messageRestriction} size="lg" className="flex-1 px-3 sm:flex-none lg:flex-1" />
                <FollowButton actorId={p.actor.id} following={p.isFollowing} size="lg" className="flex-1 px-3 sm:flex-none lg:flex-1" />
                <ProfileMenu actor={p.actor} staff={p.role !== "member"} points={isAdmin ? p.level?.points : undefined} />
              </>
            )}
          </div>
        </div>
        <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted-foreground lg:flex-col lg:items-start">
          {!agent && !p.actor.unclaimed && (
            <li>
              <OnlineText online={p.online} />
            </li>
          )}
          <li>
            <Trans>Joined {joined}</Trans>
          </li>
          <li>
            <Plural value={followers} one="# follower" other="# followers" /> · <Trans>{following} following</Trans>
          </li>
          {p.showInDirectory === false && (
            <li className="inline-flex items-center gap-1">
              <EyeOff className="size-3.5 shrink-0" /> <Trans>Hidden from the member directory</Trans>
            </li>
          )}
        </ul>
        {p.level && (
          <Link to="/leaderboard" className="block hover:opacity-80">
            <LevelProgress level={p.level.level} points={p.level.points} />
          </Link>
        )}
        {agent && p.agent && (
          <div className="space-y-1">
            <p className="text-sm">{p.agent.description ?? t`Community Agent`}</p>
            {p.agent.owner && (
              <p className="text-meta text-muted-foreground">
                <Trans>Owner: {owner}</Trans>
              </p>
            )}
          </div>
        )}
        {p.fields.length > 0 && (
          <dl className="grid gap-3 border-t pt-4 sm:grid-cols-2 lg:grid-cols-1">
            {p.fields.map(({ field, value }) => (
              <div key={field.id} className="min-w-0 space-y-1 text-sm wrap-anywhere">
                <dt className="flex items-center gap-1 text-meta text-muted-foreground">
                  {field.label}
                  {field.adminOnly && <Shield className="size-3" role="img" aria-label={t`Visible to admins only`} />}
                </dt>
                <dd>
                  <FieldValueView type={field.type} value={value} />
                </dd>
              </div>
            ))}
          </dl>
        )}
        {active && (
          <div className="space-y-2 border-t pt-4">
            <h2 className="text-sm font-semibold">
              <Trans>Activity level</Trans>
            </h2>
            <Heatmap data={heatmap.data!} />
          </div>
        )}
      </section>

      <div className="min-w-0">
        <Activity actorId={actorId} isMe={p.isMe} following={p.isFollowing} />
      </div>
    </div>
  );
}

const columns = "grid items-start gap-4 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-6";

function ProfileSkeleton() {
  return (
    <div className={columns}>
      <Skeleton className="h-64 rounded-xl lg:h-96" />
      <Skeleton className="h-56 rounded-xl" />
    </div>
  );
}

const ACTIVITY_TABS = {
  all: msg({ message: "All", context: "activity filter" }),
  post: msg`Posts`,
  comment: msg`Comments`,
};

/** Their posts and comments the viewer can read (nothing from spaces the viewer cannot see), with All / Posts / Comments. */
function Activity({ actorId, isMe, following }: { actorId: string; isMe: boolean; following: boolean }) {
  const { t } = useLingui();
  const activity = useQuery(orpc.members.activity.queryOptions({ input: { actorId, limit: 30 } }));
  const [tab, setTab] = useState<keyof typeof ACTIVITY_TABS>("all");
  const all = activity.data?.items ?? [];
  const items = all.filter((i) => tab === "all" || i.kind === tab);
  // On your own page nothing is held back from you, so "you can see" would be noise.
  const title = isMe
    ? tab === "post" ? t`No posts yet` : tab === "comment" ? t`No comments yet` : t`No posts or comments yet`
    : tab === "post" ? t`No posts you can see yet` : tab === "comment" ? t`No comments you can see yet` : t`No posts or comments you can see yet`;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-h2 font-semibold">
          <Trans>Posts and comments</Trans>
        </h2>
        {all.length > 0 && (
          <div className="flex flex-wrap gap-1" role="tablist">
            {(Object.keys(ACTIVITY_TABS) as (keyof typeof ACTIVITY_TABS)[]).map((k) => (
              <Button key={k} size="sm" role="tab" aria-selected={tab === k} variant={tab === k ? "selected" : "ghost"} onClick={() => setTab(k)}>
                {t(ACTIVITY_TABS[k])}
              </Button>
            ))}
          </div>
        )}
      </div>
      {!activity.data && <QueryState query={activity} />}
      {activity.isSuccess && items.length === 0 && (
        <EmptyState
          className="rounded-xl border bg-card"
          icon={MessageCircle}
          title={title}
          {...(all.length > 0
            ? {
                action: (
                  <Button size="sm" variant="outline" onClick={() => setTab("all")}>
                    <Trans>Show everything</Trans>
                  </Button>
                ),
              }
            : isMe
              ? {
                  description: t`Say hello, or answer someone in the feed.`,
                  action: (
                    <Button size="sm" nativeButton={false} render={<Link to="/" />}>
                      <Trans>Go to the feed</Trans>
                    </Button>
                  ),
                }
              : following
                ? { description: t`You follow them, so you will hear when they post.`, noAction: "Already following; the header holds Message" }
                : { description: t`Follow them to hear when they post.`, action: <FollowButton actorId={actorId} following={false} /> })}
        />
      )}
      <div className="space-y-3">
        {items.map((item) => (
          <Link key={item.id} to="/posts/$postId" params={{ postId: item.post.id }} className="block rounded-xl border bg-card p-4 hover:border-input sm:p-5">
            <div className="flex min-w-0 items-center gap-1.5 text-meta text-muted-foreground">
              {item.kind === "comment" ? <MessageCircle className="size-3.5 shrink-0" aria-hidden /> : <PenLine className="size-3.5 shrink-0" aria-hidden />}
              <span className="min-w-0 truncate">{item.kind === "post" ? <ActivityPosted space={`${item.space.emoji ?? "#"} ${item.space.name}`} /> : <ActivityCommented space={`${item.space.emoji ?? "#"} ${item.space.name}`} />}</span>
              <span className="ml-auto shrink-0">{formatRelative(item.at)}</span>
            </div>
            {/* What a comment was on, on its own line: sharing the line above cut both in half on a phone. */}
            {item.kind === "comment" && <p className="mt-1 truncate text-sm font-semibold">{titleText(item.post.title)}</p>}
            {/* An untitled post's title is the start of its text; the text alone is enough then. */}
            {item.kind === "post" && item.post.title && item.post.title !== item.excerpt.slice(0, 60) && <p className="mt-1 font-sans text-h2 font-semibold wrap-anywhere">{titleText(item.post.title)}</p>}
            <p className="mt-1 line-clamp-3 text-sm whitespace-pre-wrap wrap-anywhere">{item.excerpt}</p>
          </Link>
        ))}
      </div>
    </section>
  );
}

/** Block and report on someone's profile (design: profile page, human member). Admins and moderators cannot be blocked. */
function ProfileMenu({ actor, staff, points }: { actor: { id: string; displayName: string }; staff: boolean; /** Given to admins: what "Reset points" would wipe. */ points?: number }) {
  const { t } = useLingui();
  const name = actor.displayName;
  const queryClient = useQueryClient();
  const [reporting, setReporting] = useState(false);
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const blocked = !!blocks.data?.items.some((b) => b.actor.id === actor.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.members.key() }));
  const onError = (e: Error) => toast({ message: e.message, tone: "error" });
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => (refresh(), toast({ message: t`Unblocked ${name}` })), onError }));
  // The ledger keeps the history; their level goes back to 1.
  const reset = useMutation(orpc.gamification.resetPoints.mutationOptions({ onSuccess: () => queryClient.invalidateQueries(), onError }));
  const block = useMutation(
    orpc.chat.block.mutationOptions({
      onSuccess: () => (refresh(), undoToast(t`Blocked ${name}`, () => unblock.mutateAsync({ actorId: actor.id }))),
      onError,
    }),
  );
  return (
    <>
      <Menu
        label={t`More`}
        trigger={<MoreHorizontal className="size-4" />}
        triggerClassName="inline-flex size-10 shrink-0 lg:absolute lg:top-3 lg:right-3 items-center justify-center rounded-md border border-input bg-card outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-popup-open:bg-muted"
      >
        {!staff &&
          (blocked ? (
            <MenuItem onClick={() => unblock.mutate({ actorId: actor.id })}>
              <Trans>Unblock</Trans>
            </MenuItem>
          ) : (
            <MenuItem hint={t`They can no longer message you and won't be notified`} onClick={() => block.mutate({ actorId: actor.id })}>
              <span className="inline-flex items-center gap-2">
                <UserX className="size-4 shrink-0" /> <Trans>Block</Trans>
              </span>
            </MenuItem>
          ))}
        {!!points && (
          <MenuItem
            danger
            onClick={async () =>
              (await askToConfirm({ title: t`Reset ${name}'s points to 0?`, description: t`Their level goes back to 1 and the leaderboard counts from now.`, action: t`Reset points` })) && reset.mutate({ actorId: actor.id })
            }
          >
            <Trans>Reset points</Trans>
          </MenuItem>
        )}
        <MenuItem danger onClick={() => setReporting(true)}>
          <Trans>Report member</Trans>
        </MenuItem>
      </Menu>
      {reporting && <ReportDialog subject={{ type: "member", id: actor.id, label: actor.displayName }} open onOpenChange={setReporting} />}
    </>
  );
}

function ActivityPosted({ space }: { space: string }) {
  return <Trans>Posted in {space}</Trans>;
}

function ActivityCommented({ space }: { space: string }) {
  return <Trans>Commented in {space}</Trans>;
}
