import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Skeleton, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/unsubscribe/$token")({ component: Unsubscribe });

type List = "email" | "daily" | "weekly";
type Preview = { list: List; communityName: string };

/** What the link unsubscribes from: the page title. */
const TITLES: Record<List, MessageDescriptor> = {
  email: msg`Unsubscribe from all optional notification emails`,
  daily: msg`Unsubscribe from the daily unread digest`,
  weekly: msg`Unsubscribe from the weekly highlights`,
};

/** After unsubscribing: what no longer comes. */
const DONE: Record<List, MessageDescriptor> = {
  email: msg`You will no longer get optional notification emails. System emails such as moderation results and join decisions still arrive as usual.`,
  daily: msg`You will no longer get the daily unread digest. System emails such as moderation results and join decisions still arrive as usual.`,
  weekly: msg`You will no longer get the weekly highlights. System emails such as moderation results and join decisions still arrive as usual.`,
};

/** One-click unsubscribe from an email link: no sign-in, the link itself says who and which emails. */
function Unsubscribe() {
  const { token } = Route.useParams();
  const { t } = useLingui();
  const url = `/api/public/unsubscribe/${encodeURIComponent(token)}`;
  const preview = useQuery({
    queryKey: ["unsubscribe", token],
    retry: false,
    queryFn: async (): Promise<Preview> => {
      const res = await fetch(url);
      if (!res.ok) throw new Error("invalid");
      return res.json();
    },
  });
  const confirm = useMutation({
    mutationFn: async () => {
      const res = await fetch(url, { method: "POST" });
      if (!res.ok) throw new Error(t`Couldn't unsubscribe. Please try again later.`);
    },
  });
  return (
    <div className="mx-auto mt-24 max-w-sm space-y-4 p-6">
      {preview.isPending && <QueryState query={preview} skeleton={<Skeleton className="h-24 rounded-xl" />} />}
      {preview.isError && (
        <div className="space-y-2 rounded-xl border p-6">
          <h1 className="font-heading text-title">
            <Trans>Link unavailable</Trans>
          </h1>
          <p className="text-sm text-muted-foreground">
            <Trans>This unsubscribe link is not valid. You can sign in and change this in your notification settings.</Trans>
          </p>
        </div>
      )}
      {preview.data && (
        <div className="space-y-4 rounded-xl border p-6">
          <p className="text-sm text-muted-foreground">{preview.data.communityName}</p>
          {confirm.isSuccess ? (
            <>
              <h1 className="font-heading text-title">
                <Trans>Unsubscribed</Trans>
              </h1>
              <p className="text-sm text-muted-foreground">{t(DONE[preview.data.list])}</p>
              <Link to="/settings/notifications" className="text-sm text-accent-foreground hover:underline">
                <Trans>Sign in to manage notification settings</Trans>
              </Link>
            </>
          ) : (
            <>
              <h1 className="font-heading text-title">{t(TITLES[preview.data.list])}</h1>
              <Button className="w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
                <Trans>Confirm unsubscribe</Trans>
              </Button>
              {confirm.error && <p className="text-sm text-destructive">{confirm.error.message}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
