import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { BookOpen, Check, ChevronDown, Clock, Lock, PlayCircle, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import { IntroVideo } from "@/components/onboarding";
import { lessonCount } from "@/components/public-courses";
import { buyLabel, courseOptions, OptionNote, pickOption, PlanOptionPicker, type PayOption } from "@/components/plan-options";
import { inlineLink, PublicShell } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { authClient, orpc } from "@/lib/api";
import { brand } from "@/lib/brand";
import { formatPrice, isNotMemberYet, planPrice, publicApi, PublicApiError, publicKeys, startMemberCheckout, type PublicCourseDetail } from "@/lib/commerce";
import { formatDuration } from "@/lib/courses";
import { formatMinutes, totalMinutes } from "@/lib/duration";
import { useDocumentTitle } from "@/lib/page-title";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/**
 * A course's public sales page (no sign-in): hero with the cover or preview video, price and the one call to action,
 * what you will learn, the outline (titles and lengths only, free previews marked), the instructor, FAQ and the refund
 * policy. The API serves its title, Open Graph tags and Course/Offer JSON-LD in the HTML for crawlers.
 */
export const Route = createFileRoute("/learn/$slug")({ component: SalesPage });

/** The price shown: the chosen way to pay (with its interval), else the course's one price. */
const offerPrice = (c: PublicCourseDetail, option: PayOption | null) =>
  option ? planPrice(option.priceDisplay, option.interval) : c.offer ? formatPrice(c.offer.amount, c.offer.currency) : null;

function SalesPage() {
  const { slug } = Route.useParams();
  const course = useQuery({ queryKey: publicKeys.course(slug), queryFn: () => publicApi.course(slug), retry: (n, e) => !(e instanceof PublicApiError && e.status === 404) && n < 2 });
  useDocumentTitle(course.data ? `${course.data.name} | ${brand.name}` : null);

  if (course.isPending) {
    return (
      <PublicShell wide>
        <QueryState
          query={course}
          skeleton={
            <div className="mx-auto grid w-full max-w-[1120px] gap-8 px-4 py-10 lg:grid-cols-[minmax(0,1fr)_360px]">
              <div className="space-y-4">
                <Skeleton className="h-10 w-3/4 rounded-lg" />
                <Skeleton className="h-5 w-1/2 rounded-lg" />
                <Skeleton className="aspect-video w-full rounded-xl" />
              </div>
              <Skeleton className="h-72 rounded-xl" />
            </div>
          }
        />
      </PublicShell>
    );
  }
  if (course.isError) {
    const missing = course.error instanceof PublicApiError && course.error.status === 404;
    return (
      <PublicShell>
        <div className="mx-auto max-w-md space-y-3 px-4 py-24 text-center">
          <h1 className="font-heading text-title">{missing ? <Trans>Course not found</Trans> : <Trans>Couldn't load this page</Trans>}</h1>
          {missing && (
            <p className="text-sm text-muted-foreground">
              <Trans>The link may be outdated, or the course is not public.</Trans>
            </p>
          )}
          {missing ? (
            <Button variant="outline" nativeButton={false} render={<Link to="/learn" />}>
              <Trans>Browse all courses</Trans>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => course.refetch()}>
              <Trans>Try again</Trans>
            </Button>
          )}
        </div>
      </PublicShell>
    );
  }
  return <SalesPageBody course={course.data} />;
}

function SalesPageBody({ course: c }: { course: PublicCourseDetail }) {
  const { t } = useLingui();
  const minutes = totalMinutes(c.totalDurationSeconds);
  const previews = c.sections.flatMap((s) => s.lessons).filter((l) => l.isPreview).length;
  // Every way to buy (one-time, monthly, yearly); the choice is shared by the price card and the bottom bar.
  const options = courseOptions(c.offer?.options ?? []);
  const [optionKey, setOptionKey] = useState<string | null>(null);
  const choice: Choice = { options, option: pickOption(options, optionKey), choose: setOptionKey };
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
  const cover = c.previewVideoUrl ? (
    <IntroVideo url={c.previewVideoUrl} title={c.name} />
  ) : c.coverUrl ? (
    <img src={c.coverUrl} alt="" className="aspect-video w-full rounded-xl border bg-muted object-contain" />
  ) : null;
  return (
    <PublicShell wide>
      <div className="mx-auto grid w-full max-w-[1120px] gap-10 px-4 py-8 md:py-12 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
        <div className="min-w-0 space-y-10 md:space-y-12">
          {/* Hero */}
          <header className="space-y-4">
            <nav aria-label={t`Breadcrumb`} className="text-meta font-medium text-muted-foreground">
              <ol className="flex flex-wrap items-center gap-1.5">
                <li className="min-w-0 break-words">
                  <Link to="/" className={inlineLink}>
                    {c.community.name}
                  </Link>
                </li>
                <li aria-hidden>/</li>
                <li>
                  <Link to="/learn" className={inlineLink}>
                    <Trans>Courses</Trans>
                  </Link>
                </li>
              </ol>
            </nav>
            <h1 className="font-heading text-title-lg text-balance break-words md:text-display">
              {c.emoji && <span className="mr-2">{c.emoji}</span>}
              {c.name}
            </h1>
            {c.subtitle && <p className="text-h2 text-pretty text-muted-foreground">{c.subtitle}</p>}
            <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <BookOpen className="size-4 shrink-0" aria-hidden /> {lessonCount(c.lessonCount)}
              </span>
              {minutes && (
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="size-4 shrink-0" aria-hidden /> {formatMinutes(minutes)}
                </span>
              )}
              {previews > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <PlayCircle className="size-4 shrink-0" aria-hidden /> <Trans>Free preview × {previews}</Trans>
                </span>
              )}
            </p>
          </header>
          <div className="space-y-6 md:space-y-8">
            {c.description && <p className="text-body whitespace-pre-line">{c.description}</p>}
            {/* Below lg the one price card sits right after the pitch, full content width; on desktop it lives in the right column. */}
            <div className="lg:hidden">
              <PriceCard course={c} choice={choice} compact ctaRef={inlineCta} />
            </div>
            {c.outcomes.length > 0 && (
              <section className="space-y-4" aria-labelledby="outcomes">
                <h2 id="outcomes" className="font-heading text-title-sm">
                  <Trans>What you will learn</Trans>
                </h2>
                <ul className="grid gap-3 rounded-xl border p-5 sm:grid-cols-2">
                  {c.outcomes.map((o) => (
                    <li key={o} className="flex gap-2.5 text-body">
                      <Check className="mt-1 size-4 shrink-0 text-success" aria-hidden />
                      <span className="min-w-0">{o}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
          {/* Phones only: the cover after the outcomes, at most ~36% of the screen height (tablets skip it; desktop shows it in the rail). */}
          {cover && <div className="w-full max-w-[min(100%,calc(36vh*16/9))] md:hidden">{cover}</div>}
          <Outline course={c} />
          {c.instructorBio && (
            <section className="space-y-4" aria-labelledby="instructor">
              <h2 id="instructor" className="font-heading text-title-sm">
                <Trans>Your instructor</Trans>
              </h2>
              <p className="text-body whitespace-pre-line text-foreground/90">{c.instructorBio}</p>
            </section>
          )}
          {c.faq.length > 0 && (
            <section className="space-y-4" aria-labelledby="faq">
              <h2 id="faq" className="font-heading text-title-sm">
                <Trans>FAQ</Trans>
              </h2>
              <div className="divide-y rounded-xl border">
                {c.faq.map((f) => (
                  <details key={f.question} className="group px-5 py-4">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-body font-medium [&::-webkit-details-marker]:hidden">
                      <span className="min-w-0">{f.question}</span>
                      <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                    </summary>
                    <p className="mt-3 text-sm whitespace-pre-line text-muted-foreground">{f.answer}</p>
                  </details>
                ))}
              </div>
            </section>
          )}
        </div>
        {/* Desktop: the one price card, beside the title from the top of the page and sticky while reading. */}
        <aside className="hidden lg:sticky lg:top-20 lg:block lg:space-y-4">
          {cover}
          <PriceCard course={c} choice={choice} />
        </aside>
      </div>
      <MobileBuyBar course={c} option={choice.option} visible={ctaGone} />
    </PublicShell>
  );
}

function Outline({ course: c }: { course: PublicCourseDetail }) {
  if (c.sections.length === 0) return null;
  const minutes = totalMinutes(c.totalDurationSeconds);
  return (
    <section className="space-y-4" aria-labelledby="outline">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="outline" className="font-heading text-title-sm">
          <Trans>Course outline</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          {lessonCount(c.lessonCount)}
          {minutes && ` · ${formatMinutes(minutes)}`}
        </p>
      </div>
      <div className="space-y-4">
        {c.sections.map((s, i) => (
          <div key={`${i}-${s.title}`} className="overflow-hidden rounded-xl border">
            <h3 className="flex items-center justify-between gap-2 bg-muted/60 px-4 py-3 text-sm font-semibold">
              <span className="min-w-0">{s.title}</span>
              <span className="shrink-0 font-normal text-muted-foreground">{lessonCount(s.lessons.length)}</span>
            </h3>
            <ul className="divide-y">
              {s.lessons.map((l, j) => (
                <li key={`${j}-${l.title}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                  {l.isPreview ? <PlayCircle className="size-4 shrink-0 text-accent-foreground" aria-hidden /> : <Lock className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className="min-w-0 flex-1">{l.title}</span>
                  {l.isPreview && (
                    <Badge>
                      <Trans>Free preview</Trans>
                    </Badge>
                  )}
                  {l.durationSeconds ? <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{formatDuration(l.durationSeconds)}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

type Cta =
  | { kind: "loading" }
  | { kind: "continue"; courseId: string; lessonId: string | null }
  | { kind: "guest" }
  | { kind: "member" }
  | { kind: "free"; signedIn: boolean }
  | { kind: "unavailable" }
  | { kind: "error"; retry: () => void };

/**
 * The call to action for this viewer: owners continue learning; signed-out visitors buy straight away (Stripe collects the
 * email; the account is made from it) with "Sign in" as the second choice; signed-in members check out as themselves.
 * A signed-in viewer whose own course read fails gets a retry, never the guest checkout: that would bind the purchase
 * to whatever email they pay with instead of their account.
 */
function useCta(c: PublicCourseDetail): Cta {
  const session = authClient.useSession();
  const mine = useQuery({ ...orpc.courses.get.queryOptions({ input: { courseId: c.id } }), enabled: !!session.data, retry: false });
  // A pending join request or a deactivated member is not a member the API serves yet: they buy as a visitor.
  const signedIn = !!session.data && !(mine.isError && isNotMemberYet(mine.error));
  if (session.isPending || (signedIn && mine.isPending)) return { kind: "loading" };
  if (signedIn && mine.isError) return { kind: "error", retry: () => void mine.refetch() };
  const detail = signedIn ? mine.data : undefined;
  if (detail && (detail.purchase?.owned || (!detail.purchase && detail.granted && detail.canView))) {
    return { kind: "continue", courseId: c.id, lessonId: detail.nextLessonId };
  }
  if (c.access !== "paid") return { kind: "free", signedIn };
  if (!c.offer?.purchasable) return { kind: "unavailable" };
  return signedIn ? { kind: "member" } : { kind: "guest" };
}

/** The ways to buy and the chosen one (planId null: the one-time price). */
type Choice = { options: PayOption[]; option: PayOption | null; choose: (key: string) => void };

function useCheckout(c: PublicCourseDetail) {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async ({ kind, planId }: { kind: "guest" | "member"; planId: string | null }) => {
      if (kind === "member") {
        const result = await startMemberCheckout(c.id, planId);
        if (result.alreadyOwned) await navigate({ to: "/courses/$courseId", params: { courseId: c.id } });
        return;
      }
      const { url } = await publicApi.guestCheckout({ slug: c.slug, ...(planId ? { planId } : {}) });
      window.location.assign(url);
    },
  });
}

function CtaButtons({ course: c, cta, option, size = "lg", stacked = true }: { course: PublicCourseDetail; cta: Cta; option: PayOption | null; size?: "lg" | "default"; stacked?: boolean }) {
  const navigate = useNavigate();
  const checkout = useCheckout(c);
  const here = `/learn/${c.slug}`;
  const full = cn(stacked && "w-full");
  // Leaving for Stripe takes a moment: keep the button busy until the page goes.
  const busy = checkout.isPending || checkout.isSuccess;
  switch (cta.kind) {
    case "loading":
      return <Skeleton className={cn("h-10 min-w-32", full)} />;
    case "continue":
      return (
        <Button
          size={size}
          className={full}
          onClick={() => (cta.lessonId ? navigate({ to: "/lessons/$lessonId", params: { lessonId: cta.lessonId } }) : navigate({ to: "/courses/$courseId", params: { courseId: cta.courseId } }))}
        >
          <Trans>Continue learning</Trans>
        </Button>
      );
    case "free":
      return cta.signedIn ? (
        <Button size={size} className={full} nativeButton={false} render={<Link to="/courses/$courseId" params={{ courseId: c.id }} />}>
          <Trans>Start for free</Trans>
        </Button>
      ) : (
        <div className={cn("flex gap-2", stacked ? "flex-col" : "items-center")}>
          <Button size={size} className={cn(full, "whitespace-nowrap")} nativeButton={false} render={<Link to="/login" search={{ mode: "signUp", redirect: `/courses/${c.id}` }} />}>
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
    case "error":
      return (
        <div className={cn("flex min-w-0 gap-2", stacked ? "flex-col" : "items-center")}>
          <p role="alert" className="text-sm text-destructive">
            <Trans>Couldn't check your access to this course.</Trans>
          </p>
          <Button size={size} variant="outline" className={full} onClick={cta.retry}>
            <Trans>Try again</Trans>
          </Button>
        </div>
      );
    case "guest":
    case "member":
      return (
        <div className={cn("flex min-w-0 gap-2", stacked ? "flex-col" : "items-center")}>
          {/* Long translations wrap inside the button instead of pushing the bottom bar off screen. */}
          <Button size={size} className={cn(full, "h-auto min-h-9 whitespace-normal", size === "lg" && "min-h-10")} pending={busy} onClick={() => checkout.mutate({ kind: cta.kind as "guest" | "member", planId: option?.planId ?? null })}>
            {buyLabel(option?.interval)}
          </Button>
          {cta.kind === "guest" && stacked && (
            <Link to="/login" search={{ redirect: here }} className={cn("self-center text-center text-sm", inlineLink)}>
              <Trans>Have an account? Sign in to buy</Trans>
            </Link>
          )}
          {checkout.error && (
            <CheckoutError message={checkout.error.message} />
          )}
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

/** Price, the call to action, what the course includes and the refund policy. */
function PriceCard({ course: c, choice, compact = false, ctaRef }: { course: PublicCourseDetail; choice: Choice; compact?: boolean; ctaRef?: Ref<HTMLDivElement> }) {
  const { t } = useLingui();
  const cta = useCta(c);
  const minutes = totalMinutes(c.totalDurationSeconds);
  const price = offerPrice(c, choice.option) ?? (c.access === "paid" ? null : t({ message: "Free", context: "price" }));
  const buying = cta.kind === "guest" || cta.kind === "member";
  const length = minutes ? formatMinutes(minutes) : null;
  return (
    <div className={cn("space-y-4 rounded-xl border bg-card", compact ? "p-4" : "p-6")}>
      {cta.kind === "continue" ? (
        <p className="flex items-center gap-2 text-body font-semibold text-success">
          <Check className="size-5 shrink-0" aria-hidden /> <Trans>You own this course</Trans>
        </p>
      ) : (
        price && (
          <div className="space-y-0.5">
            <p className="font-heading text-title-lg break-words">{price}</p>
            {c.offer && <OptionNote interval={choice.option?.interval ?? "one_time"} />}
          </div>
        )
      )}
      {buying && choice.options.length > 1 && <PlanOptionPicker options={choice.options} value={choice.option?.key ?? null} onChange={choice.choose} />}
      <div ref={ctaRef}>
        <CtaButtons course={c} cta={cta} option={choice.option} />
      </div>
      {cta.kind === "guest" && (
        <p className="text-meta text-muted-foreground">
          <Trans>Secure payment with Stripe. Your payment email becomes your account, and you can start right after paying.</Trans>
        </p>
      )}
      {!compact && (
        <div className="space-y-2 border-t pt-4 text-sm">
          <p className="font-medium">
            <Trans>This course includes</Trans>
          </p>
          <ul className="space-y-1.5 text-muted-foreground">
            <li className="flex items-center gap-2">
              <BookOpen className="size-4 shrink-0" aria-hidden /> {lessonCount(c.lessonCount)}
            </li>
            {length && (
              <li className="flex items-center gap-2">
                <Clock className="size-4 shrink-0" aria-hidden /> <Trans>Total length {length}</Trans>
              </li>
            )}
          </ul>
        </div>
      )}
      {c.offer && (
        <Link to="/refund" className={cn("flex min-h-6 w-fit items-center gap-1.5 text-meta", inlineLink)}>
          <ShieldCheck className="size-3.5 shrink-0" aria-hidden /> <Trans>Read the refund policy</Trans>
        </Link>
      )}
    </div>
  );
}

/**
 * Phones and tablets: once the inline price card's button has scrolled out of view, the price and the button stay at the
 * bottom of the screen while reading (never both at once).
 */
function MobileBuyBar({ course: c, option, visible }: { course: PublicCourseDetail; option: PayOption | null; visible: boolean }) {
  const cta = useCta(c);
  if (cta.kind === "loading" || cta.kind === "continue" || cta.kind === "unavailable" || cta.kind === "error") return null;
  return (
    <>
      <div className="h-20 lg:hidden" aria-hidden />
      <div hidden={!visible} className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
        <div className="mx-auto flex max-w-[960px] items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{c.name}</p>
            <p className="truncate text-body font-semibold">{offerPrice(c, option) ?? <Trans context="price">Free</Trans>}</p>
          </div>
          <div className="max-w-[55%] shrink-0">
            <CtaButtons course={c} cta={cta} option={option} size="default" stacked={false} />

          </div>
        </div>
      </div>
    </>
  );
}
