import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { useCaptcha } from "@/components/turnstile";
import { WaitlistForm } from "@/components/waitlist-form";
import { authErrorMessage, type SignInProviders } from "@terminus/client";
import { authClient } from "@/lib/api";
import { useSiteInfo } from "@/lib/waitlist";

export type AuthMode = "otp" | "signIn" | "signUp" | "magicLink";

const input = "h-10 w-full rounded-lg border border-input bg-transparent px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const titles: Record<AuthMode, MessageDescriptor> = {
  otp: msg`Sign in or join`,
  signIn: msg`Sign in with a password`,
  signUp: msg({ message: "Sign up", context: "form title" }),
  magicLink: msg`Sign in with an email link`,
};

/** The links that switch to another way in. */
const switchLabels: Record<AuthMode, MessageDescriptor> = {
  otp: msg`Email code`,
  signIn: msg`Use a password`,
  signUp: msg`Create an account`,
  magicLink: msg`Email me a sign-in link`,
};

/** The quiet line under the form. From the email code (the default) the emailed link is further in, behind "Didn't get a code?". */
const otherWays: Record<AuthMode, AuthMode[]> = {
  otp: ["signIn", "signUp"],
  signIn: ["otp", "signUp", "magicLink"],
  signUp: ["otp", "signIn", "magicLink"],
  magicLink: ["otp", "signIn", "signUp"],
};

/** This page's address without an earlier sign-in's ?error=, where a failed full-page sign-in comes back to. */
function pageWithoutError() {
  const here = new URL(window.location.href);
  here.searchParams.delete("error");
  here.searchParams.delete("error_description");
  return here.href;
}

/** The sign-up hook's answer to a new account while the site is in waitlist mode and the email has no invitation. */
const WAITLIST_ONLY = "WAITLIST_ONLY";

/**
 * Sign in or up. The email code is the default: one field and one button, no password to remember, and new emails get an
 * account on the first code (the server still applies invite-only, waitlist and approval rules).
 * While the site is in waitlist mode, sign-up says it needs an invitation and offers the waitlist; a new account the
 * server refuses for that (whichever way in) switches to the waitlist with the email filled in.
 */
export function AuthForm({
  initialMode = "otp",
  initialEmail = "",
  redirect = "/",
  offerWaitlist = true,
  referral = null,
  titleAs: Title = "h1",
  onDone,
}: {
  initialMode?: AuthMode;
  initialEmail?: string;
  /** Where a full-page sign-in lands afterwards (Google, Apple, the magic-link page): an in-app path. */
  redirect?: string;
  /** False where the person already holds an invitation (the invite page): no waitlist offer there. */
  offerWaitlist?: boolean;
  /** A waitlist referral code (`?ref=`), passed on when the person joins the waitlist from here. */
  referral?: string | null;
  /** "h2" where the page already has its heading (the community's name). */
  titleAs?: "h1" | "h2";
  onDone: () => void;
}) {
  const { t } = useLingui();
  const site = useSiteInfo().data;
  const waitlistMode = offerWaitlist && site?.launchMode === "waitlist";
  // A Google / Apple sign-in (or an email link) that failed comes back to this page with ?error=CODE.
  const [returnedError] = useState(() => new URLSearchParams(window.location.search).get("error"));
  const refusedForWaitlist = offerWaitlist && returnedError === WAITLIST_ONLY;
  const [view, setView] = useState<"auth" | "waitlist">(refusedForWaitlist ? "waitlist" : "auth");
  /** Why the waitlist view opened by itself (the server's WAITLIST_ONLY answer), shown above its form. */
  const [waitlistNotice, setWaitlistNotice] = useState<string | null>(() => (refusedForWaitlist ? authErrorMessage({ code: WAITLIST_ONLY }, t`New sign-ups need a waitlist invitation.`) : null));
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [noCode, setNoCode] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    returnedError && !refusedForWaitlist ? authErrorMessage({ code: returnedError }, t`Couldn't sign in with that provider. Please try again.`) : null,
  );
  const [pending, setPending] = useState(false);
  const { captcha, captchaHeaders } = useCaptcha();

  const switchTo = (next: AuthMode) => {
    setView("auth");
    setWaitlistNotice(null);
    setMode(next);
    setError(null);
    setCodeSent(false);
    setLinkSent(false);
    setNoCode(false);
  };
  const openWaitlist = (notice: string | null) => {
    setError(null);
    setWaitlistNotice(notice);
    setView("waitlist");
  };
  /** Shows an auth error, or opens the waitlist when the server refused a new account for want of an invitation. */
  const fail = (failure: { code?: string; status?: number; message?: string }, fallback: string) => {
    const message = authErrorMessage(failure, fallback);
    if (offerWaitlist && failure.code === WAITLIST_ONLY) return openWaitlist(message);
    setError(message);
  };

  async function sendCode() {
    setError(null);
    setPending(true);
    const result = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" }, { headers: await captchaHeaders() });
    setPending(false);
    if (result.error) return fail(result.error, t`Couldn't send. Please try again.`);
    setCodeSent(true);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === "otp" && !codeSent) return sendCode();
    setError(null);
    setPending(true);
    const result =
      mode === "otp"
        ? await authClient.signIn.emailOtp({ email, otp })
        : mode === "signIn"
          ? await authClient.signIn.email({ email, password }, { headers: await captchaHeaders() })
          : mode === "signUp"
            ? await authClient.signUp.email({ email, password, name }, { headers: await captchaHeaders() })
            : // A link the server refuses (expired, or a new account without a waitlist invitation) comes back to this page with ?error=.
              await authClient.signIn.magicLink({ email, callbackURL: `${window.location.origin}${redirect}`, errorCallbackURL: pageWithoutError() }, { headers: await captchaHeaders() });
    setPending(false);
    if (result.error) return fail(result.error, t`Something went wrong. Please try again.`);
    if (mode === "magicLink") return setLinkSent(true);
    onDone();
  }

  // An invitation-only site cannot promise "or join".
  const title = mode === "otp" && waitlistMode ? t`Sign in` : t(titles[mode]);
  const onCodeStep = mode === "otp" && codeSent;

  const submitLabel = mode === "otp" ? (codeSent ? t`Sign in` : t`Continue with email`) : mode === "magicLink" ? t`Send sign-in link` : mode === "signUp" ? t({ message: "Sign up", context: "button" }) : t`Sign in`;

  if (view === "waitlist") {
    return (
      <div className="space-y-6">
        <h1 className="text-title">
          <Trans>Join the waitlist</Trans>
        </h1>
        <p role={waitlistNotice ? "alert" : undefined} className="text-sm text-muted-foreground">
          {waitlistNotice ?? <Trans>New sign-ups are by invitation right now. Join the waitlist and we'll email you an invitation when it's your turn.</Trans>}
        </p>
        <WaitlistForm initialEmail={email} referral={referral} newsletterOption={site?.newsletterSignup ?? false} />
        <div className="flex flex-wrap justify-between gap-2 text-sm">
          <Button variant="link" className="h-auto p-0" onClick={() => switchTo("otp")}>
            <Trans>Back to sign in</Trans>
          </Button>
          <Button variant="link" className="h-auto p-0" onClick={() => switchTo("signUp")}>
            <Trans>I have an invitation</Trans>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Title className="text-h2 font-semibold">{title}</Title>
      {mode === "signUp" && waitlistMode && (
        <div className="space-y-2 rounded-lg bg-muted p-3 text-sm">
          <p>
            <Trans>Sign-ups are invitation-only right now. If you were invited, sign up with the email address the invitation was sent to.</Trans>
          </p>
          <Button variant="link" className="h-auto p-0" onClick={() => openWaitlist(null)}>
            <Trans>Join the waitlist</Trans>
          </Button>
        </div>
      )}
      {linkSent ? (
        <p className="text-sm break-words text-muted-foreground">
          <Trans>We sent a sign-in link to {email}. Check your inbox.</Trans>
        </p>
      ) : (
        <form className="space-y-3" onSubmit={submit}>
          {mode === "signUp" && (
            <Field label={t`Name`}>
              <input className={input} autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
          )}
          <Field label={t`Email`}>
            <input
              className={input}
              type="email"
              autoComplete="email"
              required
              readOnly={mode === "otp" && codeSent}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          {(mode === "signIn" || mode === "signUp") && (
            <Field label={t`Password (at least 8 characters)`}>
              <input
                className={input}
                type="password"
                autoComplete={mode === "signUp" ? "new-password" : "current-password"}
                minLength={8}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          {mode === "otp" && codeSent && (
            <>
              <p className="text-sm break-words text-muted-foreground">
                <Trans>We sent a 6-digit code to {email}. It expires in 5 minutes.</Trans>
              </p>
              <Field label={t`6-digit code`}>
                <input
                  className={`${input} tracking-[0.5em]`}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="000000"
                  pattern="\d{6}"
                  maxLength={6}
                  required
                  autoFocus
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))}
                />
              </Field>
            </>
          )}
          {captcha}
          {error && <p className="text-sm text-destructive">{error}</p>}
          <Button type="submit" size="lg" className="w-full" disabled={pending || (mode === "otp" && codeSent && otp.length !== 6)}>
            {submitLabel}
          </Button>
          {onCodeStep && (
            <div className="space-y-2 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <Button variant="link" className="h-auto p-0" onClick={() => (setCodeSent(false), setOtp(""), setError(null), setNoCode(false))}>
                  <Trans>Use a different email</Trans>
                </Button>
                <Button variant="link" className="h-auto p-0" aria-expanded={noCode} onClick={() => setNoCode((open) => !open)}>
                  <Trans>Didn't get a code?</Trans>
                </Button>
              </div>
              {noCode && (
                <div className="flex flex-wrap justify-end gap-x-4 gap-y-2">
                  <Button variant="link" className="h-auto p-0" disabled={pending} onClick={() => sendCode()}>
                    <Trans>Resend code</Trans>
                  </Button>
                  <Button variant="link" className="h-auto p-0" onClick={() => switchTo("magicLink")}>
                    {t(switchLabels.magicLink)}
                  </Button>
                </div>
              )}
            </div>
          )}
        </form>
      )}
      {!linkSent && <SocialButtons redirect={redirect} onError={setError} />}
      {waitlistMode && mode !== "signUp" && (
        <p className="text-sm text-muted-foreground">
          <Trans>New here? Sign-ups are by invitation right now.</Trans>{" "}
          <Button variant="link" className="h-auto p-0" onClick={() => openWaitlist(null)}>
            <Trans>Join the waitlist</Trans>
          </Button>
        </p>
      )}
      {!onCodeStep && (
        <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm">
          {otherWays[mode].map((m) => (
            <Button key={m} variant="link" className="h-auto p-0 whitespace-normal text-muted-foreground" onClick={() => switchTo(m)}>
              {t(switchLabels[m])}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The instance's Google / Apple buttons: shown only for providers an admin has configured. */
export function useSignInProviders() {
  return useQuery({
    queryKey: ["public", "sign-in-providers"],
    queryFn: async (): Promise<SignInProviders> => {
      const res = await fetch("/api/public/sign-in-providers");
      return res.ok ? res.json() : { google: false, apple: false, appleNative: false };
    },
    staleTime: 60_000,
  });
}

function SocialButtons({ redirect, onError }: { redirect: string; onError: (message: string | null) => void }) {
  const { t } = useLingui();
  const providers = useSignInProviders().data;
  const [pending, setPending] = useState<"google" | "apple" | null>(null);
  if (!providers?.google && !providers?.apple) return null;

  async function start(provider: "google" | "apple") {
    onError(null);
    setPending(provider);
    // Back to this page on failure (it shows ?error=), to the page asked for on success.
    let redirected = false;
    try {
      const result = await authClient.signIn.social({ provider, callbackURL: `${window.location.origin}${redirect}`, errorCallbackURL: pageWithoutError() });
      if (result.error) {
        onError(authErrorMessage(result.error, t`Couldn't sign in with that provider. Please try again.`));
      } else {
        redirected = !!result.data?.redirect;
      }
    } catch (error) {
      onError(authErrorMessage(error instanceof Error ? { message: error.message } : {}, t`Couldn't sign in with that provider. Please try again.`));
    } finally {
      if (!redirected) setPending(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 text-meta text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <Trans context="between sign-in options">or</Trans>
        <span className="h-px flex-1 bg-border" />
      </div>
      {providers.google && (
        <Button type="button" variant="outline" className="w-full gap-2" disabled={!!pending} onClick={() => start("google")}>
          <GoogleMark />
          {pending === "google" ? <Trans>Taking you to Google…</Trans> : <Trans>Sign in with Google</Trans>}
        </Button>
      )}
      {providers.apple && (
        <Button type="button" variant="outline" className="w-full gap-2" disabled={!!pending} onClick={() => start("apple")}>
          <AppleMark />
          {pending === "apple" ? <Trans>Taking you to Apple…</Trans> : <Trans>Sign in with Apple</Trans>}
        </Button>
      )}
    </div>
  );
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

function AppleMark() {
  return (
    <svg viewBox="0 0 384 512" className="size-4 fill-current" aria-hidden="true">
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zm-56.6-164.2c27.3-32.4 24.8-61.9 24-72.5-24.1 1.4-52 16.4-67.9 34.9-17.5 19.8-27.8 44.3-25.6 71.9 26.1 2 49.9-11.4 69.5-34.3z" />
    </svg>
  );
}
