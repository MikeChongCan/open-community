import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ActorAvatar } from "@/components/actor";
import { IntroVideo } from "@/components/onboarding";
import { Button } from "@/components/ui/button";
import { client, orpc } from "@/lib/api";
import { RichTextEditor } from "@/components/editor";
import { docToText, textToDoc, type Doc } from "@/lib/richtext";
import { newKey } from "@/lib/new-key";
import { introSender, introUnfinished, trailingEllipsis } from "@/lib/welcome";
import { Skeleton, QueryState } from "@/components/ui/states";
import { Plural, Trans, useLingui } from "@lingui/react/macro";

export const Route = createFileRoute("/_app/welcome")({ component: Welcome });

/**
 * Key moment 1 (design v0.4): the first minute after joining. A welcome, three members most like you to say
 * hello to, and a prefilled introduction for the introductions space.
 */
function Welcome() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const me = useQuery(orpc.me.get.queryOptions());
  const welcome = useQuery(orpc.onboarding.welcome.queryOptions());
  const [draft, setDraft] = useState<Doc | null>(null);
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const markSeen = seen.mutate;
  useEffect(() => markSeen({ welcomeSeen: true }), [markSeen]);

  const [sendIntro] = useState(() => introSender(newKey));
  const introduce = useMutation({
    mutationFn: (post: { spaceId: string; title: string; body: Doc }) => sendIntro(post, (input) => client.posts.create(input)),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      navigate({ to: "/" });
    },
  });
  const w = welcome.data;
  if (!w) return <QueryState query={welcome} skeleton={<Skeleton className="h-64 rounded-xl" />} />;
  const body = draft ?? textToDoc(w.introDraft);
  const unfinished = introUnfinished(docToText(body), w.introDraft);
  const myName = me.data?.displayName ?? "";
  const community = w.community.name;
  const count = w.memberCount;
  const similar = w.similar.length;
  const introSpaceName = w.introSpace ? `${w.introSpace.emoji ? `${w.introSpace.emoji} ` : ""}${w.introSpace.name}` : "";
  return (
    <div className="mx-auto w-full max-w-2xl space-y-8">
      <header className="space-y-2">
        <h1 className="font-sans text-display font-semibold wrap-anywhere">
          <Trans>Welcome, {myName}</Trans>
        </h1>
        <p className="text-body text-muted-foreground">
          <Trans>
            <Plural value={count} one="# member" other="# members" /> in {community}.
          </Trans>
        </p>
      </header>

      {w.community.introVideoUrl && <IntroVideo url={w.community.introVideoUrl} title={t`${community} intro video`} />}

      {w.introSpace && (
        <section className="space-y-3 rounded-xl border bg-card p-4 sm:p-5">
          <h2 className="text-h2 font-semibold wrap-anywhere">
            <Trans>Say hello in {introSpaceName}</Trans>
          </h2>
          <RichTextEditor value={body} onChange={setDraft} autoSelect={trailingEllipsis(w.introDraft)} compact label={t`Introduction`} uploads={{ image: { purpose: "post_image", spaceId: w.introSpace.id } }} contentClassName="min-h-24" />
          {introduce.error && <p className="text-sm text-destructive">{introduce.error.message}</p>}
          {unfinished && (
            <p className="text-meta text-muted-foreground">
              <Trans>Finish the sentence in your own words, then post it.</Trans>
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="ghost" nativeButton={false} render={<Link to="/" />}>
              <Trans>Look around first</Trans>
            </Button>
            <Button size="lg" disabled={unfinished || introduce.isPending} onClick={() => introduce.mutate({ spaceId: w.introSpace!.id, title: t`Hi everyone, I'm ${myName}`, body })}>
              <Trans>Post it</Trans>
            </Button>
          </div>
        </section>
      )}

      {similar > 0 && (
        <section className="space-y-2">
          <h2 className="text-h2 font-semibold">
            <Plural value={similar} one="Start by meeting the # person most like you." other="Start by meeting the # people most like you." />
          </h2>
          <ul className="divide-y rounded-xl border bg-card">
            {w.similar.map(({ actor, reason }) => (
              <li key={actor.id} className="flex items-center gap-3 px-4 py-3">
                <ActorAvatar actor={actor} size={40} showLevel={false} />
                <span className="min-w-0 flex-1">
                  <Link to="/members/$actorId" params={{ actorId: actor.id }} className="block truncate font-medium hover:underline">
                    {actor.displayName}
                  </Link>
                  <span className="line-clamp-2 text-meta text-muted-foreground wrap-anywhere">{[actor.headline, reason].filter(Boolean).join(" · ")}</span>
                </span>
                <Wave actorId={actor.id} myName={me.data?.displayName ?? ""} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {!w.introSpace && (
        <div className="flex justify-end">
          <Button size="lg" nativeButton={false} render={<Link to="/" />}>
            <Trans>Enter the community</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}

/** 👋 Say hi: opens the DM and says hello in one tap. */
function Wave({ actorId, myName }: { actorId: string; myName: string }) {
  const { t } = useLingui();
  const [done, setDone] = useState(false);
  const [clientKey] = useState(newKey);
  const wave = useMutation({
    mutationFn: async () => {
      const room = await client.chat.openDm({ actorId });
      await client.chat.send({ roomId: room.id, body: textToDoc(`👋 ${t`Hi! I'm ${myName}, I just joined. Nice to meet you.`}`), clientKey });
    },
    onSuccess: () => setDone(true),
  });
  if (done) return <span className="shrink-0 text-sm text-muted-foreground">
        <Trans>Said hi</Trans>
      </span>;
  return (
    <span className="flex shrink-0 flex-col items-end gap-1">
      <Button size="sm" variant="outline" disabled={wave.isPending} onClick={() => wave.mutate()}>
        👋 <Trans>Say hi</Trans>
      </Button>
      {wave.error && <span className="max-w-48 text-right text-meta text-destructive">{wave.error.message}</span>}
    </span>
  );
}
