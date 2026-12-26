import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LOCALE_NAMES, LOCALES, type Locale } from "@terminus/i18n";
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { fileSource, orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { chooseLocale, clearLocale } from "@/lib/i18n";
import { pickAndUploadImage } from "@/lib/upload";
import {
  SettingsChoice,
  SettingsForm,
  SettingsHeader,
  SettingsLink,
  SettingsMenu,
  SettingsMultiChoice,
  SettingsSection,
  SettingsText,
  SettingsTextField,
  SettingsToggle,
  SettingsValue,
} from "@/components/settings-form";
import { Button, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { zonePick } from "@/lib/zone-pick";

const ios = process.env.EXPO_OS === "ios";

const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

type MyProfile = Awaited<ReturnType<typeof import("@/lib/api").client.me.profile>>;
type FieldRow = MyProfile["fields"][number];
type Value = FieldRow["value"];
type Location = { label: string; lat?: number | null; lng?: number | null };

const isLocation = (v: Value): v is Location => !!v && typeof v === "object" && !Array.isArray(v);
const geolocation = typeof navigator !== "undefined" ? (navigator as { geolocation?: Geolocation }).geolocation : undefined;

/** One profile field as a form row of its type (text, number, link, dropdown, multi-select, location). */
function FieldInput({ row, value, onChange }: { row: FieldRow; value: Value; onChange: (v: Value) => void }) {
  const { t } = useLingui();
  const f = row.field;
  const label = `${f.label}${f.required ? " *" : ""}${f.adminOnly ? ` · ${t`Visible to admins only`}` : ""}`;
  if (!row.editable) {
    const sep = t({ message: ", ", context: "list separator", comment: "Between items of a list, e.g. the options picked in a multi-select field" });
    return <SettingsValue label={label} note={t`Filled in by an admin`} value={value === null ? "—" : isLocation(value) ? value.label : Array.isArray(value) ? value.join(sep) : String(value)} />;
  }
  if (f.type === "dropdown") {
    return <SettingsMenu label={label} options={f.options} value={typeof value === "string" ? value : null} onChange={onChange} hint={f.description} />;
  }
  if (f.type === "multi_select") {
    return <SettingsMultiChoice label={label} options={f.options} value={Array.isArray(value) ? value : []} onChange={onChange} hint={f.description} />;
  }
  if (f.type === "location") {
    const loc = isLocation(value) ? value : null;
    return (
      <>
        <SettingsTextField
          label={label}
          value={loc?.label ?? ""}
          placeholder={t`City, e.g. London`}
          onChange={(text) => onChange(text ? { label: text, lat: loc?.lat ?? null, lng: loc?.lng ?? null } : null)}
          hint={`${f.description ? `${f.description} ` : ""}${loc?.lat != null ? t`Coordinates saved. You'll appear in People nearby.` : t`Without coordinates you won't appear in People nearby.`}`}
        />
        {geolocation && (
          <SettingsLink
            label={t`Use my current location's coordinates`}
            icon="location"
            iconColor="blue"
            onPress={() =>
              geolocation.getCurrentPosition(
                (p) => onChange({ label: loc?.label || t`My location`, lat: Math.round(p.coords.latitude * 100) / 100, lng: Math.round(p.coords.longitude * 100) / 100 }),
                () => notice(t`Couldn't get your location. Allow location access and try again.`),
              )
            }
          />
        )}
      </>
    );
  }
  return (
    <SettingsTextField
      label={label}
      value={value === null || value === undefined ? "" : String(value)}
      multiline={f.type === "long_text"}
      keyboardType={f.type === "number" ? "decimal-pad" : f.type === "link" ? "url" : "default"}
      autoCapitalize={f.type === "link" ? "none" : "sentences"}
      placeholder={f.type === "link" ? "https://" : undefined}
      hint={f.description}
      onChange={(text) => onChange(text === "" ? null : f.type === "number" && !Number.isNaN(Number(text)) && !text.endsWith(".") ? Number(text) : text)}
    />
  );
}

/**
 * Edit profile: avatar (from the photo library), name, headline, bio, directory visibility, time zone, language and
 * profile fields.
 */
export default function EditProfile() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const [draft, setDraft] = useState<{ displayName: string; headline: string; bio: string; avatarUrl: string | null; showInDirectory: boolean; /** null: follow the device. */ timezone: string | null; /** null: the community default. */ language: Locale | null; values: Record<string, Value> } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const c = useColors();
  const p = profile.data;
  // The "Choose time zone" screen hands its choice back through zonePick.
  useEffect(() => {
    const take = () => {
      const zone = zonePick.get();
      if (!zone) return;
      zonePick.set(null);
      setDraft((d) => (d ? { ...d, timezone: zone } : d));
    };
    take();
    return zonePick.subscribe(take);
  }, []);
  // The form starts from the saved profile once it loads.
  if (p && !draft)
    setDraft({
      displayName: p.displayName,
      headline: p.headline ?? "",
      bio: p.bio ?? "",
      avatarUrl: p.avatarUrl,
      showInDirectory: p.showInDirectory,
      timezone: p.timezoneAuto ? null : p.timezone,
      language: p.language,
      values: Object.fromEntries(p.fields.map((r) => [r.field.id, r.value])),
    });
  const save = useMutation(
    orpc.me.updateProfile.mutationOptions({
      onSuccess: async (next, input) => {
        // The member's own language wins; "follow community" forgets this device's pick too.
        if (input.language) await chooseLocale(input.language);
        else await clearLocale(next.defaultLanguage);
        queryClient.setQueryData(orpc.me.profile.queryKey(), next);
        await queryClient.invalidateQueries({ queryKey: orpc.me.key() });
        void queryClient.invalidateQueries({ queryKey: orpc.members.key() });
        notice(t`Profile saved`);
        router.back();
      },
    }),
  );
  if (!p || !draft) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: t`Edit profile` }} />
        <SkeletonRows of={profile} />
      </View>
    );
  }
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const missing = p.fields.filter((r) => r.field.required && r.editable).filter((r) => {
    const v = draft.values[r.field.id];
    return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0) || (isLocation(v) && !v.label.trim());
  });
  const pickAvatar = async () => {
    setUploadError(null);
    setUploading(true);
    try {
      const upload = await pickAndUploadImage({ purpose: "avatar" });
      if (upload) set({ avatarUrl: upload.url });
    } catch (e) {
      setUploadError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };
  const submit = () =>
    save.mutate({
      displayName: draft.displayName.trim(),
      headline: draft.headline.trim() || null,
      bio: draft.bio.trim() || null,
      avatarUrl: draft.avatarUrl,
      showInDirectory: draft.showInDirectory,
      timezone: draft.timezone,
      language: draft.language,
      fields: p.fields.filter((r) => r.editable).map((r) => ({ fieldId: r.field.id, value: draft.values[r.field.id] ?? null })),
    });
  const canSave = !!draft.displayName.trim() && !uploading && !save.isPending;
  const zone = p.timezoneAuto && p.timezone ? p.timezone : deviceZone();
  const communityLanguage = LOCALE_NAMES[p.defaultLanguage];
  const missingList = missing.map((r) => r.field.label).join(t({ message: ", ", context: "list separator", comment: "Between items of a list, e.g. the options picked in a multi-select field" }));
  const multi = p.fields.filter((r) => r.editable && r.field.type === "multi_select");
  const rest = p.fields.filter((r) => !multi.includes(r));
  const fieldRow = (r: FieldRow) => <FieldInput key={r.field.id} row={r} value={draft.values[r.field.id] ?? null} onChange={(v) => set({ values: { ...draft.values, [r.field.id]: v } })} />;
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t`Edit profile`,
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canSave }} disabled={!canSave} onPress={submit} className="h-11 justify-center px-3">
              <Text
                className={`text-body font-semibold ${canSave ? "text-primary" : "text-muted-foreground"}`}
                style={ios ? { fontSize: 17, fontWeight: "600", color: canSave ? c.tint : c.tertiaryLabel } : undefined}
              >
                {save.isPending ? t`Saving…` : t`Save`}
              </Text>
            </Pressable>
          ),
        }}
      />
      <SettingsForm>
        <SettingsHeader>
          {ios ? (
            // iOS: the avatar centered over a capsule, as the system's contact photo editor.
            <View style={{ alignItems: "center", gap: 12, paddingVertical: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`Change avatar`}
                onPress={pickAvatar}
                style={{ width: 96, height: 96, borderRadius: 48, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}
              >
                {draft.avatarUrl ? (
                  <Image source={fileSource(draft.avatarUrl)} style={{ width: 96, height: 96 }} />
                ) : (
                  <Text style={{ fontSize: 40, fontWeight: "600", color: c.label }}>{draft.displayName.slice(0, 1)}</Text>
                )}
              </Pressable>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10 }}>
                {/* Pure-RN capsules: a SwiftUI Host inside the SwiftUI Form's RN header gets a bad proposed size. */}
                <Button small variant="secondary" icon="camera" label={uploading ? t`Uploading…` : t`Change avatar`} disabled={uploading} onPress={pickAvatar} />
                {draft.avatarUrl && <Button small variant="ghost" label={t`Remove avatar`} onPress={() => set({ avatarUrl: null })} />}
              </View>
              {uploadError && <Text style={{ fontSize: 13, color: c.systemRed, textAlign: "center" }}>{uploadError}</Text>}
            </View>
          ) : (
            <>
              <View className="flex-row items-center gap-4 py-2">
                <Pressable accessibilityRole="button" accessibilityLabel={t`Change avatar`} onPress={pickAvatar} className="size-20 items-center justify-center overflow-hidden rounded-full bg-accent">
                  {draft.avatarUrl ? <Image source={fileSource(draft.avatarUrl)} className="size-20" /> : <Text className="text-title font-semibold text-accent-foreground">{draft.displayName.slice(0, 1)}</Text>}
                </Pressable>
                <View className="flex-1 gap-1.5">
                  <Button small variant="outline" className="self-start" label={uploading ? t`Uploading…` : t`Change avatar`} disabled={uploading} onPress={pickAvatar} />
                  {draft.avatarUrl && <Button small variant="ghost" className="self-start" label={t`Remove avatar`} onPress={() => set({ avatarUrl: null })} />}
                </View>
              </View>
              {uploadError && <Text className="text-sm text-destructive">{uploadError}</Text>}
            </>
          )}
        </SettingsHeader>
        <SettingsSection footer={`@${p.handle}`}>
          <SettingsTextField label={t`Name`} value={draft.displayName} maxLength={100} onChange={(text) => set({ displayName: text })} />
          <SettingsTextField label={t`Headline`} value={draft.headline} maxLength={255} placeholder={t`e.g. Indie developer building a budgeting app`} onChange={(text) => set({ headline: text })} />
          <SettingsTextField label={t`About me`} value={draft.bio} multiline maxLength={5000} onChange={(text) => set({ bio: text })} />
        </SettingsSection>
        <SettingsSection footer={t`When off, you won't appear in the member directory, member search or the leaderboard.`}>
          <SettingsToggle label={t`Show me in the member directory`} value={draft.showInDirectory} onChange={(v) => set({ showInDirectory: v })} />
        </SettingsSection>
        <SettingsSection title={t`Time zone and language`} footer={t`Event times and reminders use this time zone. The language is what the app shows you.`}>
          <SettingsChoice
            options={[["device", t`Follow device (${zone})`], ["pick", t`Choose myself`]]}
            value={draft.timezone ? "pick" : "device"}
            onChange={(v) => set({ timezone: v === "pick" ? (p.timezone ?? deviceZone()) : null })}
          />
          {draft.timezone && (
            <SettingsLink
              label={t`Time zone`}
              icon="globe"
              iconColor="blue"
              value={draft.timezone}
              onPress={() => {
                router.push({ pathname: "/settings/timezone", params: { zone: draft.timezone! } });
              }}
            />
          )}
          <SettingsMenu
            label={t`Language`}
            options={LOCALES.map((l) => LOCALE_NAMES[l])}
            emptyLabel={t`Follow community (${communityLanguage})`}
            value={draft.language ? LOCALE_NAMES[draft.language] : null}
            onChange={(v) => set({ language: LOCALES.find((l) => LOCALE_NAMES[l] === v) ?? null })}
            hint={ios ? undefined : t`With none selected, follows the community (${communityLanguage})`}
          />
        </SettingsSection>
        {rest.length > 0 && <SettingsSection title={t`Profile`}>{rest.map(fieldRow)}</SettingsSection>}
        {multi.map((r) => (
          <SettingsSection key={r.field.id} title={`${r.field.label}${r.field.required ? " *" : ""}`} footer={r.field.description}>
            {fieldRow(r)}
          </SettingsSection>
        ))}
        {(missing.length > 0 || save.error) && (
          <SettingsSection>
            {missing.length > 0 && <SettingsText>{t`Some required fields are still empty: ${missingList}`}</SettingsText>}
            {save.error && <SettingsText danger>{save.error.message}</SettingsText>}
          </SettingsSection>
        )}
      </SettingsForm>
    </>
  );
}
