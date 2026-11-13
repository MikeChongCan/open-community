import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { fileSource, orpc } from "@/lib/api";
import { notice } from "@/lib/confirm";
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

const LANGUAGES = { "zh-CN": "简体中文", en: "English" } as const;
type Language = keyof typeof LANGUAGES;
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

type MyProfile = Awaited<ReturnType<typeof import("@/lib/api").client.me.profile>>;
type FieldRow = MyProfile["fields"][number];
type Value = FieldRow["value"];
type Location = { label: string; lat?: number | null; lng?: number | null };

const isLocation = (v: Value): v is Location => !!v && typeof v === "object" && !Array.isArray(v);
const geolocation = typeof navigator !== "undefined" ? (navigator as { geolocation?: Geolocation }).geolocation : undefined;

/** One profile field as a form row of its type (text, number, link, dropdown, multi-select, location). */
function FieldInput({ row, value, onChange }: { row: FieldRow; value: Value; onChange: (v: Value) => void }) {
  const f = row.field;
  const label = `${f.label}${f.required ? " *" : ""}${f.adminOnly ? " · 仅管理员可见" : ""}`;
  if (!row.editable) {
    return <SettingsValue label={label} note="由管理员填写" value={value === null ? "—" : isLocation(value) ? value.label : Array.isArray(value) ? value.join("、") : String(value)} />;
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
          placeholder="城市，例如：上海"
          onChange={(t) => onChange(t ? { label: t, lat: loc?.lat ?? null, lng: loc?.lng ?? null } : null)}
          hint={`${f.description ? `${f.description} ` : ""}${loc?.lat != null ? "已记录坐标，会出现在「附近的人」里。" : "没有坐标时不会出现在「附近的人」里。"}`}
        />
        {geolocation && (
          <SettingsLink
            label="用当前位置的坐标"
            icon="location"
            iconColor="blue"
            onPress={() =>
              geolocation.getCurrentPosition(
                (p) => onChange({ label: loc?.label || "我的位置", lat: Math.round(p.coords.latitude * 100) / 100, lng: Math.round(p.coords.longitude * 100) / 100 }),
                () => notice("没有拿到位置。请允许定位后再试。"),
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
      onChange={(t) => onChange(t === "" ? null : f.type === "number" && !Number.isNaN(Number(t)) && !t.endsWith(".") ? Number(t) : t)}
    />
  );
}

/** 编辑资料: avatar (from the photo library), name, headline, bio, directory visibility and profile fields. */
export default function EditProfile() {
  const queryClient = useQueryClient();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const [draft, setDraft] = useState<{ displayName: string; headline: string; bio: string; avatarUrl: string | null; showInDirectory: boolean; /** null: follow the device. */ timezone: string | null; /** null: the community default. */ language: Language | null; values: Record<string, Value> } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const c = useColors();
  const p = profile.data;
  // The 选择时区 screen hands its choice back through zonePick.
  const pickedZone = useSyncExternalStore(zonePick.subscribe, zonePick.get);
  useEffect(() => {
    if (pickedZone) {
      setDraft((d) => (d ? { ...d, timezone: pickedZone } : d));
      zonePick.set(null);
    }
  }, [pickedZone]);
  useEffect(() => {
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
  }, [p, draft]);
  const save = useMutation(
    orpc.me.updateProfile.mutationOptions({
      onSuccess: async (next) => {
        queryClient.setQueryData(orpc.me.profile.queryKey(), next);
        await queryClient.invalidateQueries({ queryKey: orpc.me.key() });
        void queryClient.invalidateQueries({ queryKey: orpc.members.key() });
        notice("资料已保存");
        router.back();
      },
    }),
  );
  if (!p || !draft) {
    return (
      <View className="flex-1 bg-background" style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}>
        <Stack.Screen options={{ headerShown: true, title: "编辑资料" }} />
        <SkeletonRows />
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
  const multi = p.fields.filter((r) => r.editable && r.field.type === "multi_select");
  const rest = p.fields.filter((r) => !multi.includes(r));
  const fieldRow = (r: FieldRow) => <FieldInput key={r.field.id} row={r} value={draft.values[r.field.id] ?? null} onChange={(v) => set({ values: { ...draft.values, [r.field.id]: v } })} />;
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "编辑资料",
          headerRight: () => (
            <Pressable accessibilityRole="button" accessibilityState={{ disabled: !canSave }} disabled={!canSave} onPress={submit} className="h-9 justify-center px-3">
              <Text
                className={`text-body font-semibold ${canSave ? "text-primary" : "text-muted-foreground"}`}
                style={ios ? { fontSize: 17, fontWeight: "600", color: canSave ? c.tint : c.tertiaryLabel } : undefined}
              >
                {save.isPending ? "保存中…" : "保存"}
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
                accessibilityLabel="更换头像"
                onPress={pickAvatar}
                style={{ width: 96, height: 96, borderRadius: 48, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}
              >
                {draft.avatarUrl ? (
                  <Image source={fileSource(draft.avatarUrl)} style={{ width: 96, height: 96 }} />
                ) : (
                  <Text style={{ fontSize: 40, fontWeight: "600", color: c.label }}>{draft.displayName.slice(0, 1)}</Text>
                )}
              </Pressable>
              <View style={{ flexDirection: "row", gap: 10 }}>
                {/* Pure-RN capsules: a SwiftUI Host inside the SwiftUI Form's RN header gets a bad proposed size. */}
                <Button small variant="secondary" icon="camera" label={uploading ? "上传中…" : "更换头像"} disabled={uploading} onPress={pickAvatar} />
                {draft.avatarUrl && <Button small variant="ghost" label="移除头像" onPress={() => set({ avatarUrl: null })} />}
              </View>
              {uploadError && <Text style={{ fontSize: 13, color: c.systemRed, textAlign: "center" }}>{uploadError}</Text>}
            </View>
          ) : (
            <>
              <View className="flex-row items-center gap-4 py-2">
                <Pressable accessibilityRole="button" accessibilityLabel="更换头像" onPress={pickAvatar} className="size-20 items-center justify-center overflow-hidden rounded-full bg-accent">
                  {draft.avatarUrl ? <Image source={fileSource(draft.avatarUrl)} className="size-20" /> : <Text className="text-title font-semibold text-accent-foreground">{draft.displayName.slice(0, 1)}</Text>}
                </Pressable>
                <View className="flex-1 gap-1.5">
                  <Button small variant="outline" className="self-start" label={uploading ? "上传中…" : "更换头像"} disabled={uploading} onPress={pickAvatar} />
                  {draft.avatarUrl && <Button small variant="ghost" className="self-start" label="移除头像" onPress={() => set({ avatarUrl: null })} />}
                </View>
              </View>
              {uploadError && <Text className="text-sm text-destructive">{uploadError}</Text>}
            </>
          )}
        </SettingsHeader>
        <SettingsSection footer={`@${p.handle}`}>
          <SettingsTextField label="名字" value={draft.displayName} maxLength={100} onChange={(t) => set({ displayName: t })} />
          <SettingsTextField label="一句话介绍" value={draft.headline} maxLength={255} placeholder="例如：独立开发者，在做一款记账 App" onChange={(t) => set({ headline: t })} />
          <SettingsTextField label="关于我" value={draft.bio} multiline maxLength={5000} onChange={(t) => set({ bio: t })} />
        </SettingsSection>
        <SettingsSection footer="关闭后不会出现在成员目录、成员搜索和排行榜里。">
          <SettingsToggle label="在成员目录中显示我" value={draft.showInDirectory} onChange={(v) => set({ showInDirectory: v })} />
        </SettingsSection>
        <SettingsSection title="时区与语言" footer="活动时间和提醒按这个时区显示；语言是你自己的显示语言。">
          <SettingsChoice
            options={[["device", `跟随设备（${p.timezoneAuto && p.timezone ? p.timezone : deviceZone()}）`], ["pick", "自己选择"]]}
            value={draft.timezone ? "pick" : "device"}
            onChange={(v) => set({ timezone: v === "pick" ? (p.timezone ?? deviceZone()) : null })}
          />
          {draft.timezone && (
            <SettingsLink
              label="时区"
              icon="globe"
              iconColor="blue"
              value={draft.timezone}
              onPress={() => {
                router.push({ pathname: "/settings/timezone", params: { zone: draft.timezone! } });
              }}
            />
          )}
          <SettingsMenu
            label="语言"
            options={Object.values(LANGUAGES)}
            emptyLabel={`跟随社区（${LANGUAGES[p.defaultLanguage]}）`}
            value={draft.language ? LANGUAGES[draft.language] : null}
            onChange={(v) => set({ language: (Object.keys(LANGUAGES) as Language[]).find((k) => LANGUAGES[k] === v) ?? null })}
            hint={ios ? undefined : `不选择时跟随社区（${LANGUAGES[p.defaultLanguage]}）`}
          />
        </SettingsSection>
        {rest.length > 0 && <SettingsSection title="资料">{rest.map(fieldRow)}</SettingsSection>}
        {multi.map((r) => (
          <SettingsSection key={r.field.id} title={`${r.field.label}${r.field.required ? " *" : ""}`} footer={r.field.description}>
            {fieldRow(r)}
          </SettingsSection>
        ))}
        {(missing.length > 0 || save.error) && (
          <SettingsSection>
            {missing.length > 0 && <SettingsText>{`还有必填项没填：${missing.map((r) => r.field.label).join("、")}`}</SettingsText>}
            {save.error && <SettingsText danger>{save.error.message}</SettingsText>}
          </SettingsSection>
        )}
      </SettingsForm>
    </>
  );
}
