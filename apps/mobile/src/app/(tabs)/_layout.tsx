import { useLingui } from "@lingui/react/macro";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { Redirect } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";
import { authClient, orpc } from "@/lib/api";
import { badge, messagesForYou } from "@/lib/badges";
import { useChatPollInterval } from "@/lib/chat-events";
import { AppTabs } from "@/components/app-tabs";
import { Button, ErrorState, Loading, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { endSession } from "@/lib/sign-out";

/** Before the tabs can be drawn: never a blank screen. */
function Start({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={{ flex: 1, justifyContent: "center", backgroundColor: c.systemBackground }}>{children}</View>;
}

export default function TabsLayout() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  const me = useQuery({ ...orpc.me.get.queryOptions(), enabled: !!session.data, retry: false });
  const active = me.data?.status === "active";
  // Live chat events and push run in the root layout (deep links can open a screen without the tabs);
  // the polling below only fills the gaps when the stream is down.
  const poll = useChatPollInterval(10_000);
  const inbox = useQuery({ ...orpc.chat.conversations.queryOptions({ input: { filter: "all" } }), enabled: active, refetchInterval: poll });
  const counts = useQuery({ ...orpc.notifications.counts.queryOptions(), enabled: active, refetchInterval: 30_000 });
  if (!session.data) {
    const checking = { fetchStatus: onlineManager.isOnline() ? ("fetching" as const) : ("paused" as const) };
    if (session.isPending)
      return (
        <Start>
          <Loading of={checking} onRetry={() => void session.refetch()}>
            <SkeletonRows of={{ fetchStatus: "fetching" }} />
          </Loading>
        </Start>
      );
    // The check failed (no network, server down): that is not the same as being signed out.
    if (session.error)
      return (
        <Start>
          <ErrorState error={session.error} onRetry={() => void session.refetch()} />
        </Start>
      );
    return <Redirect href="/login" />;
  }
  // Not a member yet (awaiting approval) or banned: the pending screen explains.
  if (me.data?.status === "pending" || (me.error as { code?: string } | null)?.code === "BANNED") return <Redirect href="/pending" />;
  if (!me.data)
    return (
      <Start>
        {me.error ? (
          <>
            <ErrorState error={me.error} onRetry={() => void me.refetch()} />
            <Button variant="ghost" label={t`Sign out`} onPress={() => void endSession(queryClient)} />
          </>
        ) : (
          <SkeletonRows of={me} />
        )}
      </Start>
    );
  // A number means someone needs you: replies, likes and decisions (the inbox) and @mentions, not new posts.
  return <AppTabs notifications={badge(counts.data && counts.data.inbox + counts.data.mentions)} messages={badge(messagesForYou(inbox.data?.items ?? []))} />;
}
