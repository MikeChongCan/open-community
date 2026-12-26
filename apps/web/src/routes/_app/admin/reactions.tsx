import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Trans, useLingui } from "@lingui/react/macro";
import { useReactionSet } from "@/components/reactions";
import { orpc } from "@/lib/api";
import { toast } from "@/components/ui/toast";

export const Route = createFileRoute("/_app/admin/reactions")({ component: ReactionsAdmin });

/**
 * Admin: which reactions members can use on posts and comments (design v0.4: like, celebrate, support, love,
 * insightful, funny). Turning one off keeps the reactions already given; chat and DMs keep every emoji.
 */
function ReactionsAdmin() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const set = useReactionSet();
  const save = useMutation(
    orpc.reactions.updateSettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.reactions.key() }), onError: (e: Error) => toast({ message: e.message, tone: "error" }) }),
  );
  const reactions = set.data?.reactions ?? [];
  const enabled = reactions.filter((r) => r.enabled).map((r) => r.key);
  const toggle = (key: (typeof enabled)[number], on: boolean) => save.mutate({ enabled: on ? [...enabled, key] : enabled.filter((k) => k !== key) });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-sans font-semibold text-title">
          <Trans>Reactions</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>
            Posts and comments use a fixed set of reactions. A reaction you turn off can't be added anymore, but existing ones stay; chat and direct messages can still use any emoji. Each member's reactions to the same content count for 1 point.
          </Trans>
        </p>
      </div>
      <section className="divide-y rounded-xl border">
        {reactions.map((r) => (
          <label key={r.key} className="flex items-center gap-3 px-5 py-3">
            <span className="text-2xl">{r.emoji}</span>
            <span className="min-w-0 flex-1 text-sm font-medium">{r.label}</span>
            <input
              type="checkbox"
              className="size-4"
              checked={r.enabled}
              disabled={save.isPending || (r.enabled && enabled.length === 1)}
              onChange={(e) => toggle(r.key, e.target.checked)}
              aria-label={r.enabled ? t`${r.label}: on` : t`${r.label}: off`}
            />
          </label>
        ))}
      </section>
      <p className="text-meta text-muted-foreground">
        <Trans>Admins and moderators can see how many people used each reaction, and who, under "View reactions" on a post or comment.</Trans>
      </p>
    </div>
  );
}
