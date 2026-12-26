import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Check, ExternalLink, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { LOCALE_NAMES, LOCALES } from "@terminus/i18n";
import { brandContrast, DEFAULT_BRAND_COLOR, HEX_COLOR, MIN_BRAND_CONTRAST, type Client, deviceTimeZone } from "@terminus/client";
import { CommunityMark } from "@/components/actor";
import { JoinSettings } from "@/components/join-settings";
import { Button, buttonVariants } from "@/components/ui/button";
import { inputClass, selectClass } from "@/components/ui/input";
import { Skeleton, QueryState } from "@/components/ui/states";
import { toast } from "@/components/ui/toast";
import { ImageUploadField } from "@/components/uploads";
import { orpc } from "@/lib/api";
import { allTimeZones } from "@/lib/events";
import { brandVars } from "@/lib/theme";

export const Route = createFileRoute("/_app/admin/community")({ component: CommunitySettingsPage });

type Settings = Awaited<ReturnType<Client["community"]["settings"]>>;

/** Admin: logo, name, address, brand colour (with a contrast check), default language, the top bar's pinned space, and how people join. */
function CommunitySettingsPage() {
  const settings = useQuery({ ...orpc.community.settings.queryOptions(), retry: false });
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-title">
          <Trans>Community settings</Trans>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>Name, logo, brand color and how people join. Manage spaces and space groups under "Spaces and space groups".</Trans>
        </p>
      </div>
      {!settings.data && <QueryState query={settings} skeleton={<Skeleton className="h-96 rounded-xl" />} />}
      {settings.data && <SettingsForm key={settings.dataUpdatedAt} initial={settings.data} />}
      <section className="space-y-4 rounded-xl border p-6">
        <div>
          <h2 className="text-h2 font-semibold">
            <Trans>How people join and join questions</Trans>
          </h2>
          <p className="text-sm text-muted-foreground">
            <Trans>When approval is required, applicants answer the questions and then wait in the "Join requests" queue.</Trans>
          </p>
        </div>
        <JoinSettings />
      </section>
    </div>
  );
}

function SettingsForm({ initial }: { initial: Settings }) {
  const { t } = useLingui();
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
        toast({ message: t`Community settings saved` });
      },
    }),
  );
  const validHex = HEX_COLOR.test(brand);
  const ratio = validHex ? brandContrast(brand) : 0;
  const readable = ratio >= MIN_BRAND_CONTRAST;
  // Only a new colour is checked: one saved under an older rule stays, and is darkened wherever it would not read.
  const brandChanged = brand.toUpperCase() !== (initial.brandColor ?? DEFAULT_BRAND_COLOR).toUpperCase();
  const isDefault = brand.toUpperCase() === DEFAULT_BRAND_COLOR;
  const address = `${window.location.origin}/about`;
  const slug = initial.slug;
  const ratioText = ratio.toFixed(1);

  return (
    <form
      className="space-y-6 rounded-xl border p-6"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({
          name: name.trim(),
          logoUrl: logoUrl.trim() || null,
          brandColor: !brandChanged ? undefined : isDefault ? null : brand.toUpperCase(),
          defaultLanguage: language,
          timezone: timezone || null,
          topBarSpaceId: topBarSpaceId || null,
        });
      }}
    >
      <h2 className="text-h2 font-semibold">
        <Trans>Basics</Trans>
      </h2>
      <div className="flex flex-col items-start gap-4 sm:flex-row">
        <CommunityMark name={name || "?"} logoUrl={logoUrl.trim() || null} size={56} />
        <div className="grid w-full min-w-0 flex-1 gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-sm">
            <span className="font-medium">
              <Trans>Community name</Trans>
            </span>
            <input className={inputClass} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="space-y-1.5 text-sm">
            <span className="font-medium">
              <Trans>Logo</Trans>
            </span>
            <ImageUploadField value={logoUrl} onChange={setLogoUrl} target={{ purpose: "community_logo" }} hint={t`Square, at least 128×128, up to 2 MB`} />
          </div>
        </div>
      </div>
      <div className="space-y-1.5 text-sm">
        <span className="font-medium">
          <Trans>Address</Trans>
        </span>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-input bg-muted/50 px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-meta">{address}</span>
          <a href="/about" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-meta text-primary hover:underline">
            <Trans>Open the about page</Trans> <ExternalLink className="size-3.5 shrink-0" />
          </a>
        </div>
        <p className="text-meta text-muted-foreground">
          <Trans>The community address ({slug}) and custom domain are set in the deployment settings. Changing them would break sign-in and public links, so they can't be edited here.</Trans>
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">
            <Trans>Default language</Trans>
          </span>
          <select className={`${selectClass} w-full`} value={language} onChange={(e) => setLanguage(e.target.value as typeof language)}>
            {LOCALES.map((value) => (
              <option key={value} value={value}>
                {LOCALE_NAMES[value]}
              </option>
            ))}
          </select>
          <span className="block text-meta text-muted-foreground">
            <Trans>The language for new members and emails. Members can change their own.</Trans>
          </span>
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">
            <Trans>Community time zone</Trans>
          </span>
          <select className={`${selectClass} w-full`} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            <option value="">{t`Not set`}</option>
            {allTimeZones([timezone, (deviceTimeZone() ?? "UTC")]).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
          <span className="block text-meta text-muted-foreground">
            <Trans>Event pages show both the community time and each member's own time.</Trans>
          </span>
        </label>
        <label className="space-y-1.5 text-sm">
          <span className="font-medium">
            <Trans>Space pinned to the top bar</Trans>
          </span>
          <select className={`${selectClass} w-full`} value={topBarSpaceId} onChange={(e) => setTopBarSpaceId(e.target.value)}>
            <option value="">{t`None`}</option>
            {spaces.data?.spaces
              .filter((s) => s.visibility !== "secret")
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.emoji ? `${s.emoji} ` : ""}
                  {s.name}
                </option>
              ))}
          </select>
          <span className="block text-meta text-muted-foreground">
            <Trans>Shown in the top bar after Home / Courses / Events / Members, for example "Start here".</Trans>
          </span>
        </label>
      </div>

      <div className="space-y-3 border-t pt-6">
        <h2 className="text-h2 font-semibold">
          <Trans>Brand color</Trans>
        </h2>
        <p className="text-sm text-muted-foreground">
          <Trans>Used for buttons, links and the selected navigation item. It is read as text on the page and behind white button text, so it must be dark enough (a contrast ratio of at least {MIN_BRAND_CONTRAST}:1).</Trans>
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <input type="color" aria-label={t`Pick a brand color`} className="size-10 cursor-pointer rounded-lg border border-input bg-transparent p-1" value={validHex ? brand : DEFAULT_BRAND_COLOR} onChange={(e) => setBrand(e.target.value.toUpperCase())} />
          <input className={`${inputClass} w-32 font-mono uppercase`} maxLength={7} value={brand} onChange={(e) => setBrand(e.target.value.trim())} aria-label={t`Brand color (#RRGGBB)`} />
          {!isDefault && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setBrand(DEFAULT_BRAND_COLOR)}>
              <Trans>Restore default</Trans>
            </Button>
          )}
        </div>
        <div role="status" className={`flex items-center gap-2 text-sm ${readable ? "text-success" : brandChanged ? "text-destructive" : "text-muted-foreground"}`}>
          {readable ? <Check className="size-4 shrink-0" /> : <TriangleAlert className="size-4 shrink-0" />}
          <span className="min-w-0">
            {!validHex
              ? t`Enter a color in #RRGGBB format`
              : readable
                ? t`Contrast ${ratioText}:1, easy to read`
                : brandChanged
                  ? t`Contrast is only ${ratioText}:1, hard to read. Pick a darker color.`
                  : t`Contrast is only ${ratioText}:1, so this color is shown darker than saved. The preview shows how it looks.`}
          </span>
        </div>
        {validHex && (
          <div data-brand="" style={brandVars(brand)} className="flex flex-wrap items-center gap-3 rounded-xl bg-sidebar p-4" role="group" aria-label={t`Preview`}>
            <span className={buttonVariants()}>
              <Trans context="verb">Post</Trans>
            </span>
            <span className="inline-flex h-9 items-center rounded-md bg-accent px-3 text-sm font-semibold text-accent-foreground">
              # <Trans>General</Trans>
            </span>
            <span className="text-sm font-medium text-primary">
              <Trans>A link</Trans>
            </span>
          </div>
        )}
      </div>

      {save.error && <p className="text-sm text-destructive">{save.error.message}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-6">
        <Button type="button" variant="ghost" nativeButton={false} render={<Link to="/admin/spaces" search={{ spaceId: undefined }} />}>
          <Trans>Manage spaces and space groups</Trans>
        </Button>
        <Button type="submit" disabled={save.isPending || !name.trim() || (brandChanged && !readable)}>
          <Trans>Save</Trans>
        </Button>
      </div>
    </form>
  );
}
