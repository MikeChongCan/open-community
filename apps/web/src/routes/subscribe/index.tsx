import { Trans } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock, Users } from "lucide-react";
import { NewsletterSignup } from "@/components/newsletter-signup";
import { PublicShell } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { authClient } from "@/lib/api";
import { useNewsletterInfo } from "@/lib/newsletter";
import { firstChar } from "@/lib/utils";

export const Route = createFileRoute("/subscribe/")({
  validateSearch: (search: Record<string, unknown>): { community?: string } => (typeof search.community === "string" && search.community ? { community: search.community } : {}),
  component: SubscribePage,
});

type JoinPolicy = "open" | "approval" | "invite";

/** The standalone newsletter page (works signed out): the community, the subscribe form, and joining the community for free. */
function SubscribePage() {
  const { community } = Route.useSearch();
  const info = useNewsletterInfo(community);
  const session = authClient.useSession();
  const about = useQuery({
    queryKey: ["public-about-policy", community ?? null],
    queryFn: async (): Promise<{ joinPolicy: JoinPolicy }> => {
      const res = await fetch(`/api/public/about${community ? `?community=${encodeURIComponent(community)}` : ""}`);
      if (!res.ok) throw new Error(res.statusText);
      return res.json();
    },
    retry: false,
  });
  const c = info.data?.community;
  return (
    <PublicShell>
      <div className="mx-auto w-full max-w-[560px] space-y-6 px-4 py-12 md:py-20">
        {info.isPending ? (
          <QueryState query={info} skeleton={<Skeleton className="h-64 rounded-xl" />} />
        ) : !c ? (
          <div className="space-y-2 rounded-xl border p-6">
            <h1 className="font-heading text-title">
              <Trans>Newsletter unavailable</Trans>
            </h1>
            <p className="text-sm text-muted-foreground">
              <Trans>This community does not have a newsletter.</Trans>
            </p>
          </div>
        ) : (
          <>
            <header className="flex items-center gap-4">
              {c.logoUrl ? (
                <img src={c.logoUrl} alt="" className="size-14 rounded-xl object-cover" />
              ) : (
                <span className="flex size-14 shrink-0 items-center justify-center rounded-xl bg-accent text-title font-semibold text-accent-foreground" aria-hidden>
                  {firstChar(c.name)}
                </span>
              )}
              <div className="min-w-0">
                <h1 className="font-heading text-title break-words">
                  <Trans>The {c.name} newsletter</Trans>
                </h1>
                <p className="text-sm text-muted-foreground">
                  <Trans>Free updates by email. No account needed.</Trans>
                </p>
              </div>
            </header>
            <NewsletterSignup community={community} heading={false} />
            {!session.data && about.data && <JoinCommunity policy={about.data.joinPolicy} />}
          </>
        )}
      </div>
    </PublicShell>
  );
}

/** The free way in: the existing sign-up flow (or, invite-only, signing in). Joining also puts members on the list. */
function JoinCommunity({ policy }: { policy: JoinPolicy }) {
  return (
    <section className="space-y-3 rounded-xl border bg-muted/40 p-5">
      <h2 className="flex items-center gap-2 text-body font-semibold">
        <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden /> <Trans>Want to join the conversation?</Trans>
      </h2>
      {policy === "invite" ? (
        <>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <Trans>The community is invite only. Ask an admin for an invite link.</Trans>
          </p>
          <Link to="/login" search={{ mode: "signIn" }} className="text-sm text-accent-foreground hover:underline">
            <Trans>Already a member? Sign in</Trans>
          </Link>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {policy === "open" ? (
              <Trans>Members post, comment and learn together. Joining is free and includes the newsletter.</Trans>
            ) : (
              <Trans>Members post, comment and learn together. Joining is free once an admin approves, and includes the newsletter.</Trans>
            )}
          </p>
          <Button nativeButton={false} render={<Link to="/login" search={{ mode: "signUp" }} />}>
            {policy === "open" ? <Trans>Join the community free</Trans> : <Trans>Request to join free</Trans>}
          </Button>
        </>
      )}
    </section>
  );
}
