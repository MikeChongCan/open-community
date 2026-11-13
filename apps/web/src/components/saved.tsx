import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bookmark, BookmarkCheck } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { toast, undoToast } from "@/components/ui/toast";
import { client, orpc } from "@/lib/api";

export type SavedKind = "post" | "comment" | "event" | "lesson";

export function useSaved(kind: SavedKind, id: string, bookmarked: boolean) {
  const queryClient = useQueryClient();
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  const refresh = () =>
    Promise.all([orpc.bookmarks, orpc.comments, orpc.events, orpc.courses, orpc.posts, orpc.feed].map((r) => queryClient.invalidateQueries({ queryKey: r.key() })));
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? client.bookmarks.save({ kind, id }) : client.bookmarks.unsave({ kind, id })),
    onMutate: (on) => setOptimistic(on),
    onSuccess: (r) => {
      if (r.bookmarked) undoToast("已收藏", () => client.bookmarks.unsave({ kind, id }).then(refresh));
      else toast({ message: "已取消收藏" });
    },
    onError: (e) => toast({ message: e.message, tone: "error" }),
    onSettled: () => refresh().finally(() => setOptimistic(null)),
  });
  const on = optimistic ?? bookmarked;
  return { on, toggle: () => toggle.mutate(!on), pending: toggle.isPending };
}

export function SaveButton({ kind, id, bookmarked }: { kind: SavedKind; id: string; bookmarked: boolean }) {
  const saved = useSaved(kind, id, bookmarked);
  return (
    <Button variant="ghost" size="icon" aria-label={saved.on ? "取消收藏" : "收藏"} aria-pressed={saved.on} disabled={saved.pending} onClick={saved.toggle}>
      {saved.on ? <BookmarkCheck className="text-primary" /> : <Bookmark />}
    </Button>
  );
}
