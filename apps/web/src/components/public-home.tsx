import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { formatNumber } from "@terminus/client";
import { ArrowRight, BookOpen, Hourglass, Users } from "lucide-react";
import { useState } from "react";
import { NewsletterSignup } from "@/components/newsletter-signup";
import { PublicCourseGrid } from "@/components/public-courses";
import { PublicShell } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";
import { WaitlistForm } from "@/components/waitlist-form";
import { brand } from "@/lib/brand";
import { publicApi, publicKeys, type PublicCourseCard } from "@/lib/commerce";
import { referralCodeOf, useSiteInfo, waitlistOutcomeOf, waitlistSourceOf } from "@/lib/waitlist";

type PublicAbout = { name: string; logoUrl: string | null; description: string | null; joinPolicy: "open" | "approval" | "invite"; memberCount: number };

/** How many courses the landing page features before linking to the full catalog: one full row of the four-column desktop grid. */
const FEATURED = 4;
/** Below this the member count reads as empty, so the hero shows the public course count instead. */
const SHOW_MEMBERS_FROM = 50;

/**
 * The signed-out home page (`/`) when the community has public courses or the site is in waitlist mode (and no published
 * landing page, which the API serves instead): what the community is, the featured courses, "Browse courses" as the primary
 * button and "Join free" beside it as the outline one (the header carries "Sign in"; it replaces "Join free" here only when
 * the community is invite-only). In waitlist mode the waitlist form takes the place of "Join free" and the newsletter form.
 * Otherwise `/` still goes straight to sign-in.
 */
export function PublicHome() {
  const { t } = useLingui();
  const site = useSiteInfo().data;
  const waitlist = site?.launchMode === "waitlist";
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<PublicAbout> => {
      const res = await fetch("/api/public/about");
      if (!res.ok) throw new Error(res.statusText);
      return res.json();
    },
  });
  const courses = useQuery({ queryKey: publicKeys.courses, queryFn: publicApi.courses });
  const a = about.data;
  const name = a?.name ?? brand.name;
  const description = a?.description || brand.description || t`Join the community to learn, share and grow with peers.`;
  const canJoin = (a?.joinPolicy ?? "open") !== "invite";
  const items = courses.data?.items ?? [];
  const courseCount = items.length;
  return (
    <PublicShell wide>
      <section className="border-b bg-muted/40">
        <div className="mx-auto flex w-full max-w-[1120px] flex-col items-start gap-6 px-4 py-8 md:py-10 lg:py-12">
          <div className="min-w-0 space-y-3 md:space-y-4">
            <h1 className="font-heading text-title-lg text-balance break-words md:text-[52px] md:leading-[60px] lg:text-[60px] lg:leading-[68px]">{name}</h1>
            <p className="max-w-[36ch] text-h2 text-pretty whitespace-pre-line text-muted-foreground">{description}</p>
            {a && a.memberCount >= SHOW_MEMBERS_FROM ? (
              <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                <Users className="size-4 shrink-0" aria-hidden /> <MemberCount count={a.memberCount} />
              </p>
            ) : (
              courseCount > 0 && (
                <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <BookOpen className="size-4 shrink-0" aria-hidden /> <Plural value={courseCount} one="# course" other="# courses" />
                </p>
              )
            )}
          </div>
          {waitlist ? (
            <>
              {courseCount > 0 && (
                <Button size="lg" className="px-5 text-body" nativeButton={false} render={<Link to="/learn" />}>
                  <Trans>Browse courses</Trans>
                </Button>
              )}
              <WaitlistSection newsletterOption={site?.newsletterSignup ?? false} />
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <Button size="lg" className="px-5 text-body" nativeButton={false} render={<Link to="/learn" />}>
                  <Trans>Browse courses</Trans>
                </Button>
                <Button size="lg" variant="outline" className="px-5 text-body" nativeButton={false} render={canJoin ? <Link to="/login" search={{ mode: "signUp" }} /> : <Link to="/login" />}>
                  {canJoin ? <Trans>Join free</Trans> : <Trans>Sign in</Trans>}
                </Button>
              </div>
              <NewsletterSignup className="w-full max-w-[560px]" />
            </>
          )}
        </div>
      </section>
      {/* In waitlist mode the page may have no public courses at all: then there is nothing to feature. */}
      {!(waitlist && courses.isSuccess && courseCount === 0) && <FeaturedCourses loading={courses.isPending} items={items} />}
    </PublicShell>
  );
}

/**
 * The waitlist form on the home page. `?ref=` (a share link's referral code), the UTM parameters and an outside referrer go
 * with the sign-up; `?waitlist=` is the outcome the no-JavaScript form's redirect reports. Read once, when the page opens.
 */
function WaitlistSection({ newsletterOption }: { newsletterOption: boolean }) {
  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const [opened] = useState(() => {
    const params = new URLSearchParams(searchStr);
    return {
      referral: referralCodeOf(params.get("ref")),
      outcome: waitlistOutcomeOf(params.get("waitlist")),
      source: waitlistSourceOf(searchStr, document.referrer, window.location.host),
    };
  });
  return (
    <section className="w-full max-w-[560px] space-y-3 rounded-xl border bg-background p-5" aria-labelledby="waitlist-title">
      <div className="space-y-1">
        <h2 id="waitlist-title" className="flex items-center gap-2 text-body font-semibold">
          <Hourglass className="size-4 shrink-0 text-muted-foreground" aria-hidden /> <Trans>Join the waitlist</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>New members join by invitation right now. Add your email and we'll invite you when it's your turn. Already invited? Sign in or sign up with the email address the invitation was sent to.</Trans>
        </p>
      </div>
      <WaitlistForm referral={opened.referral} initialOutcome={opened.outcome} source={opened.source} newsletterOption={newsletterOption} />
    </section>
  );
}

function FeaturedCourses({ loading, items }: { loading: boolean; items: PublicCourseCard[] }) {
  return (
    <section className="mx-auto w-full max-w-[1120px] space-y-5 px-4 py-8 md:py-10" aria-labelledby="featured">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="featured" className="font-heading text-title">
          <Trans>Featured courses</Trans>
        </h2>
        {items.length > FEATURED && (
          <Link to="/learn" className="inline-flex items-center gap-1 text-sm font-medium text-accent-foreground hover:underline">
            <Trans>All courses</Trans> <ArrowRight className="size-4 shrink-0" />
          </Link>
        )}
      </div>
      {loading ? <Skeleton className="h-80 rounded-xl" /> : <PublicCourseGrid courses={items.slice(0, FEATURED)} />}
    </section>
  );
}

/** "1,234 members" with the number grouped the way the active language writes it. */
function MemberCount({ count }: { count: number }) {
  const formatted = formatNumber(count);
  return <Plural value={count} one={`${formatted} member`} other={`${formatted} members`} />;
}
