import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { flatPages, homeLead, homeNext, intlTag, pageOptions } from "@terminus/client";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useState } from "react";
import { NewPostDialog, StartPostRow } from "@/components/composer";
import { FirstPostMoment, GetStarted, useGetStarted } from "@/components/onboarding";
import { PostCard } from "@/components/post-card";
import { HomeNextRow, useYourRail } from "@/components/right-rail";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { Menu, MenuItem, menuRow } from "@/components/ui/menu";
import { QueryState, SkeletonList } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { useMoreAtEnd } from "@/lib/scroll";
import { cn } from "@/lib/utils";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { selectedClass } from "@/components/ui/selected";
import { Check, ChevronDown } from "lucide-react";

export const Route = createFileRoute("/_app/")({
  beforeLoad: async ({ context, location }) => {
    // Signed-out visitors see the public landing page (rendered by the _app route); nothing here may need a session.
    if (context.publicHome) return;
    // Old links to the feed's "saved" filter: saved posts have their own page.
    if ((location.search as { saved?: unknown }).saved !== undefined) throw redirect({ to: "/saved", search: { type: "post" }, replace: true });
    // Key moment 1: a new member lands on the welcome page once, right after joining.
    const onboarding = await context.queryClient.ensureQueryData(orpc.onboarding.get.queryOptions()).catch(() => null);
    if (onboarding?.showWelcome) throw redirect({ to: "/welcome" });
  },
  component: Feed,
});

/** Feed sorts (design v0.4: Latest / Popular / Recent activity). */
const SORTS = ["latest", "popular", "activity"] as const;
type FeedSort = (typeof SORTS)[number];
const LABELS = { latest: msg`Latest`, popular: msg`Popular`, activity: msg`Recent activity` };

/**
 * Home opens on what people said: where to write, how it is ordered, then posts. Below lg the sort row and the posts run
 * edge to edge; from xl the Get Started row sits in the rail instead of above the posts. Below xl, where there is no
 * rail, the sort row also carries the one thing that waits for the member.
 */
function Feed() {
  const { t } = useLingui();
  const [sort, setSort] = useState<FeedSort>("latest");
  const [composing, setComposing] = useState(false);
  const feed = useInfiniteQuery(orpc.feed.home.infiniteOptions({ input: (cursor) => ({ sort, limit: 20, cursor }), ...pageOptions, select: flatPages }));
  const me = useQuery(orpc.me.get.queryOptions());
  const openComposer = () => setComposing(true);
  const { next, setUpAside } = useHomeLead();
  const empty = feed.isSuccess && feed.data.items.length === 0;
  return (
    <div className="flex min-w-0 flex-col max-lg:-mt-4 lg:gap-3">
      <h1 className="sr-only">{t`Feed`}</h1>
      {/* `contents`, so a row that is not there (or not at this width) leaves no gap behind. */}
      <div className="contents max-lg:*:-mx-4">
        <GetStarted className={cn("max-lg:rounded-none max-lg:border-x-0 max-lg:border-t-0 max-lg:bg-sidebar xl:hidden", setUpAside && "hidden")} />
        <CompleteProfile className={setUpAside ? "max-xl:hidden" : undefined} />
        <FirstPostMoment />
      </div>
      {empty ? (
        <FirstWords onWrite={openComposer} />
      ) : (
        <>
          {me.data && <StartPostRow actor={me.data} onClick={openComposer} className="max-lg:my-3" />}
          {/* The line under the row is this box's, so the fade on crowded tabs leaves it whole. Its height is the same with or
              without the row, so nothing moves when that arrives. */}
          <div className="flex min-h-10 min-w-0 items-center justify-between gap-2 max-lg:-mx-4 max-lg:border-b max-lg:px-4 xl:min-h-0">
            <SortMenu sort={sort} onSort={setSort} />
            <SortTabs sort={sort} onSort={setSort} />
            {next && <HomeNextRow next={next} className="max-sm:flex-1 max-sm:justify-end sm:max-w-[55%] xl:hidden" />}
          </div>
          <QueryState query={feed} skeleton={<SkeletonList variant="cards" />}>
            {(data) => (
              <div className="max-lg:space-y-0 lg:space-y-4">
                {data.items.map((post) => (
                  <PostCard key={post.id} post={post} showSpace byActivity={sort === "activity"} />
                ))}
                <LoadMore query={feed} />
              </div>
            )}
          </QueryState>
        </>
      )}
      {composing && <NewPostDialog open onOpenChange={setComposing} />}
    </div>
  );
}

/** A community with nothing said yet: one thing to do. */
function FirstWords({ onWrite }: { onWrite: () => void }) {
  const about = useQuery(orpc.community.about.queryOptions());
  const admin = useQuery(orpc.me.get.queryOptions()).data?.role === "admin";
  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center lg:rounded-xl lg:border lg:bg-card lg:px-6">
      <p className="text-meta font-medium text-muted-foreground wrap-anywhere">{about.data?.name}</p>
      <h2 className="text-title-sm font-semibold">
        <Trans>Say the first thing</Trans>
      </h2>
      <p className="max-w-sm text-sm text-muted-foreground">
        <Trans>A question, a win or a hello gives everyone who comes next something to answer.</Trans>
      </p>
      <Button onClick={onWrite}>
        <Trans>Write the first post</Trans>
      </Button>
      {admin && (
        <Link to="/admin/invites" className="min-h-6 text-meta text-muted-foreground underline underline-offset-2">
          <Trans>Invite people</Trans>
        </Link>
      )}
    </div>
  );
}

/**
 * What the row says, and whether it stands in for the rows about setting up (the checklist, the missing profile
 * fields): there is one of the two above the posts, never both.
 */
function useHomeLead() {
  const yours = useYourRail(true);
  const profile = useQuery(orpc.me.profile.queryOptions());
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const checklist = useGetStarted();
  const setup = checklist || !!profile.data?.missingRequired.length;
  const next = homeNext(yours.waiting, yours.events, yours.next);
  // Not before everything that decides is in, so a row never appears and then gives way to another.
  const ready = !yours.loading && !profile.isLoading && !onboarding.isLoading;
  const lead = ready ? homeLead(next, setup) : null;
  return { next: lead === "next" ? next : null, setUpAside: lead === "next" };
}

type SortProps = { sort: FeedSort; onSort: (sort: FeedSort) => void };

/** A phone's sort: one chip, which leaves the rest of the line for what waits. */
function SortMenu({ sort, onSort }: SortProps) {
  const { t } = useLingui();
  const current = t(LABELS[sort]);
  return (
    <Menu
      label={t`Sort: ${current}`}
      align="start"
      triggerClassName="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border pr-2.5 pl-3 text-sm font-medium whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
      trigger={
        <>
          {current}
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
        </>
      }
    >
      {SORTS.map((value) => (
        <MenuItem key={value} className={menuRow} onClick={() => onSort(value)}>
          <Check className={cn("size-4 shrink-0", sort !== value && "invisible")} aria-hidden />
          {t(LABELS[value])}
        </MenuItem>
      ))}
    </Menu>
  );
}

function SortTabs({ sort, onSort }: SortProps) {
  const { t } = useLingui();
  const [row, more] = useMoreAtEnd("x");
  return (
    <div
      ref={row}
      data-more={more || undefined}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] max-sm:hidden sm:gap-2 data-more:[mask-image:linear-gradient(to_right,black_calc(100%-32px),transparent)]"
      role="tablist"
      aria-label={t`Sort`}
    >
      {SORTS.map((value) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={sort === value}
          onClick={() => onSort(value)}
          className={cn(
            "inline-flex h-8 shrink-0 items-center rounded-md px-2.5 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3",
            sort === value ? selectedClass : "text-muted-foreground hover:bg-muted",
          )}
        >
          {t(LABELS[value])}
        </button>
      ))}
    </div>
  );
}

/** Onboarding: required profile fields the member has not filled in yet (e.g. a field added after they joined). */
function CompleteProfile({ className }: { className?: string }) {
  const { t } = useLingui();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const missing = profile.data?.fields.filter((f) => profile.data.missingRequired.includes(f.field.id)) ?? [];
  if (missing.length === 0) return null;
  const fields = new Intl.ListFormat(intlTag(), { type: "conjunction" }).format(missing.map((f) => f.field.label));
  return (
    <div className={cn("flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-sidebar px-4 py-2 text-sm lg:rounded-xl lg:border", className)}>
      <span className="min-w-0">{t`Complete your profile so others can get to know you. Still missing: ${fields}`}</span>
      <Button size="sm" nativeButton={false} render={<Link to="/settings/profile" />}>
        <Trans>Fill in</Trans>
      </Button>
    </div>
  );
}
