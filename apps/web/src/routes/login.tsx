import { Trans } from "@lingui/react/macro";
import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AuthForm, type AuthMode } from "@/components/auth-form";
import { CommunityDoor } from "@/components/community-door";
import { LegalConsent } from "@/components/legal-page";
import { referralCodeOf } from "@/lib/waitlist";

const modes: AuthMode[] = ["otp", "signIn", "signUp", "magicLink"];

export const Route = createFileRoute("/login")({
  // Invitation emails link to /login?mode=otp&email=...; `redirect` is the in-app page to return to afterwards; `ref` is
  // a waitlist share link's referral code, kept for joining the waitlist from here.
  validateSearch: (search: Record<string, unknown>): { mode?: AuthMode; email?: string; redirect?: string; ref?: string } => ({
    mode: modes.includes(search.mode as AuthMode) ? (search.mode as AuthMode) : undefined,
    email: typeof search.email === "string" ? search.email : undefined,
    // Same-origin paths only (not "//host").
    redirect: typeof search.redirect === "string" && /^\/(?!\/)/.test(search.redirect) ? search.redirect : undefined,
    // The search parser turns an all-digit code into a number.
    ref: referralCodeOf(typeof search.ref === "string" || typeof search.ref === "number" ? String(search.ref) : null) ?? undefined,
  }),
  component: Login,
});

function Login() {
  const navigate = useNavigate();
  const router = useRouter();
  const { mode, email, redirect, ref } = Route.useSearch();
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
      <CommunityDoor />
      <div className="rounded-xl border bg-card p-5 sm:p-6">
        <AuthForm
          titleAs="h2"
          initialMode={mode ?? "otp"}
          initialEmail={email ?? ""}
          redirect={redirect}
          referral={ref ?? null}
          onDone={() => (redirect ? router.history.push(redirect) : navigate({ to: "/" }))}
        />
      </div>
      <div className="space-y-3 text-center">
        <LegalConsent />
        <p className="text-sm">
          <Link to="/about" className="text-muted-foreground hover:underline">
            <Trans>Learn about this community</Trans>
          </Link>
        </p>
      </div>
    </main>
  );
}
