import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

type Onboarding = Awaited<ReturnType<Client["onboarding"]["get"]>>;
type Step = Onboarding["checklist"]["items"][number];

const stepClass =
  "line-clamp-2 min-w-0 rounded-sm text-left text-sm font-medium wrap-anywhere text-accent-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/** The step's title as the way to do it: built-in kinds know their page; custom steps carry a link, or are ticked here. */
function StepLink({ step }: { step: Step }) {
  const queryClient = useQueryClient();
  const tick = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  // "Write a comment" goes to the newest post's comment box.
  const newest = useQuery({ ...orpc.feed.home.queryOptions({ input: { sort: "latest", limit: 1 } }), enabled: step.kind === "comment" });
  const { t } = useLingui();
  const link = (props: LinkProps) => (
    <Link {...props} className={cn("flex-1", stepClass)}>
      {step.title}
    </Link>
  );
  switch (step.kind) {
    case "profile":
      return link({ to: "/settings/profile" });
    case "introduce":
      return step.spaceId ? link({ to: "/spaces/$spaceId", params: { spaceId: step.spaceId } }) : link({ to: "/welcome" });
    case "join_space":
      return step.spaceId ? link({ to: "/spaces/$spaceId", params: { spaceId: step.spaceId } }) : link({ to: "/spaces" });
    case "comment": {
      const postId = newest.data?.items[0]?.id;
      return postId ? link({ to: "/posts/$postId", params: { postId }, hash: "write" }) : link({ to: "/spaces" });
    }
    case "custom":
      return (
        <>
          {step.url ? (
            <a href={step.url} target={step.url.startsWith("/") ? undefined : "_blank"} rel="noreferrer" className={cn("flex-1", stepClass)}>
              {step.title}
            </a>
          ) : (
            <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium wrap-anywhere">{step.title}</span>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={t`Mark as done`} title={t`Mark as done`} disabled={tick.isPending} onClick={() => tick.mutate({ item: { id: step.id, done: true } })}>
            <Check />
          </Button>
        </>
      );
  }
}

/**
 * The Get Started checklist as one row: how far along, the next step as a link, and close. It stays until every step is
 * done or the member closes it.
 */
export function GetStarted({ className }: { className?: string }) {
  const queryClient = useQueryClient();
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const { t } = useLingui();
  const dismiss = useMutation(
    orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }),
  );
  const checklist = onboarding.data?.checklist;
  const next = checklist?.items.find((i) => !i.done);
  if (!checklist?.visible || !next) return null;
  const total = checklist.items.length;
  const done = checklist.doneCount;
  return (
    <section aria-label={t`Onboarding`} className={cn("flex min-h-14 min-w-0 items-center gap-3 rounded-xl border bg-card py-1 pr-2 pl-4 max-lg:min-h-12 max-lg:py-0", className)}>
      <span className="flex shrink-0 flex-col gap-1">
        <span className="text-meta text-muted-foreground tabular-nums">
          <Trans>
            {done} of {total}
          </Trans>
        </span>
        <span className="h-1 w-12 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={t`Onboarding steps done`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
          <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.round((done / Math.max(1, total)) * 100)}%` }} />
        </span>
      </span>
      <StepLink step={next} />
      <Button variant="ghost" size="icon" aria-label={t`Close onboarding`} disabled={dismiss.isPending} onClick={() => dismiss.mutate({ checklistDismissed: true })}>
        <X />
      </Button>
    </section>
  );
}

/** Whether the row above has anything to show. */
export function useGetStarted() {
  const checklist = useQuery(orpc.onboarding.get.queryOptions()).data?.checklist;
  return !!checklist?.visible && checklist.items.some((i) => !i.done);
}

/** Key moment 2 (design v0.4): right after the first post, who can see it and that we will say when someone replies. */
export function FirstPostMoment() {
  const queryClient = useQueryClient();
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const [copied, setCopied] = useState(false);
  const { t } = useLingui();
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const first = onboarding.data?.firstPost;
  if (!first) return null;
  const close = () => seen.mutate({ firstPostSeen: true });
  const spaceName = first.spaceName;
  const audience = first.audience;
  const share = async () => {
    await navigator.clipboard?.writeText(`${window.location.origin}/posts/${first.postId}`).catch(() => {});
    setCopied(true);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={first.pendingReview ? t`Your first post was submitted` : t`Your first post is out`}
      description={
        first.pendingReview
          ? t`Once a moderator has looked at it, members of ${spaceName} can see it. We'll let you know as soon as someone replies.`
          : plural(audience, {
              one: `# member of ${spaceName} can see it now. We'll let you know as soon as someone replies.`,
              other: `# members of ${spaceName} can see it now. We'll let you know as soon as someone replies.`,
            })
      }
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={share}>
          {copied ? <Trans>Link copied</Trans> : <Trans>Share with friends</Trans>}
        </Button>
        <Button nativeButton={false} render={<Link to="/posts/$postId" params={{ postId: first.postId }} onClick={close} />}>
          <Trans>View post</Trans>
        </Button>
      </div>
    </Dialog>
  );
}

/** An intro video: YouTube, Vimeo and Bilibili links embed; anything else plays as a file. */
export function IntroVideo({ url, title }: { url: string; title: string }) {
  const youtube = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/);
  const vimeo = url.match(/vimeo\.com\/(\d+)/);
  const bilibili = url.match(/bilibili\.com\/video\/(BV\w+)/);
  const embed = youtube
    ? `https://www.youtube.com/embed/${youtube[1]}`
    : vimeo
      ? `https://player.vimeo.com/video/${vimeo[1]}`
      : bilibili
        ? `https://player.bilibili.com/player.html?bvid=${bilibili[1]}&autoplay=0`
        : null;
  return (
    <div className="aspect-video overflow-hidden rounded-xl border bg-muted">
      {embed ? (
        <iframe src={embed} title={title} className="size-full" allow="fullscreen; picture-in-picture" allowFullScreen />
      ) : (
        <video src={url} controls className="size-full" />
      )}
    </div>
  );
}
