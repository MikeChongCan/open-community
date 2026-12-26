import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { ActorAvatar } from "@/components/actor";
import { NewsletterSignup } from "@/components/newsletter-signup";
import { IntroVideo } from "@/components/onboarding";
import { RichText } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/api";
import { firstChar } from "@/lib/utils";
import { Skeleton, QueryState } from "@/components/ui/states";
import { formatNumber } from "@terminus/client";

export const Route = createFileRoute("/about")({ component: About });

type AboutData = {
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  about: { type: "doc"; content?: unknown[] } | null;
  introVideoUrl: string | null;
  joinPolicy: "open" | "approval" | "invite";
  memberCount: number;
  admins: { displayName: string; handle: string; avatarUrl: string | null; headline: string | null }[];
};

/** The public About page: what visitors see before joining (no sign-in needed). */
function About() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<AboutData> => {
      const res = await fetch("/api/public/about");
      if (!res.ok) throw Object.assign(new Error(t`Community not found`), { status: res.status });
      return res.json();
    },
  });
  if ((about.error as { status?: number } | null)?.status === 404)
    return (
      <p className="mx-auto mt-24 max-w-xl p-6 text-sm text-muted-foreground">
        <Trans>We couldn't find this community.</Trans>
      </p>
    );
  const a = about.data;
  const introTitle = (name: string) => t`${name} intro video`;
  return (
    <div className="mx-auto max-w-[680px] space-y-8 px-4 py-12 md:py-20">
      {!a ? (
        <QueryState query={about} skeleton={<Skeleton className="h-64 rounded-xl" />} />
      ) : (
        <>
          <header className="flex items-center gap-4">
            {a.logoUrl ? (
              <img src={a.logoUrl} alt="" className="size-14 rounded-xl object-cover" />
            ) : (
              <span className="flex size-14 items-center justify-center rounded-xl bg-accent text-title font-semibold text-accent-foreground">{firstChar(a.name)}</span>
            )}
            <div className="min-w-0">
              <h1 className="font-heading text-display break-words">{a.name}</h1>
              <p className="text-meta text-muted-foreground">
                <MemberCount count={a.memberCount} /> · {a.joinPolicy === "open" ? <Trans>Open to join</Trans> : a.joinPolicy === "approval" ? <Trans>Approval required</Trans> : <Trans>Invite only</Trans>}
              </p>
            </div>
          </header>

          {a.introVideoUrl && <IntroVideo url={a.introVideoUrl} title={introTitle(a.name)} />}

          {a.about ? <RichText doc={a.about} /> : a.description && <p className="text-body whitespace-pre-wrap">{a.description}</p>}

          <JoinAction policy={a.joinPolicy} signedIn={!!session.data} />
          {!session.data && <NewsletterSignup />}

          {a.admins.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-h2 font-semibold">
                <Trans>Admins</Trans>
              </h2>
              <ul className="space-y-3">
                {a.admins.map((admin) => (
                  <li key={admin.handle} className="flex items-center gap-3">
                    <ActorAvatar actor={{ ...admin, kind: "human" }} size={40} />
                    <span className="min-w-0">
                      <span className="block font-medium">{admin.displayName}</span>
                      {admin.headline && <span className="block text-meta text-muted-foreground">{admin.headline}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Follows the join policy: open → sign up, approval → apply, invite → "Invite only". */
function JoinAction({ policy, signedIn }: { policy: AboutData["joinPolicy"]; signedIn: boolean }) {
  if (signedIn) {
    return (
      <Button size="lg" nativeButton={false} render={<Link to="/" />}>
        <Trans>Go to community</Trans>
      </Button>
    );
  }
  if (policy === "invite") {
    return (
      <div className="space-y-2 rounded-xl border p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" disabled>
            <Lock /> <Trans>Invite only</Trans>
          </Button>
          <span className="min-w-0 text-sm text-muted-foreground">
            <Trans>You can only join this community with an invite link. Ask an admin for one.</Trans>
          </span>
        </div>
        <Link to="/login" search={{ mode: "signIn", email: undefined }} className="text-sm text-accent-foreground hover:underline">
          <Trans>Already a member? Sign in</Trans>
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="lg" nativeButton={false} render={<Link to="/login" search={{ mode: "signUp", email: undefined }} />}>
        {policy === "open" ? <Trans>Join community</Trans> : <Trans>Request to join</Trans>}
      </Button>
      {policy === "approval" && (
        <span className="text-sm text-muted-foreground">
          <Trans>Sign up, answer a few questions, and you are in once an admin approves.</Trans>
        </span>
      )}
      <Link to="/login" search={{ mode: "signIn", email: undefined }} className="text-sm text-accent-foreground hover:underline">
        <Trans>Already a member? Sign in</Trans>
      </Link>
    </div>
  );
}

/** "1,234 members" with the number grouped the way the active language writes it. */
function MemberCount({ count }: { count: number }) {
  const formatted = formatNumber(count);
  return <Plural value={count} one={`${formatted} member`} other={`${formatted} members`} />;
}
