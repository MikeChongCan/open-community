import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { AlertCircle, CheckCircle2, Clock, Mail, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PublicShell, textLink } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { authClient, client } from "@/lib/api";
import { brand } from "@/lib/brand";
import { publicApi, PublicApiError, publicKeys, type PublicOrderStatus } from "@/lib/commerce";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/states";

/**
 * Where Stripe Checkout returns (`/learn/<slug>/success?session_id=…[&claim=…]`): polls the order until the webhook
 * settles it. A guest whose payment created their account exchanges the one-time `claim` for a session and lands on the
 * first lesson; an email that already had an account signs in with that email (the purchase is already on it). Pending,
 * failed, expired, review and refunded orders each say what happens next.
 */
export const Route = createFileRoute("/learn/$slug_/success")({
  validateSearch: (search: Record<string, unknown>): { session_id?: string; claim?: string } => ({
    session_id: typeof search.session_id === "string" ? search.session_id : undefined,
    claim: typeof search.claim === "string" ? search.claim : undefined,
  }),
  component: PurchaseSuccess,
});

/** Poll every 2 s for the first minute, then every 10 s; after two minutes say it is slow (still polling). */
const SLOW_AFTER_MS = 120_000;

function PurchaseSuccess() {
  const { slug } = Route.useParams();
  const { session_id: sessionId, claim } = Route.useSearch();
  const { t } = useLingui();
  const session = authClient.useSession();
  const [startedAt] = useState(() => Date.now());
  const [slowElapsed, setSlowElapsed] = useState(() => Date.now() - startedAt > SLOW_AFTER_MS);
  useEffect(() => {
    if (slowElapsed) return;
    const id = setTimeout(() => setSlowElapsed(true), Math.max(0, startedAt + SLOW_AFTER_MS - Date.now()));
    return () => clearTimeout(id);
  }, [slowElapsed, startedAt]);
  const order = useQuery({
    queryKey: ["public", "order", sessionId],
    queryFn: () => publicApi.order(sessionId!),
    enabled: !!sessionId,
    retry: (n, e) => !(e instanceof PublicApiError && e.status === 404) && n < 3,
    refetchInterval: (q) => (q.state.data && q.state.data.status !== "pending" ? false : Date.now() - startedAt < 60_000 ? 2_000 : 10_000),
  });
  const slow = order.data?.status === "pending" && slowElapsed;
  const courseLink = (
    <Link to="/learn/$slug" params={{ slug }} className={cn("text-sm", textLink)}>
      <Trans>Back to the course</Trans>
    </Link>
  );

  if (!sessionId || (order.isError && order.error instanceof PublicApiError && order.error.status === 404)) {
    return (
      <Shell icon={<AlertCircle className="size-7 text-muted-foreground" />} title={t`Order not found`} body={t`The link may be incomplete. If you paid, sign in with your payment email.`}>
        <SignInWithEmail redirect={`/learn/${slug}`} />
        {courseLink}
      </Shell>
    );
  }
  if (order.isError) {
    return (
      <Shell icon={<AlertCircle className="size-7 text-destructive" />} title={t`Couldn't load this page`}>
        <Button variant="outline" onClick={() => order.refetch()}>
          <Trans>Try again</Trans>
        </Button>
      </Shell>
    );
  }
  const o = order.data;
  if (!o || o.status === "pending") {
    return (
      <Shell
        icon={<Skeleton className="size-7 rounded-full" />}
        title={t`Confirming your payment…`}
        body={
          slow
            ? t`This is taking longer than usual. We will also email you once the payment is confirmed; you can sign in with your payment email later.`
            : t`Stripe usually tells us within a few seconds. This page refreshes by itself; please keep it open.`
        }
      >
        {o && <PurchasedCourse order={o} />}
      </Shell>
    );
  }
  if (o.status === "paid" || o.status === "partially_refunded") {
    return <Paid order={o} sessionId={sessionId} claim={claim} signedIn={!!session.data} sessionPending={session.isPending} />;
  }
  if (o.status === "needs_review") {
    return (
      <Shell
        icon={<Clock className="size-7 text-muted-foreground" />}
        title={t`Your order is being reviewed`}
        body={t`We received your payment, but an admin needs to confirm it before the course opens. We will email you; contact support if you have questions.`}
      >
        <Support />
      </Shell>
    );
  }
  if (o.status === "failed" || o.status === "expired") {
    return (
      <Shell
        icon={<XCircle className="size-7 text-destructive" />}
        title={o.status === "failed" ? t`Payment not completed` : t`The payment page expired`}
        body={t`You were not charged. You can go back to the course and try again.`}
      >
        <Button nativeButton={false} render={<Link to="/learn/$slug" params={{ slug }} />}>
          <Trans>Back to the course</Trans>
        </Button>
      </Shell>
    );
  }
  return (
    <Shell icon={<AlertCircle className="size-7 text-muted-foreground" />} title={t`This order was refunded`}>
      <Support />
      {courseLink}
    </Shell>
  );
}

/**
 * A paid order: a guest with a fresh account signs in with the claim (once) and goes to the first lesson; a signed-in
 * buyer goes straight there; an email that already had an account signs in with that email.
 */
function Paid({ order: o, sessionId, claim, signedIn, sessionPending }: { order: PublicOrderStatus; sessionId: string; claim?: string; signedIn: boolean; sessionPending: boolean }) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [failed, setFailed] = useState<string | null>(null);
  const started = useRef(false);
  const canClaim = !!claim && o.claimable && !signedIn;
  const courseId = o.course.id;

  useEffect(() => {
    if (started.current || sessionPending || !courseId) return;
    if (!signedIn && !canClaim) return;
    started.current = true;
    void (async () => {
      try {
        if (canClaim) {
          const { token } = await publicApi.claim(sessionId, claim!);
          await publicApi.verifyOneTimeToken(token);
          queryClient.clear();
        }
        await openCourse(courseId);
      } catch (e) {
        setFailed((e as Error).message);
      }
    })();
  }, [sessionPending, signedIn, canClaim, courseId]);

  /** The first lesson the buyer may open (the course's "continue" lesson), else the course page. */
  async function openCourse(id: string) {
    const course = await client.courses.enroll({ courseId: id }).catch(() => client.courses.get({ courseId: id }));
    if (course.nextLessonId) await navigate({ to: "/lessons/$lessonId", params: { lessonId: course.nextLessonId }, replace: true });
    else await navigate({ to: "/courses/$courseId", params: { courseId: id }, replace: true });
  }

  if ((signedIn || canClaim) && !failed && courseId) {
    return (
      <Shell icon={<CheckCircle2 className="size-7 text-success" />} title={t`Payment successful`} body={t`Signing you in and opening the course…`}>
        <PurchasedCourse order={o} />
        <Skeleton className="h-10 w-40" />
      </Shell>
    );
  }
  return (
    <Shell
      icon={<CheckCircle2 className="size-7 text-success" />}
      title={t`Payment successful`}
      body={t`Your payment email already has an account, and the course was added to it. Sign in with that email to start.`}
    >
      <PurchasedCourse order={o} />
      <SignInWithEmail redirect={courseId ? `/courses/${courseId}` : "/courses"} primary />
      {/* The icon sits on the first line; wrapped lines start at the text edge, and pretty wrapping avoids a lone last character. */}
      <p className="flex max-w-[44ch] items-start gap-1.5 text-left text-meta text-pretty text-muted-foreground">
        <Mail className="mt-[0.2em] size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 text-pretty">
          <Trans>We also sent a sign-in link to your payment email.</Trans>
        </span>
      </p>
      {failed && <p className="text-meta text-muted-foreground">{failed}</p>}
    </Shell>
  );
}

/** The sign-in page with the email code (OTP) form, coming back to `redirect`. */
function SignInWithEmail({ redirect, primary = false }: { redirect: string; primary?: boolean }) {
  return (
    <Button variant={primary ? "default" : "outline"} size="lg" className="h-auto min-h-10 max-w-full whitespace-normal" nativeButton={false} render={<Link to="/login" search={{ mode: "otp", redirect }} />}>
      <Mail /> <Trans>Sign in with your payment email</Trans>
    </Button>
  );
}

function Support() {
  const email = brand.supportEmail;
  return email ? (
    <p className="text-sm break-words text-muted-foreground">
      <Trans>Need help? Write to {email}</Trans>
    </p>
  ) : null;
}

/** The bought course as a small card: its cover thumbnail (from the public course, when it has one) and its name. */
function PurchasedCourse({ order: o }: { order: PublicOrderStatus }) {
  const slug = o.course.slug;
  const course = useQuery({ queryKey: publicKeys.course(slug ?? ""), queryFn: () => publicApi.course(slug!), enabled: !!slug, retry: false });
  const cover = course.data?.coverUrl;
  return (
    <div className="flex w-full items-center gap-3 rounded-xl border bg-card p-3 text-left">
      {cover ? (
        <img src={cover} alt="" className="aspect-video w-24 shrink-0 rounded-lg border bg-muted object-contain" />
      ) : (
        <span className="flex aspect-video w-24 shrink-0 items-center justify-center rounded-lg bg-muted text-title" aria-hidden>
          {course.data?.emoji ?? "📘"}
        </span>
      )}
      <p className="min-w-0 text-body font-medium text-pretty">{o.course.name}</p>
    </div>
  );
}

/** Success states: the page fills the screen (footer at the bottom), the block sits ~16vh from the top on desktop. */
function Shell({ icon, title, body, children }: { icon: ReactNode; title: string; body?: string; children?: ReactNode }) {
  return (
    <PublicShell wide hideSignIn>
      <div className="mx-auto flex max-w-md flex-col items-center gap-4 px-4 pt-12 pb-16 text-center md:pt-[16vh]" aria-live="polite">
        <span className="flex size-14 items-center justify-center rounded-xl bg-muted">{icon}</span>
        <h1 className="font-heading text-title text-balance">{title}</h1>
        {body && <p className="text-body text-muted-foreground">{body}</p>}
        {children}
      </div>
    </PublicShell>
  );
}
