import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { Check, Circle, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { orpc } from "@/lib/api";
import { cn } from "@/lib/utils";

type Onboarding = Awaited<ReturnType<Client["onboarding"]["get"]>>;
type Step = Onboarding["checklist"]["items"][number];

/** Where a step's button goes: built-in kinds know their page; custom steps carry a link. */
function StepAction({ step }: { step: Step }) {
  const queryClient = useQueryClient();
  const tick = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  if (step.done && step.kind !== "custom") return null;
  const cls = "text-sm font-medium text-accent-foreground hover:underline";
  switch (step.kind) {
    case "profile":
      return (
        <Link to="/settings/profile" className={cls}>
          去填写
        </Link>
      );
    case "introduce":
      return step.spaceId ? (
        <Link to="/spaces/$spaceId" params={{ spaceId: step.spaceId }} className={cls}>
          去发帖
        </Link>
      ) : (
        <Link to="/welcome" className={cls}>
          去打招呼
        </Link>
      );
    case "join_space":
      return step.spaceId ? (
        <Link to="/spaces/$spaceId" params={{ spaceId: step.spaceId }} className={cls}>
          去看看
        </Link>
      ) : (
        <Link to="/spaces" className={cls}>
          浏览空间
        </Link>
      );
    case "comment":
      return (
        <Link to="/" className={cls}>
          去逛逛
        </Link>
      );
    case "custom":
      return (
        <span className="flex items-center gap-3">
          {step.url && !step.done && (
            <a href={step.url} target={step.url.startsWith("/") ? undefined : "_blank"} rel="noreferrer" className={cls}>
              打开
            </a>
          )}
          <button type="button" className="text-sm text-muted-foreground hover:underline" disabled={tick.isPending} onClick={() => tick.mutate({ item: { id: step.id, done: !step.done } })}>
            {step.done ? "标为未完成" : "标为完成"}
          </button>
        </span>
      );
  }
}

/**
 * The Get Started checklist (design v0.4 feed: "继续（1/3）"). A card with progress; "继续" opens the steps.
 * It stays until every step is done or the member closes it.
 */
export function GetStarted({ communityName, memberName, defaultOpen = false }: { communityName?: string; memberName?: string; defaultOpen?: boolean }) {
  const queryClient = useQueryClient();
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const [open, setOpen] = useState(defaultOpen);
  const dismiss = useMutation(
    orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }),
  );
  const checklist = onboarding.data?.checklist;
  if (!checklist?.visible) return null;
  const total = checklist.items.length;
  const next = checklist.items.find((i) => !i.done);
  const summary = checklist.items.map((i) => i.title).join("、");
  return (
    <section aria-label="新人引导" className="space-y-4 rounded-2xl border border-accent bg-accent/40 px-[22px] py-5">
      <div className="flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-[1_1_300px] space-y-1.5">
          <div className="font-heading text-h2">
            欢迎加入{communityName ?? "社区"}
            {memberName ? `，${memberName}` : ""}
          </div>
          <div className="text-sm leading-[22px] text-muted-foreground">
            完成 {total} 步，认识大家：{summary}。
          </div>
          <div className="h-1.5 max-w-80 rounded-full bg-accent" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={checklist.doneCount}>
            <div className="h-1.5 rounded-full bg-primary" style={{ width: `${Math.round((checklist.doneCount / Math.max(1, total)) * 100)}%` }} />
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "收起" : `继续（${checklist.doneCount}/${total}）`}
          </Button>
          <Button variant="ghost" size="icon" aria-label="关闭新人引导" disabled={dismiss.isPending} onClick={() => dismiss.mutate({ checklistDismissed: true })}>
            <X />
          </Button>
        </div>
      </div>
      {open && (
        <ol className="space-y-2">
          {checklist.items.map((step) => (
            <li key={step.id} className={cn("flex items-center gap-3 rounded-xl bg-background px-4 py-3", step.id === next?.id && "ring-1 ring-primary/40")}>
              {step.done ? <Check className="size-5 shrink-0 text-success" aria-label="已完成" /> : <Circle className="size-5 shrink-0 text-muted-foreground" aria-label="未完成" />}
              <span className="min-w-0 flex-1">
                <span className={cn("block text-body font-medium", step.done && "text-muted-foreground line-through")}>{step.title}</span>
                {step.description && !step.done && <span className="block text-meta text-muted-foreground">{step.description}</span>}
              </span>
              <StepAction step={step} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Key moment 2 (design v0.4): right after the first post, who can see it and that we will say when someone replies. */
export function FirstPostMoment() {
  const queryClient = useQueryClient();
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const [copied, setCopied] = useState(false);
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const first = onboarding.data?.firstPost;
  if (!first) return null;
  const close = () => seen.mutate({ firstPostSeen: true });
  const share = async () => {
    await navigator.clipboard?.writeText(`${window.location.origin}/posts/${first.postId}`).catch(() => {});
    setCopied(true);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      title={first.pendingReview ? "你的第一篇帖子已提交" : "你的第一篇帖子发出去了"}
      description={
        first.pendingReview
          ? `版主看过之后，${first.spaceName}的成员就能看到它。有人回复时，我们第一时间告诉你。`
          : `${first.spaceName}的 ${first.audience.toLocaleString("zh-CN")} 位成员现在能看到它。有人回复时，我们第一时间告诉你。`
      }
    >
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={share}>
          {copied ? "链接已复制" : "分享给朋友"}
        </Button>
        <Button nativeButton={false} render={<Link to="/posts/$postId" params={{ postId: first.postId }} onClick={close} />}>
          看看帖子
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
    <div className="aspect-video overflow-hidden rounded-2xl border bg-muted">
      {embed ? (
        <iframe src={embed} title={title} className="size-full" allow="fullscreen; picture-in-picture" allowFullScreen />
      ) : (
        <video src={url} controls className="size-full" />
      )}
    </div>
  );
}
