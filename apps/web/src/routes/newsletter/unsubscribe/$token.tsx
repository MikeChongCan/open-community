import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";
import { publicNewsletter } from "@/lib/newsletter";

export const Route = createFileRoute("/newsletter/unsubscribe/$token")({ component: NewsletterUnsubscribe });

/** Leaving the mailing list from a broadcast's link: no sign-in, the link says who; one click confirms. */
function NewsletterUnsubscribe() {
  const { token } = Route.useParams();
  const { t } = useLingui();
  const preview = useQuery({ queryKey: ["newsletter-unsubscribe", token], queryFn: () => publicNewsletter.unsubscribePreview(token), retry: false });
  const confirm = useMutation({ mutationFn: () => publicNewsletter.unsubscribe(token) });
  const p = preview.data;
  const done = confirm.isSuccess || p?.status === "unsubscribed";
  return (
    <div className="mx-auto mt-24 max-w-sm space-y-4 p-6">
      {preview.isPending && <QueryState query={preview} skeleton={<Skeleton className="h-24 rounded-xl" />} />}
      {preview.isError && (
        <div className="space-y-2 rounded-xl border p-6">
          <h1 className="font-heading text-title">
            <Trans>Link unavailable</Trans>
          </h1>
          <p className="text-sm text-muted-foreground">
            <Trans>This unsubscribe link is not valid. Members can turn the newsletter off in their notification settings.</Trans>
          </p>
        </div>
      )}
      {p && (
        <div className="space-y-4 rounded-xl border p-6">
          <p className="text-sm text-muted-foreground">{p.communityName}</p>
          {done ? (
            <>
              <h1 className="font-heading text-title">
                <Trans>Unsubscribed</Trans>
              </h1>
              <p className="text-sm text-muted-foreground">
                <Trans>{p.email} will no longer get the {p.communityName} newsletter.</Trans>
              </p>
              <Link to="/subscribe" className="text-sm text-accent-foreground hover:underline">
                <Trans>Changed your mind? Subscribe again</Trans>
              </Link>
            </>
          ) : (
            <>
              <h1 className="font-heading text-title">
                <Trans>Unsubscribe from the newsletter</Trans>
              </h1>
              <p className="text-sm text-muted-foreground">
                <Trans>{p.email} will stop getting the {p.communityName} newsletter. Community notification emails are not affected.</Trans>
              </p>
              <Button className="w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
                <Trans>Confirm unsubscribe</Trans>
              </Button>
              {confirm.isError && <p className="text-sm text-destructive">{t`Couldn't unsubscribe. Please try again later.`}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
