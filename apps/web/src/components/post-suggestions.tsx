import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";

/**
 * Pending suggestions for a post (AI topic tagging, title rewrites), on an approval card: amber is kept
 * for places where a person decides (design system §5). Accepting applies the change.
 */
export function PostSuggestions({ postId }: { postId: string }) {
  const queryClient = useQueryClient();
  const list = useQuery(orpc.posts.suggestions.queryOptions({ input: { postId, status: "pending", limit: 20 } }));
  const review = useMutation(orpc.posts.reviewSuggestion.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const items = list.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="space-y-2 rounded-2xl border border-agent-border bg-agent-surface p-4" aria-label="修改建议">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-agent">
        <Bot className="size-4" /> 修改建议（{items.length}）
      </h2>
      {items.map((sg) => (
        <div key={sg.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-background p-3 text-sm">
          <div className="min-w-0 space-y-1">
            <p>
              {sg.kind === "title" ? (
                <>
                  标题改为「<span className="font-medium">{sg.title}</span>」
                </>
              ) : (
                <>话题：{sg.topics.map((t) => t.name).join("、") || "（话题已删除）"}</>
              )}
            </p>
            <p className="text-xs text-muted-foreground">
              {sg.suggestedBy.displayName}
              {sg.suggestedBy.kind === "agent" && " · Agent"} 建议{sg.reason ? `：${sg.reason}` : ""}
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => review.mutate({ suggestionId: sg.id, decision: "dismiss" })}>
              忽略
            </Button>
            <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ suggestionId: sg.id, decision: "accept" })}>
              采纳
            </Button>
          </div>
        </div>
      ))}
      {review.error && <p className="text-sm text-destructive">{review.error.message}</p>}
    </section>
  );
}
