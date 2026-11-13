import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { Client } from "@terminus/client";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { RichTextEditor } from "@/components/editor";
import { Button } from "@/components/ui/button";
import { orpc } from "@/lib/api";
import { isEmptyDoc, textToDoc, type Doc } from "@/lib/richtext";
import { inputClass } from "@/components/ui/input";
import { ErrorState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/admin/onboarding")({ component: OnboardingAdmin });

type Settings = Awaited<ReturnType<Client["onboarding"]["settings"]>>;
type Step = Settings["checklist"][number];

const sectionClass = "space-y-4 rounded-2xl border p-6";

const KIND_LABELS: Record<Step["kind"], string> = {
  profile: "补全资料（自动）",
  introduce: "发自我介绍（自动）",
  join_space: "加入空间（自动）",
  comment: "评论别人的帖子（自动）",
  custom: "自定义（成员自己勾选）",
};

/** Admins: the welcome DM, the Get Started checklist, the About page and the sidebar links. */
function OnboardingAdmin() {
  const settings = useQuery(orpc.onboarding.settings.queryOptions());
  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-heading text-title">新人引导</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          新成员加入后的第一分钟。规则在
          <Link to="/rules" className="text-accent-foreground hover:underline">
            社区规则
          </Link>
          页编辑，公开介绍见
          <a href="/about" target="_blank" className="text-accent-foreground hover:underline">
            关于页
          </a>
          。
        </p>
      </div>
      {settings.error && <ErrorState error={settings.error} onRetry={() => settings.refetch()} />}
      {settings.data && (
        <>
          <WelcomeDm settings={settings.data} />
          <Checklist settings={settings.data} />
          <AboutSettings settings={settings.data} />
        </>
      )}
      <SidebarLinks />
    </div>
  );
}

function useSave() {
  const queryClient = useQueryClient();
  const [saved, setSaved] = useState(false);
  const save = useMutation(
    orpc.onboarding.updateSettings.mutationOptions({
      onSuccess: (data) => {
        queryClient.setQueryData(orpc.onboarding.settings.queryKey(), data);
        queryClient.invalidateQueries({ queryKey: orpc.onboarding.get.key() });
        setSaved(true);
      },
    }),
  );
  return { save, saved, reset: () => setSaved(false) };
}

function WelcomeDm({ settings }: { settings: Settings }) {
  const [dm, setDm] = useState(settings.welcomeDm);
  const { save, saved, reset } = useSave();
  useEffect(() => setDm(settings.welcomeDm), [settings.welcomeDm]);
  const update = (patch: Partial<typeof dm>) => {
    reset();
    setDm((d) => ({ ...d, ...patch }));
  };
  const preview = dm.template.replace(/\{(名字|name)\}/g, "陈雨").replace(/\{(社区名|community)\}/g, "本社区");
  return (
    <section className={sectionClass}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-h2 font-semibold">欢迎私信</h2>
          <p className="text-sm text-muted-foreground">新成员加入 1–5 分钟后自动收到。不发推送和邮件，在收件箱置顶直到读过；已经聊过的人不再发送。</p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input type="checkbox" checked={dm.enabled} onChange={(e) => update({ enabled: e.target.checked })} /> 开启
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">发送人</span>
          <select className={inputClass} value={dm.senderId ?? ""} onChange={(e) => update({ senderId: e.target.value || null })}>
            <option value="">内置引导员 Agent（默认）</option>
            {settings.senders.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
                {a.kind === "agent" ? "（Agent）" : ""}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">
            {settings.effectiveSender ? `当前由 ${settings.effectiveSender.displayName} 发送` : "没有可用的发送人，暂时不会发送"}
          </span>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-muted-foreground">延迟</span>
          <select className={inputClass} value={dm.delayMinutes} onChange={(e) => update({ delayMinutes: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5].map((m) => (
              <option key={m} value={m}>
                加入后 {m} 分钟
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">内容（可用 {"{名字}"} 和 {"{社区名}"}）</span>
        <textarea className={inputClass} rows={4} maxLength={2000} value={dm.template} onChange={(e) => update({ template: e.target.value })} />
      </label>
      <p className="rounded-[10px] bg-muted px-3 py-2 text-sm whitespace-pre-wrap">
        <span className="mr-2 text-xs text-muted-foreground">预览</span>
        {preview}
      </p>
      <SaveRow error={save.error?.message} saved={saved} busy={save.isPending} onSave={() => save.mutate({ welcomeDm: dm })} />
    </section>
  );
}

function SaveRow({ error, saved, busy, onSave }: { error?: string; saved: boolean; busy: boolean; onSave: () => void }) {
  return (
    <div className="flex items-center justify-end gap-3">
      {error && <span className="text-sm text-destructive">{error}</span>}
      {saved && !error && <span className="text-sm text-success">已保存</span>}
      <Button disabled={busy} onClick={onSave}>
        保存
      </Button>
    </div>
  );
}

function Checklist({ settings }: { settings: Settings }) {
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [enabled, setEnabled] = useState(settings.checklistEnabled);
  const [steps, setSteps] = useState<Step[]>(settings.checklist);
  const { save, saved, reset } = useSave();
  useEffect(() => {
    setEnabled(settings.checklistEnabled);
    setSteps(settings.checklist);
  }, [settings.checklistEnabled, settings.checklist]);
  const edit = (i: number, patch: Partial<Step>) => {
    reset();
    setSteps((s) => s.map((step, j) => (j === i ? { ...step, ...patch } : step)));
  };
  const move = (i: number, d: -1 | 1) => {
    reset();
    setSteps((s) => {
      const next = [...s];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  };
  const postSpaces = spaces.data?.spaces.filter((s) => s.type === "posts") ?? [];
  return (
    <section className={sectionClass}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-h2 font-semibold">新人清单</h2>
          <p className="text-sm text-muted-foreground">Feed 顶部的"继续（1/3）"卡片。自动步骤按成员的资料和动态勾选；全部完成或成员关闭后消失。</p>
        </div>
        <label className="flex shrink-0 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              reset();
              setEnabled(e.target.checked);
            }}
          />{" "}
          开启
        </label>
      </div>
      <ol className="space-y-3">
        {steps.map((step, i) => (
          <li key={step.id} className="space-y-2 rounded-xl border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <select className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm" value={step.kind} onChange={(e) => edit(i, { kind: e.target.value as Step["kind"] })}>
                {(Object.keys(KIND_LABELS) as Step["kind"][]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABELS[k]}
                  </option>
                ))}
              </select>
              <input className={`${inputClass} min-w-40 flex-1`} placeholder="标题" maxLength={100} value={step.title} onChange={(e) => edit(i, { title: e.target.value })} />
              <Button variant="ghost" size="icon" aria-label="上移" disabled={i === 0} onClick={() => move(i, -1)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" aria-label="下移" disabled={i === steps.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown />
              </Button>
              <Button variant="ghost" size="icon" aria-label="删除" onClick={() => setSteps((s) => s.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
            <input className={inputClass} placeholder="说明（可选）" maxLength={300} value={step.description ?? ""} onChange={(e) => edit(i, { description: e.target.value || null })} />
            {step.kind === "custom" && (
              <input className={inputClass} placeholder="链接（可选，https://… 或 /rules）" value={step.url ?? ""} onChange={(e) => edit(i, { url: e.target.value || null })} />
            )}
            {(step.kind === "introduce" || step.kind === "join_space") && (
              <select className={inputClass} value={step.spaceId ?? ""} onChange={(e) => edit(i, { spaceId: e.target.value || null })}>
                <option value="">{step.kind === "introduce" ? "任意空间的第一篇帖子" : "自己加入的任意空间"}</option>
                {postSpaces.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.emoji ?? "#"} {s.name}
                  </option>
                ))}
              </select>
            )}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={steps.length >= 8}
            onClick={() => setSteps((s) => [...s, { id: `new-${Date.now()}`, kind: "custom", title: "", description: null, url: null, spaceId: null }])}
          >
            <Plus /> 添加步骤
          </Button>
          <Button variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate({ checklist: null })}>
            恢复默认
          </Button>
        </div>
        <SaveRow
          error={save.error?.message}
          saved={saved}
          busy={save.isPending || steps.some((s) => !s.title.trim())}
          onSave={() =>
            save.mutate({
              checklistEnabled: enabled,
              checklist: steps.map((s) => ({ ...s, id: s.id.startsWith("new-") ? undefined : s.id })),
            })
          }
        />
      </div>
    </section>
  );
}

function AboutSettings({ settings }: { settings: Settings }) {
  // Older About texts are plain text; they open in the editor as paragraphs.
  const [about, setAbout] = useState<Doc>(() => settings.about ?? textToDoc(settings.description ?? ""));
  const [video, setVideo] = useState(settings.introVideoUrl ?? "");
  const { save, saved, reset } = useSave();
  return (
    <section className={sectionClass}>
      <div>
        <h2 className="text-h2 font-semibold">关于页</h2>
        <p className="text-sm text-muted-foreground">未登录的访客也能看到：社区介绍、入门视频、成员数、管理员和加入按钮。</p>
      </div>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">社区介绍</span>
        <RichTextEditor
          value={about}
          label="社区介绍"
          placeholder="介绍一下这个社区：大家在这里做什么、适合谁"
          onChange={(doc) => {
            reset();
            setAbout(doc);
          }}
          uploads={{ image: { purpose: "page_image" } }}
          contentClassName="min-h-28"
        />
      </div>
      <label className="block space-y-1 text-sm">
        <span className="text-muted-foreground">入门视频链接（YouTube、Vimeo、B 站或视频文件）</span>
        <input
          className={inputClass}
          placeholder="https://…"
          value={video}
          onChange={(e) => {
            reset();
            setVideo(e.target.value);
          }}
        />
      </label>
      <SaveRow
        error={save.error?.message}
        saved={saved}
        busy={save.isPending}
        onSave={() => save.mutate({ about: isEmptyDoc(about) ? null : about, introVideoUrl: video.trim() || null })}
      />
    </section>
  );
}

function SidebarLinks() {
  const queryClient = useQueryClient();
  const links = useQuery(orpc.community.links.queryOptions());
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [emoji, setEmoji] = useState("");
  const onSuccess = (data: Awaited<ReturnType<Client["community"]["links"]>>) => queryClient.setQueryData(orpc.community.links.queryKey(), data);
  const create = useMutation(
    orpc.community.createLink.mutationOptions({
      onSuccess: (data) => {
        onSuccess(data);
        setLabel("");
        setUrl("");
        setEmoji("");
      },
    }),
  );
  const update = useMutation(orpc.community.updateLink.mutationOptions({ onSuccess }));
  const remove = useMutation(orpc.community.deleteLink.mutationOptions({ onSuccess }));
  const items = links.data?.items ?? [];
  const swap = async (a: (typeof items)[number], b: (typeof items)[number]) => {
    await update.mutateAsync({ linkId: a.id, position: b.position });
    await update.mutateAsync({ linkId: b.id, position: a.position });
  };
  const error = create.error ?? update.error ?? remove.error;
  return (
    <section className={sectionClass}>
      <div>
        <h2 className="text-h2 font-semibold">侧边栏链接</h2>
        <p className="text-sm text-muted-foreground">资料、入门视频或外部网站，显示在侧边栏"社区规则"下面。</p>
      </div>
      {items.length > 0 && (
        <ul className="divide-y rounded-xl border">
          {items.map((link, i) => (
            <li key={link.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <span className="w-6 text-center">{link.emoji ?? "🔗"}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{link.label}</span>
                <span className="block truncate text-xs text-muted-foreground">{link.url}</span>
              </span>
              <Button variant="ghost" size="icon" aria-label="上移" disabled={i === 0 || update.isPending} onClick={() => swap(link, items[i - 1]!)}>
                <ArrowUp />
              </Button>
              <Button variant="ghost" size="icon" aria-label="删除" disabled={remove.isPending} onClick={() => remove.mutate({ linkId: link.id })}>
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <input className={`${inputClass} w-16`} placeholder="🎬" maxLength={16} value={emoji} onChange={(e) => setEmoji(e.target.value)} aria-label="图标" />
        <input className={`${inputClass} w-40`} placeholder="名称" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        <input className={`${inputClass} min-w-48 flex-1`} placeholder="https://… 或 /rules" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button disabled={!label.trim() || !url.trim() || create.isPending} onClick={() => create.mutate({ label, url, emoji: emoji || null })}>
          <Plus /> 添加
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error.message}</p>}
    </section>
  );
}
