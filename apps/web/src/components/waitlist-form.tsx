import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useCaptcha } from "@/components/turnstile";
import { inputClass } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { publicWaitlist, WaitlistJoinError, type WaitlistFailure, type WaitlistOutcome, type WaitlistSource } from "@/lib/waitlist";

/**
 * Joining the site waitlist: an email, an optional name and, when the deployment has a newsletter, an opt-in to it. The
 * person confirms by email. `initialOutcome` is what the no-JavaScript form's redirect reported (`?waitlist=`); `website` is a
 * honeypot people never see or fill.
 */
export function WaitlistForm({
  initialEmail = "",
  initialOutcome = null,
  referral = null,
  source,
  newsletterOption,
  className,
}: {
  initialEmail?: string;
  initialOutcome?: WaitlistOutcome | null;
  /** The referral code from a share link (`?ref=`). */
  referral?: string | null;
  source?: WaitlistSource;
  /** Whether to offer the newsletter (`newsletterSignup` from the site info). */
  newsletterOption: boolean;
  className?: string;
}) {
  const { t } = useLingui();
  const id = useId();
  const [email, setEmail] = useState(initialEmail);
  const [name, setName] = useState("");
  const [newsletter, setNewsletter] = useState(false);
  const [website, setWebsite] = useState("");
  const { captcha, captchaHeaders } = useCaptcha();
  const join = useMutation({
    mutationFn: async () => publicWaitlist.join({ email: email.trim(), name: name.trim() || undefined, newsletter: newsletterOption && newsletter, ref: referral, source, website }, await captchaHeaders()),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!join.isPending && email.trim()) join.mutate();
  };
  // Until this form is used, the outcome the page was opened with stands.
  const sent = join.isSuccess || (join.isIdle && initialOutcome === "sent");
  const reason: WaitlistFailure | null = join.error
    ? join.error instanceof WaitlistJoinError
      ? join.error.reason
      : "unavailable"
    : join.isIdle && initialOutcome && initialOutcome !== "sent"
      ? initialOutcome
      : null;
  const error =
    reason === "invalid_email"
      ? t`Enter a valid email address.`
      : reason === "rate_limited"
        ? t`Too many attempts. Please try again in a few minutes.`
        : reason === "captcha_failed"
          ? t`We couldn't check that you are human. Reload the page and try again.`
        : reason
          ? t`Couldn't join the waitlist right now. Please try again later.`
          : null;

  if (sent) {
    return (
      <p role="status" className={cn("flex items-start gap-2 text-sm font-medium", className)}>
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
        <Trans>Check your inbox to confirm your place on the waitlist.</Trans>
      </p>
    );
  }
  return (
    <form onSubmit={submit} className={cn("space-y-3", className)} noValidate>
      <div className="grid gap-2 sm:grid-cols-2">
        <label htmlFor={`${id}-email`} className="sr-only">
          <Trans>Email</Trans>
        </label>
        <input
          id={`${id}-email`}
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder={t`you@example.com`}
          className={cn(inputClass, "h-10")}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          aria-invalid={reason === "invalid_email" || undefined}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <label htmlFor={`${id}-name`} className="sr-only">
          <Trans>Name (optional)</Trans>
        </label>
        <input id={`${id}-name`} type="text" autoComplete="name" maxLength={100} placeholder={t`Name (optional)`} className={cn(inputClass, "h-10")} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div aria-hidden className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
      </div>
      {newsletterOption && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={newsletter} onChange={(e) => setNewsletter(e.target.checked)} />
          <span>
            <Trans>Also send me the newsletter</Trans>
          </span>
        </label>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {captcha}
      <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={join.isPending || !email.trim()}>
        <Trans>Join the waitlist</Trans>
      </Button>
    </form>
  );
}
