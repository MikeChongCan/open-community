import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2 } from "lucide-react";
import type { ReactNode } from "react";
import { PublicShell } from "@/components/public-shell";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { publicNewsletter } from "@/lib/newsletter";

export const Route = createFileRoute("/subscribe/confirm/$token")({ component: ConfirmSubscription });

/**
 * The double opt-in link. Opening the page only reads what the link is for; the subscription is confirmed by the button,
 * so a mail scanner that opens every link cannot subscribe someone who never asked.
 */
function ConfirmSubscription() {
  const { token } = Route.useParams();
  const { t } = useLingui();
  const preview = useQuery({ queryKey: ["newsletter-confirm", token], queryFn: () => publicNewsletter.confirmPreview(token), retry: false });
  const confirm = useMutation({ mutationFn: () => publicNewsletter.confirm(token) });
  const p = preview.data;
  const status = confirm.data?.status ?? p?.status;
  return (
    <PublicShell>
      <div className="mx-auto w-full max-w-[480px] px-4 py-16 md:py-24">
        {preview.isPending ? (
          <QueryState query={preview} skeleton={<Skeleton className="h-32 rounded-xl" />} />
        ) : preview.isError ? (
          <Card title={<Trans>Couldn't open this link</Trans>}>
            <Trans>Please open it again later.</Trans>
          </Card>
        ) : !p || status === "invalid" ? (
          <Card title={<Trans>Link unavailable</Trans>}>
            <Trans>This confirmation link is not valid or has expired.</Trans>{" "}
            <Link to="/subscribe" className="text-accent-foreground hover:underline">
              <Trans>Subscribe again</Trans>
            </Link>
          </Card>
        ) : status === "confirmed" ? (
          <Card
            title={
              <span className="flex items-center gap-2">
                <CheckCircle2 className="size-6 shrink-0 text-success" aria-hidden /> <Trans>You're subscribed</Trans>
              </span>
            }
            community={p.communityName}
          >
            <Trans>Thanks for confirming. The next newsletter from {p.communityName} will arrive in your inbox.</Trans>
          </Card>
        ) : status === "unsubscribed" ? (
          <Card title={<Trans>You unsubscribed</Trans>} community={p.communityName}>
            <Trans>This address unsubscribed after the link was sent, so we did not subscribe it again.</Trans>{" "}
            <Link to="/subscribe" className="text-accent-foreground hover:underline">
              <Trans>Subscribe again</Trans>
            </Link>
          </Card>
        ) : (
          <Card title={<Trans>Confirm your subscription</Trans>} community={p.communityName}>
            <Trans>{p.email} will get the {p.communityName} newsletter.</Trans>
            <Button className="mt-4 w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
              <Trans>Confirm subscription</Trans>
            </Button>
            {confirm.isError && <span className="mt-2 block text-destructive">{t`Couldn't confirm. Please try again later.`}</span>}
          </Card>
        )}
      </div>
    </PublicShell>
  );
}

function Card({ title, community, children }: { title: ReactNode; community?: string; children: ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl border p-6">
      {community && <p className="text-sm text-muted-foreground">{community}</p>}
      <h1 className="font-heading text-title">{title}</h1>
      <div className="text-sm text-muted-foreground">{children}</div>
    </div>
  );
}
