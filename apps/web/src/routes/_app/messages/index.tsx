import { createFileRoute } from "@tanstack/react-router";
import { MessagesSquare } from "lucide-react";
import { EmptyState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/messages/")({
  component: () => (
    <div className="flex flex-1 items-center justify-center p-6">
      <EmptyState compact icon={MessagesSquare} title="选择一个对话" description="或者点右上角的笔，新建私信。" />
    </div>
  ),
});
