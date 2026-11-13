import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { IntroVideo } from "@/components/onboarding";
import { RichText } from "@/components/rich-text";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/api";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/about")({ component: About });

type AboutData = {
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  about: { type: "doc"; content?: unknown[] } | null;
  introVideoUrl: string | null;
  joinPolicy: "open" | "approval" | "invite";
  memberCount: number;
  admins: { displayName: string; handle: string; avatarUrl: string | null; headline: string | null }[];
};

/** The public About page: what visitors see before joining (no sign-in needed). */
function About() {
  const session = authClient.useSession();
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<AboutData> => {
      const res = await fetch("/api/public/about");
      if (!res.ok) throw new Error("社区不存在");
      return res.json();
    },
  });
  if (about.isError) return <p className="mx-auto mt-24 max-w-xl p-6 text-sm text-muted-foreground">没有找到这个社区。</p>;
  const a = about.data;
  return (
    <div className="mx-auto max-w-[680px] space-y-8 px-4 py-12 md:py-20">
      {!a ? (
        <Skeleton className="h-64 rounded-2xl" />
      ) : (
        <>
          <header className="flex items-center gap-4">
            {a.logoUrl ? (
              <img src={a.logoUrl} alt="" className="size-14 rounded-2xl object-cover" />
            ) : (
              <span className="flex size-14 items-center justify-center rounded-2xl bg-accent text-title font-semibold text-accent-foreground">{a.name.slice(0, 1)}</span>
            )}
            <div>
              <h1 className="font-heading text-display">{a.name}</h1>
              <p className="text-meta text-muted-foreground">
                {a.memberCount.toLocaleString("zh-CN")} 位成员 · {a.joinPolicy === "open" ? "公开加入" : a.joinPolicy === "approval" ? "需审批" : "仅限邀请"}
              </p>
            </div>
          </header>

          {a.introVideoUrl && <IntroVideo url={a.introVideoUrl} title={`${a.name} 介绍视频`} />}

          {a.about ? <RichText doc={a.about} /> : a.description && <p className="text-body whitespace-pre-wrap">{a.description}</p>}

          <JoinAction policy={a.joinPolicy} signedIn={!!session.data} />

          {a.admins.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-h2 font-semibold">管理员</h2>
              <ul className="space-y-3">
                {a.admins.map((admin) => (
                  <li key={admin.handle} className="flex items-center gap-3">
                    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-accent font-semibold text-accent-foreground">
                      {admin.avatarUrl ? <img src={admin.avatarUrl} alt="" className="size-full object-cover" /> : admin.displayName.slice(0, 1)}
                    </span>
                    <span>
                      <span className="block font-medium">{admin.displayName}</span>
                      {admin.headline && <span className="block text-meta text-muted-foreground">{admin.headline}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** Follows the join policy: open → sign up, approval → apply, invite → "仅限邀请". */
function JoinAction({ policy, signedIn }: { policy: AboutData["joinPolicy"]; signedIn: boolean }) {
  if (signedIn) {
    return (
      <Button size="lg" nativeButton={false} render={<Link to="/" />}>
        进入社区
      </Button>
    );
  }
  if (policy === "invite") {
    return (
      <div className="space-y-2 rounded-2xl border p-5">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" disabled>
            <Lock /> 仅限邀请
          </Button>
          <span className="text-sm text-muted-foreground">这个社区只能通过邀请链接加入，请向管理员索取。</span>
        </div>
        <Link to="/login" search={{ mode: "signIn", email: undefined }} className="text-sm text-accent-foreground hover:underline">
          已是成员？登录
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="lg" nativeButton={false} render={<Link to="/login" search={{ mode: "signUp", email: undefined }} />}>
        {policy === "open" ? "加入社区" : "申请加入"}
      </Button>
      {policy === "approval" && <span className="text-sm text-muted-foreground">注册后回答几个问题，管理员通过后即可加入。</span>}
      <Link to="/login" search={{ mode: "signIn", email: undefined }} className="text-sm text-accent-foreground hover:underline">
        已是成员？登录
      </Link>
    </div>
  );
}
