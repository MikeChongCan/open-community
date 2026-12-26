import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trans, useLingui } from "@lingui/react/macro";
import { intlTag } from "@terminus/client";
import { Bot } from "lucide-react";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { postsChanged } from "@/lib/refresh";

/**
 * Pending suggestions for a post (AI topic tagging, title rewrites), on an approval card: amber is kept
 * for places where a person decides (design system §5). Accepting applies the change.
 */
export function PostSuggestions({ postId }: { postId: string }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const list = useQuery(orpc.posts.suggestions.queryOptions({ input: { postId, status: "pending", limit: 20 } }));
  const review = useMutation(orpc.posts.reviewSuggestion.mutationOptions({ onSuccess: () => postsChanged(queryClient) }));
  const items = list.data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-agent-border bg-agent-surface p-4" aria-label={t`Suggested changes`}>
      <h2 className="flex items-center gap-2 text-sm font-semibold text-agent">
        <Bot className="size-4 shrink-0" /> <SuggestionCount count={items.length} />
      </h2>
      {items.map((sg) => (
        <div key={sg.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl bg-background p-3 text-sm">
          <div className="min-w-0 space-y-1">
            <p>
              {sg.kind === "title" ? (
                <SuggestedTitle title={sg.title} />
              ) : (
                <SuggestedTopics names={sg.topics.map((topic) => topic.name)} />
              )}
            </p>
            <p className="text-meta text-muted-foreground">
              <SuggestedBy name={sg.suggestedBy.displayName} agent={sg.suggestedBy.kind === "agent"} reason={sg.reason} />
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => review.mutate({ suggestionId: sg.id, decision: "dismiss" })}>
              <Trans>Dismiss</Trans>
            </Button>
            <Button size="sm" disabled={review.isPending} onClick={() => review.mutate({ suggestionId: sg.id, decision: "accept" })}>
              <Trans>Accept</Trans>
            </Button>
          </div>
        </div>
      ))}
      {review.error && <p className="text-sm text-destructive">{review.error.message}</p>}
    </section>
  );
}

const SuggestionCount = ({ count }: { count: number }) => <Trans>Suggested changes ({count})</Trans>;

const SuggestedTitle = ({ title }: { title: string | null }) => (
  <Trans>
    Change the title to "<span className="font-medium">{title}</span>"
  </Trans>
);

function SuggestedTopics({ names }: { names: string[] }) {
  const { t } = useLingui();
  const topics = names.length ? new Intl.ListFormat(intlTag(), { style: "short", type: "conjunction" }).format(names) : t`(topic deleted)`;
  return <Trans>Topics: {topics}</Trans>;
}

function SuggestedBy({ name, agent, reason }: { name: string; agent: boolean; reason: string | null }) {
  if (agent) return reason ? <Trans>Suggested by {name} · Agent: {reason}</Trans> : <Trans>Suggested by {name} · Agent</Trans>;
  return reason ? <Trans>Suggested by {name}: {reason}</Trans> : <Trans>Suggested by {name}</Trans>;
}
