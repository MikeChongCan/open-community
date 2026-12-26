import { t } from "@lingui/core/macro";
import { toast } from "@/components/ui/toast";
import { endServerSession } from "@/lib/api";
import { forgetDrafts } from "@/lib/post-draft";

/**
 * The one way the web app signs out: the server first, then every draft on this device, which may fail or be slow and
 * still keeps nobody here (what it did not remove is removed at the next start; where that cannot be noted either, the
 * member is told). False, having said so, when the server did not end the session: the member is still signed
 * in and nothing is removed. `accountGone` (the account was just deleted) goes on either way.
 */
export async function signOut({ accountGone = false } = {}) {
  const failed = await endServerSession().then(
    (reply) => !!reply.error,
    () => true,
  );
  if (failed && !accountGone) {
    toast({ message: t`You're still signed in: signing out didn't work. Check your connection and try again.`, tone: "error", duration: 8000 });
    return false;
  }
  if (!(await forgetDrafts().catch(() => false))) {
    toast({ message: t`You're signed out, but drafts may still be on this device. Clear this site's data before someone else uses it.`, tone: "error", duration: 20_000 });
  }
  return true;
}
