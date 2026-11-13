import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { GetStarted, IntroVideo } from "@/components/onboarding";
import { Button } from "@/components/ui/button";
import { client, orpc } from "@/lib/api";
import { RichTextEditor } from "@/components/editor";
import { docToText, textToDoc, type Doc } from "@/lib/richtext";
import { Skeleton } from "@/components/ui/states";

export const Route = createFileRoute("/_app/welcome")({ component: Welcome });

/**
 * Key moment 1 (design v0.4): the first minute after joining. A welcome, three members most like you to say
 * hello to, and a prefilled introduction for the introductions space.
 */
function Welcome() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const welcome = useQuery(orpc.onboarding.welcome.queryOptions());
  const [draft, setDraft] = useState<Doc | null>(null);
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const markSeen = seen.mutate;
  useEffect(() => markSeen({ welcomeSeen: true }), [markSeen]);

  const introduce = useMutation(
    orpc.posts.create.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        navigate({ to: "/" });
      },
    }),
  );
  const w = welcome.data;
  if (!w) return <Skeleton className="h-64 rounded-2xl" />;
  const body = draft ?? textToDoc(w.introDraft);
  const text = docToText(body);
  return (
    <div className="space-y-8">
      <header className="space-y-2">
        <h1 className="font-heading text-display">欢迎你，{me.data?.displayName}</h1>
        <p className="text-body text-muted-foreground">
          {w.memberCount.toLocaleString("zh-CN")} 位成员在{w.community.name}。{w.similar.length ? `先认识 ${w.similar.length} 位跟你最像的人。` : ""}
        </p>
      </header>

      {w.community.introVideoUrl && <IntroVideo url={w.community.introVideoUrl} title={`${w.community.name} 入门视频`} />}

      {w.similar.length > 0 && (
        <ul className="divide-y rounded-2xl border">
          {w.similar.map(({ actor, reason }) => (
            <li key={actor.id} className="flex items-center gap-3 px-4 py-3">
              <ActorAvatar actor={actor} size={40} />
              <span className="min-w-0 flex-1">
                <Link to="/members/$actorId" params={{ actorId: actor.id }} className="block font-medium hover:underline">
                  {actor.displayName}
                </Link>
                <span className="block truncate text-meta text-muted-foreground">{[actor.headline, reason].filter(Boolean).join(" · ")}</span>
              </span>
              <Wave actorId={actor.id} myName={me.data?.displayName ?? ""} />
            </li>
          ))}
        </ul>
      )}

      {w.introSpace && (
        <section className="space-y-3 rounded-2xl border p-5">
          <h2 className="text-h2 font-semibold">
            在{w.introSpace.emoji ? `${w.introSpace.emoji} ` : ""}
            {w.introSpace.name}说一句
          </h2>
          <RichTextEditor value={body} onChange={setDraft} label="自我介绍" uploads={{ image: { purpose: "post_image", spaceId: w.introSpace.id } }} contentClassName="min-h-24" />
          {introduce.error && <p className="text-sm text-destructive">{introduce.error.message}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" nativeButton={false} render={<Link to="/" />}>
              先逛逛
            </Button>
            <Button
              disabled={!text.trim() || text.includes("……") || introduce.isPending}
              onClick={() => introduce.mutate({ spaceId: w.introSpace!.id, title: `大家好，我是${me.data?.displayName ?? ""}`, body, topicIds: [] })}
            >
              发出去
            </Button>
          </div>
          {text.includes("……") && <p className="text-meta text-muted-foreground">把"……"换成你想说的话再发。</p>}
        </section>
      )}

      <GetStarted communityName={w.community.name} memberName={me.data?.displayName} defaultOpen />

      {!w.introSpace && (
        <div className="flex justify-end">
          <Button nativeButton={false} render={<Link to="/" />}>
            进入社区
          </Button>
        </div>
      )}
    </div>
  );
}

/** 👋 打招呼: opens the DM and says hello in one tap. */
function Wave({ actorId, myName }: { actorId: string; myName: string }) {
  const [done, setDone] = useState(false);
  const wave = useMutation({
    mutationFn: async () => {
      const room = await client.chat.openDm({ actorId });
      await client.chat.send({ roomId: room.id, body: textToDoc(`👋 你好！我是刚加入的${myName}，很高兴认识你。`) });
    },
    onSuccess: () => setDone(true),
  });
  if (done) return <span className="text-sm text-muted-foreground">已打招呼</span>;
  return (
    <span className="flex flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={wave.isPending} onClick={() => wave.mutate()}>
        👋 打招呼
      </Button>
      {wave.error && <span className="max-w-48 text-right text-xs text-destructive">{wave.error.message}</span>}
    </span>
  );
}
