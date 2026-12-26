import type { QueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { authClient } from "./api";
import { drafts } from "./draft-store";
import { unregisterPushToken } from "./push";

/** Forget the member on this device (sign-out, a deleted account): push token, stored session and cached data. */
export async function endSession(queryClient: QueryClient) {
  await unregisterPushToken();
  drafts.clear();
  await authClient.signOut().catch(() => {});
  // Signing out empties the session; the tabs guard then replaces itself with the login screen. Pop back to it
  // first so that is the only navigation: replacing from here as well raced it and froze the transition.
  router.dismissAll();
  queryClient.clear();
}
