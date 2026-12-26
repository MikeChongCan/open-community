import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { joinTarget } from "@terminus/client";
import { client } from "@/lib/api";
import { t } from "@lingui/core/macro";

export const COMMUNITY_ROLE_LABELS = {
  get admin() {
    return t`Admin`;
  },
  get moderator() {
    return t`Moderator`;
  },
  get member() {
    return t`Member`;
  },
} as const;

/**
 * Enter the community the session now works in: every cached query belonged to the previous one, so the cache is reset
 * and the app starts again from that community's home (someone awaiting approval there is sent to the pending screen).
 */
function useEnterCommunity() {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.resetQueries();
    if (router.canDismiss()) router.dismissAll();
    router.replace("/");
  };
}

export function useSwitchCommunity() {
  const enter = useEnterCommunity();
  return useMutation({
    mutationFn: async (communityId: string) => {
      await client.me.switchCommunity({ communityId });
      await enter();
    },
  });
}

/** "Join a community": an invite link or code, or a community's link or slug; the community's own join rules apply. */
export function useJoinCommunity() {
  const enter = useEnterCommunity();
  return useMutation({
    mutationFn: async (text: string) => {
      const target = joinTarget(text);
      if (!target) throw new Error(t`Enter an invite code or a community link`);
      await client.communities.join(target);
      await enter();
    },
  });
}
