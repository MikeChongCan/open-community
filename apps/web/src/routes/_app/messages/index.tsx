import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { MessagesSquare } from "lucide-react";
import { useEffect } from "react";
import { useLingui } from "@lingui/react/macro";
import { EmptyState } from "@/components/ui/states";
import { orpc } from "@/lib/api";
import { newestConversation } from "@/lib/chat";

export const Route = createFileRoute("/_app/messages/")({
  component: MessagesIndex,
});

/** From 768px, where the inbox and a conversation sit side by side, the newest conversation opens by itself. */
function MessagesIndex() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const list = useQuery(orpc.chat.conversations.queryOptions({ input: { filter: "all" } }));
  const newest = list.data ? newestConversation(list.data.items)?.id : undefined;
  useEffect(() => {
    // Replacing the address: Back leaves Messages instead of coming here and being sent on again.
    if (newest && window.matchMedia("(min-width: 768px)").matches) void navigate({ to: "/messages/$roomId", params: { roomId: newest }, search: { thread: undefined }, replace: true });
  }, [newest, navigate]);
  if (!list.data || newest) return null;
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <EmptyState compact icon={MessagesSquare} title={t`Select a conversation`} description={t`Or tap the pen at the top right to start a new message.`} noAction="The inbox beside it holds the New message button" />
    </div>
  );
}
