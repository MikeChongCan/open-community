
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, Hash, Layers, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import { SpaceLink, spaceCount, SubscriptionLine, useBillingPortal } from "@/components/group-sales";
import { buyLabel, OptionNote, pickOption, PlanOptionPicker, planOptions, type PayOption } from "@/components/plan-options";
import { inlineLink, PublicShell } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { authClient } from "@/lib/api";
import { brand } from "@/lib/brand";
import { commerce, commerceKeys, isModuleMissing, isNotMemberYet, planPrice, publicApi, PublicApiError, publicKeys, startGroupCheckout, useJoinGroup, type GroupSpace, type MemberGroup, type PublicGroup } from "@/lib/commerce";
import { useDocumentTitle } from "@/lib/page-title";
import { cn } from "@/lib/utils";

/**
 * A group's sales page (`/groups/<slug>`): what the access group gives (its pitch, highlights and spaces) and how to get
 * it: join free, or a monthly / yearly subscription or one payment through Stripe Checkout. Visitors who are not signed in
 * see groups whose public sales page is on and buy as guests (Stripe collects the email; the account is made from it);
 * members see any listed group with their access: "You're in" with the way into its spaces and to billing, or the buttons.
 */
export const Route = createFileRoute("/groups/$slug")({ component: GroupPage });


/**
 * The group for this viewer: as a member (with their access, any listed group) or the public page. A signed-in member
 * never falls back to the public page when their read fails: buying from it is a guest checkout, which would bind the
 * purchase to whatever email they pay with instead of their account. Only someone the API does not take as a member yet
 * (a pending join request, a deactivated member) buys as a visitor.
 */
function useGroup(slug: string) {
  const session = authClient.useSession();
  const notFound = (e: unknown) => (e instanceof PublicApiError ? e.status === 404 : isModuleMissing(e));
  const retry = (n: number, e: unknown) => !notFound(e) && !isNotMemberYet(e) && n < 2;
  const member = useQuery({ queryKey: commerceKeys.group(slug), queryFn: () => commerce.group({ slug }), enabled: !!session.data, retry });
  const signedIn = !!session.data && !(member.isError && isNotMemberYet(member.error));
  const pub = useQuery({ queryKey: publicKeys.group(slug), queryFn: () => publicApi.group(slug), enabled: !session.isPending && !signedIn, retry });
  const query = signedIn ? member : pub;
  const pending = session.isPending || query.isPending;
  const group: PublicGroup | undefined = query.data;
  const missing = query.isError && notFound(query.error);
  return { signedIn, pending, group, memberGroup: member.data ?? null, failed: !pending && !group, missing, retry: () => query.refetch(), query };
}

function GroupPage() {
  const { slug } = Route.useParams();
  const g = useGroup(slug);
  useDocumentTitle(g.group ? `${g.group.name} | ${brand.name}` : null);

  if (g.pending) {
    return (
      <PublicShell wide>
        <QueryState
          query={g.query}
          skeleton={
            <div className="mx-auto grid w-full max-w-[1120px] gap-8 px-4 py-10 lg:grid-cols-[minmax(0,1fr)_360px]">
              <div className="space-y-4">
                <Skeleton className="h-10 w-3/4 rounded-lg" />
                <Skeleton className="h-5 w-1/2 rounded-lg" />
                <Skeleton className="h-40 w-full rounded-xl" />
              </div>
              <Skeleton className="h-72 rounded-xl" />
            </div>
          }
        />
      </PublicShell>
    );
  }
  if (g.failed || !g.group) {
    return (
      <PublicShell>
        <div className="mx-auto max-w-md space-y-3 px-4 py-24 text-center">
          <h1 className="font-heading text-title">{g.missing ? <Trans>Group not found</Trans> : <Trans>Couldn't load this page</Trans>}</h1>
          {g.missing && (
            <p className="text-sm text-muted-foreground">
              {g.signedIn ? <Trans>The link may be outdated, or the group is no longer offered.</Trans> : <Trans>The link may be outdated, or the group is not public. Members can sign in to see it.</Trans>}
            </p>
          )}
          {g.missing ? (
            g.signedIn ? (
              <Button variant="outline" nativeButton={false} render={<Link to="/groups" />}>
                <Trans>Browse all groups</Trans>
              </Button>
            ) : (
              <Button variant="outline" nativeButton={false} render={<Link to="/login" search={{ redirect: `/groups/${slug}` }} />}>
                <Trans>Sign in</Trans>
              </Button>
            )
          ) : (
            <Button variant="outline" onClick={() => void g.retry()}>
              <Trans>Try again</Trans>
            </Button>
          )}
        </div>
      </PublicShell>
    );
  }
  return <GroupPageBody group={g.group} memberGroup={g.memberGroup} signedIn={g.signedIn} />;
}

type Choice = { options: PayOption[]; option: PayOption | null; choose: (key: string) => void };
type Cta = { kind: "member" } | { kind: "join"; signedIn: boolean } | { kind: "buy"; as: "guest" | "member" } | { kind: "unavailable" };

/** What this viewer can do: open it (a member), join free, buy (as themselves or as a guest), or nothing yet. */
function ctaFor(g: PublicGroup, memberGroup: MemberGroup | null, signedIn: boolean): Cta {
  if (memberGroup?.access.member) return { kind: "member" };
  if (g.mode === "free") return { kind: "join", signedIn };
  if (!g.purchasable || g.plans.length === 0) return { kind: "unavailable" };
  return { kind: "buy", as: signedIn ? "member" : "guest" };
}

function GroupPageBody({ group: g, memberGroup, signedIn }: { group: PublicGroup; memberGroup: MemberGroup | null; signedIn: boolean }) {
  const { t } = useLingui();
  const options = planOptions(g.plans);
  const [optionKey, setOptionKey] = useState<string | null>(null);
  const choice: Choice = { options, option: pickOption(options, optionKey), choose: setOptionKey };
  const cta = ctaFor(g, memberGroup, signedIn);
  const member = cta.kind === "member";
  // Phones and tablets: the bottom buy bar shows only once the inline card's button has scrolled up out of view.
  const inlineCta = useRef<HTMLDivElement>(null);
  const [ctaGone, setCtaGone] = useState(false);
  useEffect(() => {
    const el = inlineCta.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => e && setCtaGone(!e.isIntersecting && e.boundingClientRect.top < 0));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <PublicShell wide>
      <div className="mx-auto grid w-full max-w-[1120px] gap-10 px-4 py-8 md:py-12 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-10 md:space-y-12">
          <header className="space-y-4">
            <nav aria-label={t`Breadcrumb`} className="text-meta font-medium text-muted-foreground">
              <ol className="flex flex-wrap items-center gap-1.5">
                <li className="min-w-0 break-words">
                  <Link to="/" className={inlineLink}>
                    {g.community.name}
                  </Link>
                </li>
                <li aria-hidden>/</li>
                <li>
                  <Link to="/groups" className={inlineLink}>
                    <Trans>Groups</Trans>
                  </Link>
                </li>
              </ol>
            </nav>
            <h1 className="font-heading text-title-lg text-balance break-words md:text-display">{g.name}</h1>
            {g.subtitle && <p className="text-h2 text-pretty text-muted-foreground">{g.subtitle}</p>}
            {g.spaces.length > 0 && (
              <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Layers className="size-4 shrink-0" aria-hidden /> {spaceCount(g.spaces.length)}
                </span>
              </p>
            )}
          </header>
          <div className="space-y-6 md:space-y-8">
            {g.description && <p className="text-body whitespace-pre-line">{g.description}</p>}
            {/* Below lg the one price card sits right after the pitch; on desktop it lives in the right column. */}
            <div className="lg:hidden">
              <GroupPriceCard group={g} memberGroup={memberGroup} cta={cta} choice={choice} compact ctaRef={inlineCta} />
            </div>
            {g.highlights.length > 0 && (
              <section className="space-y-4" aria-labelledby="highlights">
                <h2 id="highlights" className="font-heading text-title-sm">
                  <Trans>What you get</Trans>
                </h2>
                <ul className="grid gap-3 rounded-xl border p-5 sm:grid-cols-2">
                  {g.highlights.map((h) => (
                    <li key={h} className="flex gap-2.5 text-body">
                      <Check className="mt-1 size-4 shrink-0 text-success" aria-hidden />
                      <span className="min-w-0">{h}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
          {g.spaces.length > 0 && <Spaces spaces={g.spaces} member={member} />}
        </div>
        <aside className="hidden lg:sticky lg:top-20 lg:block">
          <GroupPriceCard group={g} memberGroup={memberGroup} cta={cta} choice={choice} />
        </aside>
      </div>
      <MobileBar group={g} cta={cta} option={choice.option} visible={ctaGone} />
    </PublicShell>
  );
}

function SpaceRow({ space: s }: { space: GroupSpace }) {
  return (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-sm" aria-hidden>
        {s.emoji ?? <Hash className="size-4 text-muted-foreground" />}
      </span>
      <span className="min-w-0 flex-1 break-words">{s.name}</span>
    </>
  );
}

/** The group's spaces (secret ones are never listed); members open them from here. */
function Spaces({ spaces, member }: { spaces: GroupSpace[]; member: boolean }) {
  return (
    <section className="space-y-4" aria-labelledby="spaces">
      <h2 id="spaces" className="font-heading text-title-sm">
        <Trans>Spaces included</Trans>
      </h2>
      <ul className="divide-y rounded-xl border">
        {spaces.map((s) => (
          <li key={s.id}>
            {member ? (
              <SpaceLink space={s} className="flex min-h-12 items-center gap-3 px-4 py-2.5 text-body hover:bg-muted/60">
                <SpaceRow space={s} />
              </SpaceLink>
            ) : (
              <div className="flex min-h-12 items-center gap-3 px-4 py-2.5 text-body">
                <SpaceRow space={s} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function useGroupCheckout(g: PublicGroup) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ as, planId }: { as: "guest" | "member"; planId: string }) => {
      if (as === "member") {
        const result = await startGroupCheckout(g.accessGroupId, planId);
        if (result.alreadyOwned || !result.url) await queryClient.invalidateQueries();
        return result.url;
      }
      const { url } = await publicApi.guestCheckout({ groupSlug: g.slug, planId });
      window.location.assign(url);
      return url;
    },
  });
}

function CtaButtons({ group: g, memberGroup, cta, option, size = "lg", stacked = true }: { group: PublicGroup; memberGroup: MemberGroup | null; cta: Cta; option: PayOption | null; size?: "lg" | "default"; stacked?: boolean }) {
  const { t } = useLingui();
  const checkout = useGroupCheckout(g);
  const join = useJoinGroup();
  const here = `/groups/${g.slug}`;
  const full = cn(stacked && "w-full");
  // Leaving for Stripe takes a moment: keep the button busy until the page goes.
  const busy = checkout.isPending || (checkout.isSuccess && !!checkout.data);
  const first = (memberGroup ?? g).spaces[0];
  const firstName = first?.name ?? "";
  switch (cta.kind) {
    case "member":
      return first ? (
        <Button size={size} className={cn(full, "h-auto min-h-9 whitespace-normal", size === "lg" && "min-h-10")} nativeButton={false} render={first.type === "course" ? <Link to="/courses/$courseId" params={{ courseId: first.id }} /> : <Link to="/spaces/$spaceId" params={{ spaceId: first.id }} />}
        >

          <Trans>Open {firstName}</Trans>
        </Button>
      ) : null;
    case "join":
      return cta.signedIn ? (
        <div className="flex min-w-0 flex-col gap-2">
          <Button size={size} className={full} pending={join.isPending} onClick={() => join.mutate(g.accessGroupId)}>
            <Trans>Join free</Trans>
          </Button>
          {join.error && (
            <p role="alert" className="text-sm text-destructive">
              {join.error.message}
            </p>
          )}
        </div>
      ) : (
        <div className={cn("flex gap-2", stacked ? "flex-col" : "items-center")}>
          <Button size={size} className={cn(full, "whitespace-nowrap")} nativeButton={false} render={<Link to="/login" search={{ mode: "signUp", redirect: here }} />}>
            <Trans>Join free</Trans>
          </Button>
          <Link to="/login" search={{ redirect: here }} className={cn("self-center text-center text-sm whitespace-nowrap", inlineLink)}>
            <Trans>Sign in</Trans>
          </Link>
        </div>
      );
    case "unavailable":
      return (
        <Button size={size} className={full} disabled>
          <Trans>Not on sale yet</Trans>
        </Button>
      );
    case "buy":
      return (
        <div className={cn("flex min-w-0 gap-2", stacked ? "flex-col" : "items-center")}>
          {/* Long translations wrap inside the button instead of pushing the bottom bar off screen. */}
          <Button
            size={size}
            className={cn(full, "h-auto min-h-9 whitespace-normal", size === "lg" && "min-h-10")}
            pending={busy}
            disabled={!option?.planId}
            onClick={() => option?.planId && checkout.mutate({ as: cta.as, planId: option.planId })}
          >
            {buyLabel(option?.interval)}
          </Button>
          {cta.as === "guest" && stacked && (
            <Link to="/login" search={{ redirect: here }} className={cn("self-center text-center text-sm", inlineLink)}>
              <Trans>Have an account? Sign in to buy</Trans>
            </Link>
          )}
          {checkout.error && <CheckoutError message={checkout.error.message} />}
        </div>
      );
  }
}

function CheckoutError({ message }: { message: string }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      <Trans>Couldn't open the payment page: {message}</Trans>
    </p>
  );
}

/** A member's access:
 "You're in", the subscription's renewal, the way in, billing, and leaving a free group they joined. */
function MemberPanel({ group: g, memberGroup: m }: { group: PublicGroup; memberGroup: MemberGroup }) {
  const queryClient = useQueryClient();
  const portal = useBillingPortal(`/groups/${g.slug}`);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leave = useMutation({ mutationFn: () => commerce.leaveGroup({ accessGroupId: g.accessGroupId }), onSuccess: () => queryClient.invalidateQueries() });
  const sub = m.access.subscription;
  const portalBusy = portal.isPending || portal.isSuccess;
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-body font-semibold text-success">
        <Check className="size-5 shrink-0" aria-hidden /> <Trans>You're in</Trans>
      </p>
      {sub && <SubscriptionLine subscription={sub} />}
      <CtaButtons group={g} memberGroup={m} cta={{ kind: "member" }} option={null} />
      {sub && (
        <Button variant="outline" className="w-full" pending={portalBusy} onClick={() => portal.mutate()}>
          <Trans>Manage billing</Trans>
        </Button>
      )}
      {portal.error && <p className="text-sm text-destructive">{portal.error.message}</p>}
      {g.mode === "free" && m.access.source === "self" && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
          {confirmLeave ? (
            <>
              <span>
                <Trans>Leave this group? You lose its spaces.</Trans>
              </span>
              <Button variant="ghost" size="sm" onClick={() => setConfirmLeave(false)}>
                <Trans>Cancel</Trans>
              </Button>
              <Button variant="destructive" size="sm" disabled={leave.isPending} onClick={() => leave.mutate()}>
                <Trans>Leave group</Trans>
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" onClick={() => setConfirmLeave(true)}>
              <Trans>Leave group</Trans>
            </Button>
          )}
        </div>
      )}
      {leave.error && <p className="text-sm text-destructive">{leave.error.message}</p>}
    </div>
  );
}

/** The price (the chosen plan with its interval, or free), the plan picker, the call to action and what it includes. */
function GroupPriceCard({
  group: g,
  memberGroup,
  cta,
  choice,
  compact = false,
  ctaRef,
}: {
  group: PublicGroup;
  memberGroup: MemberGroup | null;
  cta: Cta;
  choice: Choice;
  compact?: boolean;
  ctaRef?: Ref<HTMLDivElement>;
}) {
  const { t } = useLingui();
  const paid = g.mode !== "free";
  const price = paid ? (choice.option ? planPrice(choice.option.priceDisplay, choice.option.interval) : null) : t({ message: "Free", context: "price" });
  return (
    <div className={cn("space-y-4 rounded-xl border bg-card", compact ? "p-4" : "p-6")}>
      {cta.kind === "member" && memberGroup ? (
        <div ref={ctaRef}>
          <MemberPanel group={g} memberGroup={memberGroup} />
        </div>
      ) : (
        <>
          {price && (
            <div className="space-y-0.5">
              <p className="font-heading text-title-lg break-words">{price}</p>
              {paid && choice.option && <OptionNote interval={choice.option.interval} />}
            </div>
          )}
          {cta.kind === "buy" && choice.options.length > 1 && <PlanOptionPicker options={choice.options} value={choice.option?.key ?? null} onChange={choice.choose} />}
          <div ref={ctaRef}>
            <CtaButtons group={g} memberGroup={memberGroup} cta={cta} option={choice.option} />
          </div>
          {cta.kind === "buy" && cta.as === "guest" && (
            <p className="text-meta text-muted-foreground">
              <Trans>Secure payment with Stripe. Your payment email becomes your account, and you can start right after paying.</Trans>
            </p>
          )}
        </>
      )}
      {!compact && g.spaces.length > 0 && (
        <div className="space-y-2 border-t pt-4 text-sm">
          <p className="font-medium">
            <Trans>This group includes</Trans>
          </p>
          <ul className="space-y-1.5 text-muted-foreground">
            <li className="flex items-center gap-2">
              <Layers className="size-4 shrink-0" aria-hidden /> {spaceCount(g.spaces.length)}
            </li>
          </ul>
        </div>
      )}
      {paid && cta.kind !== "member" && (
        <Link to="/refund" className={cn("flex min-h-6 w-fit items-center gap-1.5 text-meta", inlineLink)}>
          <ShieldCheck className="size-3.5 shrink-0" aria-hidden /> <Trans>Read the refund policy</Trans>
        </Link>
      )}
    </div>
  );
}

/** Phones and tablets: once the inline card's button has scrolled away, the price and the button stay at the bottom. */
function MobileBar({ group: g, cta, option, visible }: { group: PublicGroup; cta: Cta; option: PayOption | null; visible: boolean }) {
  if (cta.kind === "member" || cta.kind === "unavailable") return null;
  const price = g.mode === "free" ? null : option ? planPrice(option.priceDisplay, option.interval) : null;
  return (
    <>
      <div className="h-20 lg:hidden" aria-hidden />
      <div hidden={!visible} className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-[960px] items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{g.name}</p>
            <p className="truncate text-body font-semibold">{price ?? <Trans context="price">Free</Trans>}</p>
          </div>
          <div className="max-w-[55%] shrink-0">
            <CtaButtons group={g} memberGroup={null} cta={cta} option={option} size="default" stacked={false} />
          </div>
        </div>
      </div>
    </>
  );
}
