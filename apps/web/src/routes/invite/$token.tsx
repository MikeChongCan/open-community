import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { AuthForm } from "@/components/auth-form";
import { Button } from "@/components/ui/button";
import { authClient, client, setInviteCookie } from "@/lib/api";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/invite/$token")({ component: Invite });

type Preview = { valid: boolean; problem: "not_found" | "revoked" | "expired" | "used_up" | null; community: { name: string; logoUrl: string | null } | null };

const problems: Record<NonNullable<Preview["problem"]>, string> = {
  not_found: "这个邀请链接不存在，请向管理员确认。",
  revoked: "这个邀请链接已被撤销。",
  expired: "这个邀请链接已过期。",
  used_up: "这个邀请链接的使用次数已用完。",
};

/** Joining through an invite link: sign in or sign up here, then the link is accepted (no approval needed). */
function Invite() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = authClient.useSession();
  const preview = useQuery({
    queryKey: ["invite-preview", token],
    queryFn: async (): Promise<Preview> => (await fetch(`/api/public/invites/${encodeURIComponent(token)}`)).json(),
  });
  const accept = useMutation({
    mutationFn: () => client.invites.accept({ token }),
    onSuccess: async () => {
      setInviteCookie(null);
      queryClient.clear();
      navigate({ to: "/" });
    },
  });

  // The cookie lets a new account through invite-only sign-up; accepting happens once signed in.
  useEffect(() => {
    if (preview.data?.valid) setInviteCookie(token);
  }, [preview.data?.valid, token]);

  const name = preview.data?.community?.name ?? "社区";

  return (
    <div className="mx-auto mt-24 max-w-sm space-y-6 p-6">
      {preview.isPending && <Skeleton className="h-24 rounded-2xl" />}
      {preview.data && !preview.data.valid && (
        <div className="space-y-2 rounded-xl border p-6">
          <h1 className="text-title">邀请链接不可用</h1>
          <p className="text-sm text-muted-foreground">{problems[preview.data.problem ?? "not_found"]}</p>
        </div>
      )}
      {preview.data?.valid && (
        <>
          <div className="space-y-1 rounded-xl border bg-sidebar p-4">
            <p className="text-sm text-muted-foreground">你受邀加入</p>
            <p className="font-heading text-h2">{name}</p>
            <p className="text-xs text-muted-foreground">通过邀请链接加入无需审批。</p>
          </div>
          {session.isPending ? null : session.data ? (
            <div className="space-y-3">
              <p className="text-sm">已登录为 {session.data.user.email}。</p>
              {accept.error && <p className="text-sm text-destructive">{accept.error.message}</p>}
              <Button className="w-full" disabled={accept.isPending} onClick={() => accept.mutate()}>
                接受邀请并进入
              </Button>
            </div>
          ) : (
            <AuthForm onDone={() => accept.mutate()} />
          )}
          {!session.data && accept.error && <p className="text-sm text-destructive">{accept.error.message}</p>}
        </>
      )}
    </div>
  );
}
