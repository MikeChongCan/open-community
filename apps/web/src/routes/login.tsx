import { createFileRoute, Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AuthForm, type AuthMode } from "@/components/auth-form";
import { LegalConsent } from "@/components/legal-page";

const modes: AuthMode[] = ["otp", "signIn", "signUp", "magicLink"];

export const Route = createFileRoute("/login")({
  // Invitation emails link to /login?mode=otp&email=...; `redirect` is the in-app page to return to afterwards.
  validateSearch: (search: Record<string, unknown>): { mode?: AuthMode; email?: string; redirect?: string } => ({
    mode: modes.includes(search.mode as AuthMode) ? (search.mode as AuthMode) : undefined,
    email: typeof search.email === "string" ? search.email : undefined,
    // Same-origin paths only (not "//host").
    redirect: typeof search.redirect === "string" && /^\/(?!\/)/.test(search.redirect) ? search.redirect : undefined,
  }),
  component: Login,
});

function Login() {
  const navigate = useNavigate();
  const router = useRouter();
  const { mode, email, redirect } = Route.useSearch();
  return (
    <div className="mx-auto mt-24 max-w-sm p-6">
      <AuthForm initialMode={mode ?? "otp"} initialEmail={email ?? ""} redirect={redirect} onDone={() => (redirect ? router.history.push(redirect) : navigate({ to: "/" }))} />
      <div className="mt-4">
        <LegalConsent />
      </div>
      <p className="mt-6 text-center text-sm">
        <Link to="/about" className="text-muted-foreground hover:underline">
          了解这个社区
        </Link>
      </p>
    </div>
  );
}
