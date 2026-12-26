import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, Mail } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { useCaptcha } from "@/components/turnstile";
import { inputClass } from "@/components/ui/input";
import { publicNewsletter, SubscribeError, useNewsletterInfo } from "@/lib/newsletter";
import { cn } from "@/lib/utils";

/**
 * The public "get the newsletter" form: an email, double opt-in, no account. Renders nothing until the list's info answers,
 * so deployments without the mailing list never show it. `website` is a honeypot people never see or fill.
 */
export function NewsletterSignup({ community, className, heading = true }: { community?: string; className?: string; heading?: boolean }) {
  const info = useNewsletterInfo(community);
  if (!info.data) return null;
  return <SubscribeForm community={community} name={info.data.community.name} className={className} heading={heading} />;
}

function SubscribeForm({ community, name, className, heading }: { community?: string; name: string; className?: string; heading: boolean }) {
  const { t } = useLingui();
  const id = useId();
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const { captcha, captchaHeaders } = useCaptcha();
  const subscribe = useMutation({ mutationFn: async () => publicNewsletter.subscribe({ email: email.trim(), website, ...(community ? { community } : {}) }, await captchaHeaders()) });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!subscribe.isPending) subscribe.mutate();
  };
  const reason = subscribe.error instanceof SubscribeError ? subscribe.error.reason : subscribe.error ? "unavailable" : null;
  const error =
    reason === "invalid_email"
      ? t`Enter a valid email address.`
      : reason === "rate_limited"
        ? t`Too many attempts. Please try again in a few minutes.`
        : reason === "captcha_failed"
          ? t`We couldn't check that you are human. Reload the page and try again.`
        : reason
          ? t`Couldn't subscribe right now. Please try again later.`
          : null;
  return (
    <section className={cn("space-y-3 rounded-xl border bg-background p-5", className)} aria-labelledby={`${id}-title`}>
      {heading && (
        <div className="space-y-1">
          <h2 id={`${id}-title`} className="flex items-center gap-2 text-body font-semibold">
            <Mail className="size-4 shrink-0 text-muted-foreground" aria-hidden /> <Trans>Get the newsletter</Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>Free updates from {name} in your inbox. No account needed, unsubscribe any time.</Trans>
          </p>
        </div>
      )}
      {subscribe.isSuccess ? (
        <p role="status" className="flex items-start gap-2 text-sm font-medium">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
          <Trans>Check your inbox to confirm your subscription.</Trans>
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row" noValidate>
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
            className={cn(inputClass, "h-10 sm:flex-1")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={reason === "invalid_email" || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
          />
          <div aria-hidden className="absolute -left-[10000px] h-px w-px overflow-hidden">
            <label htmlFor={`${id}-website`}>Website</label>
            <input id={`${id}-website`} name="website" type="text" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </div>
          <Button type="submit" size="lg" disabled={subscribe.isPending || !email.trim()}>
            <Trans>Subscribe</Trans>
          </Button>
        </form>
      )}
      {captcha}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
