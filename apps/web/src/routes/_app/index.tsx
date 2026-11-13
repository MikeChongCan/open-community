import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { flatPages, pageOptions } from "@terminus/client";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { Bookmark, MessageSquarePlus } from "lucide-react";
import { useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { NewPostDialog } from "@/components/composer";
import { FirstPostMoment, GetStarted } from "@/components/onboarding";
import { PostCard } from "@/components/post-card";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { EmptyState, QueryState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/")({
  // "已收藏" is a filter on the feed (?saved=1), not a sort (design review §2).
  validateSearch: (search: Record<string, unknown>): { saved?: boolean } => (search.saved === true || search.saved === "true" || search.saved === 1 ? { saved: true } : {}),
  // Key moment 1: a new member lands on the welcome page once, right after joining.
  beforeLoad: async ({ context }) => {
    const onboarding = await context.queryClient.ensureQueryData(orpc.onboarding.get.queryOptions()).catch(() => null);
    if (onboarding?.showWelcome) throw redirect({ to: "/welcome" });
  },
  component: Feed,
});

/** Feed sorts (design v0.4: 最新 / 热门 / 最新活动). */
const SORTS = ["latest", "popular", "activity"] as const;
const LABELS = { latest: "最新", popular: "热门", activity: "最新活动" } as const;

function Feed() {
  const { saved } = Route.useSearch();
  const navigate = useNavigate();
  const [sort, setSort] = useState<(typeof SORTS)[number]>("latest");
  const [composing, setComposing] = useState(false);
  const feed = useInfiniteQuery(orpc.feed.home.infiniteOptions({ input: (cursor) => ({ sort, limit: 20, bookmarked: saved, cursor }), ...pageOptions, select: flatPages }));
  const me = useQuery(orpc.me.get.queryOptions());
  const about = useQuery(orpc.community.about.queryOptions());
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-title">{saved ? "收藏的帖子" : "动态"}</h1>
        <div className="flex items-center gap-1" role="tablist" aria-label="排序">
          {SORTS.map((v) => (
            <Button key={v} size="sm" role="tab" aria-selected={sort === v} variant={sort === v ? "secondary" : "ghost"} onClick={() => setSort(v)}>
              {LABELS[v]}
            </Button>
          ))}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <Button
            size="sm"
            variant={saved ? "secondary" : "ghost"}
            aria-pressed={!!saved}
            onClick={() => navigate({ to: "/", search: saved ? {} : { saved: true } })}
          >
            <Bookmark className={saved ? "fill-current" : undefined} /> 仅看收藏的帖子
          </Button>
        </div>
      </div>
      {!saved && (
        <>
          <GetStarted communityName={about.data?.name} memberName={me.data?.displayName} />
          <FirstPostMoment />
          <CompleteProfile />
          {me.data && (
            <button type="button" onClick={() => setComposing(true)} className="flex w-full items-center gap-3 rounded-2xl border bg-card px-5 py-4 text-left text-body text-muted-foreground hover:border-input">
              <ActorAvatar actor={me.data} size={36} showLevel={false} />
              写点什么，和大家分享…
            </button>
          )}
        </>
      )}
      <QueryState
        query={feed}
        skeleton={<SkeletonList variant="cards" />}
        isEmpty={(d) => d.items.length === 0}
        empty={
          saved ? (
            <EmptyState icon={Bookmark} title="还没有收藏的帖子" description="在帖子下点书签图标，或在「更多」菜单里选「收藏」，之后都在这里。" action={<Button size="sm" variant="outline" onClick={() => navigate({ to: "/" })}>回到动态</Button>} />
          ) : (
            <EmptyState icon={MessageSquarePlus} title="动态里还没有帖子" description="加入感兴趣的空间，或者发第一篇帖子，大家的动态都会出现在这里。" action={<Button size="sm" onClick={() => setComposing(true)}>发第一篇帖子</Button>} />
          )
        }
      >
        {(data) => (
          <div className="space-y-7">
            {data.items.map((post) => (
              <PostCard key={post.id} post={post} showSpace />
            ))}
            <LoadMore query={feed} />
          </div>
        )}
      </QueryState>
      {composing && <NewPostDialog open onOpenChange={setComposing} />}
    </div>
  );
}

/** Onboarding: required profile fields the member has not filled in yet (e.g. a field added after they joined). */
function CompleteProfile() {
  const profile = useQuery(orpc.me.profile.queryOptions());
  const missing = profile.data?.fields.filter((f) => profile.data.missingRequired.includes(f.field.id)) ?? [];
  if (missing.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-sidebar p-4 text-sm">
      <span>完善资料，让大家更了解你：还差 {missing.map((f) => f.field.label).join("、")}</span>
      <Button size="sm" nativeButton={false} render={<Link to="/settings/profile" />}>
        去填写
      </Button>
    </div>
  );
}
