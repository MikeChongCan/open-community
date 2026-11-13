import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/unsubscribe/$token")({ component: Unsubscribe });

type List = "email" | "daily" | "weekly";
type Preview = { list: List; communityName: string };

const WHAT: Record<List, string> = {
  email: "所有可选的通知邮件",
  daily: "每日未读汇总",
  weekly: "每周精选",
};

/** One-click unsubscribe from an email link: no sign-in, the link itself says who and which emails. */
function Unsubscribe() {
  const { token } = Route.useParams();
  const url = `/api/public/unsubscribe/${encodeURIComponent(token)}`;
  const preview = useQuery({
    queryKey: ["unsubscribe", token],
    retry: false,
    queryFn: async (): Promise<Preview> => {
      const res = await fetch(url);
      if (!res.ok) throw new Error("invalid");
      return res.json();
    },
  });
  const confirm = useMutation({
    mutationFn: async () => {
      const res = await fetch(url, { method: "POST" });
      if (!res.ok) throw new Error("退订没有成功，请稍后再试。");
    },
  });
  return (
    <div className="mx-auto mt-24 max-w-sm space-y-4 p-6">
      {preview.isPending && <Skeleton className="h-24 rounded-2xl" />}
      {preview.isError && (
        <div className="space-y-2 rounded-2xl border p-6">
          <h1 className="font-heading text-title">链接不可用</h1>
          <p className="text-sm text-muted-foreground">这个退订链接无效。可以登录后在通知设置里调整。</p>
        </div>
      )}
      {preview.data && (
        <div className="space-y-4 rounded-2xl border p-6">
          <p className="text-sm text-muted-foreground">{preview.data.communityName}</p>
          {confirm.isSuccess ? (
            <>
              <h1 className="font-heading text-title">已退订</h1>
              <p className="text-sm text-muted-foreground">
                你不会再收到{WHAT[preview.data.list]}。审核结果、入群决定等系统邮件仍会照常发送。
              </p>
              <Link to="/settings/notifications" className="text-sm text-accent-foreground hover:underline">
                登录后管理通知设置
              </Link>
            </>
          ) : (
            <>
              <h1 className="font-heading text-title">退订{WHAT[preview.data.list]}</h1>
              <Button className="w-full" disabled={confirm.isPending} onClick={() => confirm.mutate()}>
                确认退订
              </Button>
              {confirm.error && <p className="text-sm text-destructive">{confirm.error.message}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
