import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { joinTarget } from "@terminus/client";
import { client } from "@/lib/api";

export const COMMUNITY_ROLE_LABELS = { admin: "管理员", moderator: "版主", member: "成员" } as const;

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

/** "加入社区": an invite link or code, or a community's link or slug; the community's own join rules apply. */
export function useJoinCommunity() {
  const enter = useEnterCommunity();
  return useMutation({
    mutationFn: async (text: string) => {
      const target = joinTarget(text);
      if (!target) throw new Error("请输入邀请码，或社区的链接");
      await client.communities.join(target);
      await enter();
    },
  });
}
