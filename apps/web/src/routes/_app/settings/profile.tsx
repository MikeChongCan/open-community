import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type FormEvent } from "react";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { isLocale, LOCALE_NAMES, LOCALES, negotiateLocale } from "@terminus/i18n";
import { deviceTimeZone } from "@terminus/client";
import { FieldInput, FieldValueView, inputClass, type FieldValue } from "@/components/members";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
import { ImageUploadField } from "@/components/uploads";
import { orpc } from "@/lib/api";
import { chooseLocale, switchLocale } from "@/lib/i18n";
import { allTimeZones } from "@/lib/events";
import { selectClass } from "@/components/ui/input";
import { Skeleton, QueryState } from "@/components/ui/states";

export const Route = createFileRoute("/_app/settings/profile")({ component: ProfileSettings });

/** Edit profile: name, avatar, headline, bio, the profile fields I may fill in, and "show me in the directory". */
function ProfileSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const me = useQuery(orpc.me.get.queryOptions());
  const [form, setForm] = useState({ displayName: "", avatarUrl: "", headline: "", bio: "" });
  const [values, setValues] = useState<Record<string, FieldValue | null>>({});
  const [saved, setSaved] = useState(false);
  const [zoneMode, setZoneMode] = useState<"device" | "pick">("device");
  const [zone, setZone] = useState((deviceTimeZone() ?? "UTC"));
  const [language, setLanguage] = useState<string>("");
  const p = profile.data;
  useEffect(() => {
    if (!p) return;
    setForm({ displayName: p.displayName, avatarUrl: p.avatarUrl ?? "", headline: p.headline ?? "", bio: p.bio ?? "" });
    setZoneMode(p.timezoneAuto ? "device" : "pick");
    setZone(p.timezone ?? (deviceTimeZone() ?? "UTC"));
    setLanguage(p.language ?? "");
    setValues(Object.fromEntries(p.fields.map((f) => [f.field.id, f.value])));
  }, [p]);
  const update = useMutation(
    orpc.me.updateProfile.mutationOptions({
      onSuccess: (data, input) => {
        setSaved(true);
        // Apply a language change right away: my own choice, or (back to the community default) what this browser asks for.
        if (input.language !== undefined) {
          if (input.language) void chooseLocale(input.language);
          else void switchLocale(negotiateLocale({ accept: navigator.languages, community: data.defaultLanguage }));
        }
        return queryClient.invalidateQueries();
      },
    }),
  );
  if (!p) return <QueryState query={profile} skeleton={<Skeleton className="h-48 rounded-xl" />} />;
  const currentZone = p.timezoneAuto && p.timezone ? p.timezone : (deviceTimeZone() ?? "UTC");
  const communityLanguage = LOCALE_NAMES[p.defaultLanguage];
  const missingCount = p.missingRequired.length;
  // The headline field (if the community has one) is the same as the headline input above it.
  const fields = p.fields.filter((f) => f.field.type !== "headline");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaved(false);
    update.mutate({
      displayName: form.displayName,
      avatarUrl: form.avatarUrl.trim() || null,
      headline: form.headline,
      bio: form.bio,
      timezone: zoneMode === "pick" ? zone : null,
      language: isLocale(language) ? language : null,
      fields: fields.filter((f) => f.editable).map((f) => ({ fieldId: f.field.id, value: values[f.field.id] ?? null })),
    });
  };
  const text = (key: keyof typeof form, label: string, opts: { area?: boolean; placeholder?: string } = {}) => (
    <label className="block space-y-1.5 text-sm">
      <span className="font-medium">{label}</span>
      {opts.area ? (
        <textarea className={inputClass} rows={4} maxLength={5000} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      ) : (
        <input className={inputClass} placeholder={opts.placeholder} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
      )}
      <FieldError error={update.error} name={key} />
    </label>
  );

  return (
    <div className="space-y-8">
      <div>
        {me.data && (
          <Link to="/members/$actorId" params={{ actorId: me.data.id }} className="text-sm text-muted-foreground hover:underline">
            ← <Trans>My profile page</Trans>
          </Link>
        )}
        <h1 className="mt-2 font-sans font-semibold text-title">
          <Trans>Edit profile</Trans>
        </h1>
      </div>
      {p.missingRequired.length > 0 && (
        <p className="rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm">
          <Plural value={missingCount} one="# required profile field is still empty." other="# required profile fields are still empty." />
        </p>
      )}
      <form className="space-y-5" onSubmit={submit}>
        {text("displayName", t`Name`)}
        <div className="space-y-1.5 text-sm">
          <span className="font-medium">
            <Trans>Avatar</Trans>
          </span>
          <ImageUploadField value={form.avatarUrl} onChange={(avatarUrl) => setForm({ ...form, avatarUrl })} target={{ purpose: "avatar" }} shape="circle" hint={t`JPEG, PNG, WebP or GIF, up to 5 MB. Takes effect when you save.`} />
        </div>
        {text("headline", t`Headline`)}
        {text("bio", t`Bio`, { area: true })}
        <section className="space-y-3 rounded-xl border p-4 text-sm">
          <h2 className="font-semibold">
            <Trans>Time zone and language</Trans>
          </h2>
          <fieldset className="space-y-2">
            <legend className="sr-only">
              <Trans>Time zone</Trans>
            </legend>
            <label className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <input type="radio" name="zone-mode" checked={zoneMode === "device"} onChange={() => setZoneMode("device")} />
              <Trans>Match my device</Trans>
              <span className="min-w-0 break-words text-muted-foreground">
                <Trans>(currently {currentZone})</Trans>
              </span>
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name="zone-mode" checked={zoneMode === "pick"} onChange={() => setZoneMode("pick")} />
              <Trans>Choose one</Trans>
            </label>
            {zoneMode === "pick" && (
              <select className={`${selectClass} w-full`} aria-label={t`Time zone`} value={zone} onChange={(e) => setZone(e.target.value)}>
                {allTimeZones([zone, (deviceTimeZone() ?? "UTC")]).map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </select>
            )}
            <p className="text-meta text-muted-foreground">
              <Trans>Event times and reminders are shown in this time zone.</Trans>
            </p>
          </fieldset>
          <label className="block space-y-1.5">
            <span className="font-medium">
              <Trans>Language</Trans>
            </span>
            <select className={`${selectClass} w-full`} value={language} onChange={(e) => setLanguage(e.target.value)}>
              <option value="">{t`Community default (${communityLanguage})`}</option>
              {LOCALES.map((value) => (
                <option key={value} value={value} lang={value}>
                  {LOCALE_NAMES[value]}
                </option>
              ))}
            </select>
          </label>
        </section>
        {fields.map((f) =>
          f.editable ? (
            <FieldInput key={f.field.id} field={f.field} value={values[f.field.id] ?? null} onChange={(v) => setValues({ ...values, [f.field.id]: v })} />
          ) : (
            <div key={f.field.id} className="space-y-1 text-sm">
              <span className="font-medium">{f.field.label}</span>
              <span className="ml-2 text-meta text-muted-foreground">
                <Trans>Filled in by admins</Trans>
              </span>
              <div>{f.value !== null && <FieldValueView type={f.field.type} value={f.value} />}</div>
            </div>
          ),
        )}
        {update.error && <p className="text-sm text-destructive">{update.error.message}</p>}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={update.isPending}>
            <Trans>Save</Trans>
          </Button>
          {saved && (
            <span className="text-sm text-muted-foreground">
              <Trans>Saved</Trans>
            </span>
          )}
        </div>
      </form>

      <section className="space-y-3 border-t pt-6">
        <h2 className="text-body font-semibold">
          <Trans>Privacy</Trans>
        </h2>
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={p.showInDirectory}
            disabled={update.isPending}
            onChange={(e) => update.mutate({ showInDirectory: e.target.checked })}
          />
          <span>
            <Trans>Show me in the member directory</Trans>
            <span className="block text-meta text-muted-foreground">
              <Trans>When off, you do not appear in the member directory, member search or leaderboard. Your posts and profile page stay visible.</Trans>
            </span>
          </span>
        </label>
      </section>
    </div>
  );
}
