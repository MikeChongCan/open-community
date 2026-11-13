import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useReactionSet } from "@/components/reactions";
import { orpc } from "@/lib/api";

export const Route = createFileRoute("/_app/admin/reactions")({ component: ReactionsAdmin });

/**
 * Admin: which reactions members can use on posts and comments (design v0.4: like, celebrate, support, love,
 * insightful, funny). Turning one off keeps the reactions already given; chat and DMs keep every emoji.
 */
function ReactionsAdmin() {
  const queryClient = useQueryClient();
  const set = useReactionSet();
  const save = useMutation(
    orpc.reactions.updateSettings.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.reactions.key() }), onError: (e: Error) => alert(e.message) }),
  );
  const reactions = set.data?.reactions ?? [];
  const enabled = reactions.filter((r) => r.enabled).map((r) => r.key);
  const toggle = (key: (typeof enabled)[number], on: boolean) => save.mutate({ enabled: on ? [...enabled, key] : enabled.filter((k) => k !== key) });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">回应表情</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          帖子和评论使用固定的一组回应。关掉的回应不能再添加，已有的会保留；聊天和私信仍然可以用任何表情。每位成员对同一内容的回应只计 1 分。
        </p>
      </div>
      <section className="divide-y rounded-2xl border">
        {reactions.map((r) => (
          <label key={r.key} className="flex items-center gap-3 px-5 py-3">
            <span className="text-2xl">{r.emoji}</span>
            <span className="flex-1 text-sm font-medium">{r.label}</span>
            <input
              type="checkbox"
              className="size-4"
              checked={r.enabled}
              disabled={save.isPending || (r.enabled && enabled.length === 1)}
              onChange={(e) => toggle(r.key, e.target.checked)}
              aria-label={`${r.label}：${r.enabled ? "已开启" : "已关闭"}`}
            />
          </label>
        ))}
      </section>
      <p className="text-meta text-muted-foreground">管理员和版主在帖子或评论的「查看回应」里能看到每种回应的人数和回应的人。</p>
    </div>
  );
}
