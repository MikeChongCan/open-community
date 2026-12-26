import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { formatList } from "@terminus/client";
import { AlertTriangle } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { inputClass } from "@/components/ui/input";
import { PageSkeleton, QueryState } from "@/components/ui/states";
import { authClient, orpc } from "@/lib/api";
import { useCommerceEnabled } from "@/lib/commerce";
import { signOut } from "@/lib/sign-out";

export const Route = createFileRoute("/_app/settings/delete-account")({ component: DeleteAccount });

/**
 * Delete account: what goes and what stays, the communities that need another admin first, then a dialog where the
 * sign-in email is typed again. On success the server has ended every session; the browser forgets this one too.
 */
function DeleteAccount() {
  const check = useQuery(orpc.me.accountDeletion.queryOptions());
  const commerceEnabled = useCommerceEnabled();
  const [open, setOpen] = useState(false);
  if (!check.data) return <QueryState query={check} skeleton={<PageSkeleton />} />;
  const { email, soleAdminOf } = check.data;
  const communities = formatList(soleAdminOf.map((c) => c.name));
  return (
    <div className="space-y-6">
      <h2 className="font-sans font-semibold text-h2">
        <Trans>Delete account</Trans>
      </h2>
      <section className="space-y-2 text-sm">
        <h3 className="text-body font-semibold">
          <Trans>What is deleted</Trans>
        </h3>
        <p className="text-muted-foreground">
          <Trans>You are signed out on every device. Your sign-in methods, profile, devices and preferences in every community are removed. This can't be undone.</Trans>
        </p>
      </section>
      <section className="space-y-2 text-sm">
        <h3 className="text-body font-semibold">
          <Trans>What stays</Trans>
        </h3>
        <p className="text-muted-foreground">
          <Trans>Your posts, comments and messages stay, shown as from a deleted member. Orders are kept as the law requires, without your email.</Trans>
        </p>
      </section>
      <div role="note" className="flex gap-2 rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <p>
          <Trans>Deleting your account cancels your paid subscriptions at once. The period already paid is not refunded.</Trans>{" "}
          {commerceEnabled && (
            <Link to="/settings/purchases" className="font-medium underline">
              <Trans>Subscriptions and purchases</Trans>
            </Link>
          )}
        </p>
      </div>
      {soleAdminOf.length > 0 && (
        <p role="alert" className="rounded-xl border border-destructive/40 px-4 py-3 text-sm">
          <Trans>Make someone else an admin of {communities} before you delete your account.</Trans>
        </p>
      )}
      <Button variant="destructive" disabled={soleAdminOf.length > 0} onClick={() => setOpen(true)}>
        <Trans>Delete account</Trans>
      </Button>
      <ConfirmDialog open={open} onOpenChange={setOpen} email={email} />
    </div>
  );
}

function ConfirmDialog({ open, onOpenChange, email }: { open: boolean; onOpenChange: (open: boolean) => void; email: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const remove = useMutation(
    orpc.me.deleteAccount.mutationOptions({
      onSuccess: async () => {
        await signOut({ accountGone: true });
        queryClient.clear();
        navigate({ to: "/login" });
      },
    }),
  );
  const matches = typed.trim().toLowerCase() === email.toLowerCase();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t`Delete your account?`} description={t`This can't be undone.`}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (matches) remove.mutate({ confirmEmail: typed.trim() });
        }}
      >
        <label className="block space-y-1 text-sm">
          <span className="font-medium">
            <Trans>Type your sign-in email to confirm</Trans>
          </span>
          <input type="email" autoComplete="off" className={inputClass} placeholder={email} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </label>
        {remove.error && <p className="text-sm text-destructive">{remove.error.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            <Trans>Cancel</Trans>
          </Button>
          <Button type="submit" variant="destructive" disabled={!matches || remove.isPending}>
            <Trans>Delete account</Trans>
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
