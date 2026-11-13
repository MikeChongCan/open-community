import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, ExternalLink, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { contrastRatio, DEFAULT_BRAND_COLOR, HEX_COLOR, MIN_BRAND_CONTRAST, type Client } from "@terminus/client";
import { CommunityMark } from "@/components/actor";
import { JoinSettings } from "@/components/join-settings";
import { Button } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { ImageUploadField } from "@/components/uploads";
import { orpc } from "@/lib/api";
import { allTimeZones, browserTimeZone } from "@/lib/events";

export const Route = createFileRoute("/_app/admin/community")({ component: CommunitySettingsPage });

const LANGUAGES = { "zh-CN": "简体中文", en: "English" } as const;
type Settings = Awaited<ReturnType<Client["community"]["settings"]>>;

/** Admin: logo, name, address, brand colour (with a contrast check), default language, the top bar's pinned space, and how people join. */
function CommunitySettingsPage() {
  const settings = useQuery({ ...orpc.community.settings.queryOptions(), retry: false });
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">社区设置</h1>
        <p className="mt-1 text-sm text-muted-foreground">名称、Logo、品牌色和加入方式。空间与空间组在「空间与空间组」里管理。</p>
      </div>
      {settings.isPending && <Skeleton className="h-96 rounded-2xl" />}
      {settings.error && <ErrorState error={settings.error} onRetry={() => settings.refetch()} />}
      {settings.data && <SettingsForm key={settings.dataUpdatedAt} initial={settings.data} />}
      <section className="space-y-4 rounded-2xl border p-6">
        <div>
          <h2 className="text-h2 font-semibold">加入方式与入群问题</h2>
          <p className="text-sm text-muted-foreground">需审批时，申请人回答问题后进入「入群审批」队列。</p>
        </div>
        <JoinSettings />
      </section>
    </div>
  );
}

function SettingsForm({ initial }: { initial: Settings }) {
  const queryClient = useQueryClient();
  const spaces = useQuery(orpc.spaces.list.queryOptions());
  const [name, setName] = useState(initial.name);
  const [logoUrl, setLogoUrl] = useState(initial.logoUrl ?? "");
  const [brand, setBrand] = useState(initial.brandColor ?? DEFAULT_BRAND_COLOR);
  const [language, setLanguage] = useState(initial.defaultLanguage);
  const [timezone, setTimezone] = useState(initial.timezone ?? "");
  const [topBarSpaceId, setTopBarSpaceId] = useState(initial.topBarSpaceId ?? "");
  const save = useMutation(
    orpc.community.updateSettings.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: orpc.community.key() });
        toast({ message: "社区设置已保存" });
      },
    }),
  );
  const validHex = HEX_COLOR.test(brand);
  const ratio = validHex ? contrastRatio(brand, "#FFFFFF") : 0;
  const readable = ratio >= MIN_BRAND_CONTRAST;
  const isDefault = brand.toUpperCase() === DEFAULT_BRAND_COLOR;
  const address = `${window.location.origin}/about`;

  return (
    <form
      className="space-y-6 rounded-2xl border p-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          name: name.trim(),
          logoUrl: logoUrl.trim() || null,
          brandColor: isDefault ? null : brand.toUpperCase(),
          defaultLanguage: language,
          timezone: timezone || null,
          topBarSpaceId: topBarSpaceId || null,
        });
      }}
    >
      <h2 className="text-h2 font-semibold">基本信息</h2>
      <div className="flex items-start gap-4">
        <CommunityMark name={name || "?"} logoUrl={logoUrl.trim() || null} size={56} />
        <div className="grid flex-1 gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">社区名称</span>
            <input className={inputClass} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="space-y-1.5 text-sm">
            <span className="font-medium">Logo</span>
            <ImageUploadField value={logoUrl} onChange={setLogoUrl} target={{ purpose: "community_logo" }} hint="正方形，至少 128×128，最大 2 MB" />
          </div>
        </div>
      </div>
      <div className="space-y-1.5 text-sm">
        <span className="font-medium">网址</span>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-input bg-muted/50 px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-meta">{address}</span>
          <a href="/about" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-meta text-primary hover:underline">
            打开关于页 <ExternalLink className="size-3.5" />
          </a>
        </div>
        <p className="text-xs text-muted-foreground">社区地址（{initial.slug}）和自定义域名在部署设置里配置，这里修改后登录和公开链接会失效，所以不在页面上开放。</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">默认语言</span>
          <select className={`${selectClass} w-full`} value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
            {Object.entries(LANGUAGES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">新成员和邮件使用的语言，成员可以自己改。</span>
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">社区时区</span>
          <select className={`${selectClass} w-full`} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            <option value="">未设置</option>
            {allTimeZones([timezone, browserTimeZone()]).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <span className="block text-xs text-muted-foreground">活动页会同时显示「社区时间」和成员自己的时间。</span>
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">顶栏置顶空间</span>
          <select className={`${selectClass} w-full`} value={topBarSpaceId} onChange={(e) => setTopBarSpaceId(e.target.value)}>
            <option value="">不置顶</option>
            {spaces.data?.spaces
              .filter((s) => s.visibility !== "secret")
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.emoji ? `${s.emoji} ` : ""}
                  {s.name}
                </option>
              ))}
          </select>
          <span className="block text-xs text-muted-foreground">显示在顶栏「首页 / 课程 / 活动 / 成员」之后，例如「新人必读」。</span>
        </label>
      </div>

      <div className="space-y-3 border-t pt-6">
        <h2 className="text-h2 font-semibold">品牌色</h2>
        <p className="text-sm text-muted-foreground">用于按钮、链接和选中的导航。按钮上是白色文字，所以颜色要足够深（与白色对比度至少 {MIN_BRAND_CONTRAST}:1）。</p>
        <div className="flex flex-wrap items-center gap-3">
          <input type="color" aria-label="选择品牌色" className="size-10 cursor-pointer rounded-lg border border-input bg-transparent p-1" value={validHex ? brand : DEFAULT_BRAND_COLOR} onChange={(e) => setBrand(e.target.value.toUpperCase())} />
          <input className={`${inputClass} w-32 font-mono uppercase`} maxLength={7} value={brand} onChange={(e) => setBrand(e.target.value.trim())} aria-label="品牌色（#RRGGBB）" />
          {!isDefault && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setBrand(DEFAULT_BRAND_COLOR)}>
              恢复默认
            </Button>
          )}
        </div>
        <div role="status" className={`flex items-center gap-2 text-sm ${readable ? "text-success" : "text-destructive"}`}>
          {readable ? <Check className="size-4" /> : <TriangleAlert className="size-4" />}
          {!validHex ? "请输入 #RRGGBB 格式的颜色" : readable ? `对比度 ${ratio.toFixed(1)}:1，白色文字清晰可读` : `对比度只有 ${ratio.toFixed(1)}:1，白色文字看不清，请选深一些的颜色`}
        </div>
        {validHex && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl bg-sidebar p-4" aria-label="预览">
            <span className="inline-flex h-9 items-center rounded-md px-4 text-sm font-medium text-white" style={{ background: brand }}>
              发布
            </span>
            <span className="inline-flex h-9 items-center rounded-md px-3 text-sm font-semibold" style={{ background: `color-mix(in oklab, ${brand} 12%, white)`, color: `color-mix(in oklab, ${brand} 78%, black)` }}>
              # 综合讨论
            </span>
            <span className="text-sm font-medium" style={{ color: brand }}>
              一个链接
            </span>
          </div>
        )}
      </div>

      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex justify-end gap-2 border-t pt-6">
        <Button type="button" variant="ghost" nativeButton={false} render={<Link to="/admin/spaces" search={{ spaceId: undefined }} />}>
          管理空间与空间组
        </Button>
        <Button type="submit" disabled={save.isPending || !name.trim() || !validHex || !readable}>
          保存
        </Button>
      </div>
    </form>
  );
}
