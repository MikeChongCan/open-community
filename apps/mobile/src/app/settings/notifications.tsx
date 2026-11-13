import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { NOTIFICATION_CATEGORY_LABELS, type Client } from "@terminus/client";
import { Stack } from "expo-router";
import { orpc } from "@/lib/api";
import { usePushPermission } from "@/lib/push";
import { SettingsAction, SettingsForm, SettingsSection, SettingsText, SettingsToggle } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

type Update = Parameters<Client["notifications"]["updatePreferences"]>[0];
type Channels = { inApp: boolean; email: boolean; push: boolean };
type Channel = keyof Channels;
const CHANNELS: [Channel, string][] = [
  ["inApp", "站内"],
  ["email", "邮件"],
  ["push", "推送"],
];

/** One switch per channel (站内 / 邮件 / 推送) for one row of the matrix. */
function ChannelToggles({ row, locked = [], disabled, onChange }: { row: Channels; locked?: Channel[]; disabled: boolean; onChange: (c: Channel, v: boolean) => void }) {
  return (
    <>
      {CHANNELS.map(([c, name]) => (
        <SettingsToggle key={c} label={name} value={row[c]} disabled={disabled || locked.includes(c)} onChange={(v) => onChange(c, v)} />
      ))}
    </>
  );
}

/**
 * 通知设置: the same matrix as the web (categories and joined spaces × 站内 / 邮件 / 推送), all spaces at once,
 * turn everything off, email unsubscribe and the digest emails.
 */
export default function NotificationSettings() {
  const queryClient = useQueryClient();
  const prefs = useQuery(orpc.notifications.preferences.queryOptions());
  const update = useMutation(
    orpc.notifications.updatePreferences.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.notifications.preferences.queryKey(), data),
    }),
  );
  const p = prefs.data;
  const push = usePushPermission();
  // Turning a 推送 switch on is when the system asks for permission (never at sign-in).
  const save = (input: Update) => {
    if (push.status === "undetermined" && JSON.stringify(input).includes('"push":true')) void push.enable();
    update.mutate(input);
  };
  const busy = update.isPending;
  const all = (c: Channel) => !!p?.spaces.length && p.spaces.every((s) => s[c]);
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "通知设置" }} />
      {!p ? (
        <SkeletonRows />
      ) : (
        <SettingsForm>
          {(push.status === "undetermined" || push.status === "denied") && (
            <SettingsSection footer={push.status === "denied" ? "推送已在系统设置里关闭，下面的「推送」开关暂时不会生效。" : undefined}>
              <SettingsAction
                label="这台设备的推送"
                note="回复、私信和提及会推送到这台设备"
                action={push.status === "denied" ? "去设置" : "开启"}
                onPress={() => void push.enable()}
              />
            </SettingsSection>
          )}
          <SettingsSection>
            <SettingsToggle label="全部关闭" note="系统通知仍会在站内和邮件中送达" value={p.allOff} disabled={busy} onChange={(v) => save({ allOff: v })} />
            <SettingsToggle label="退订所有邮件" note="只保留账号和安全相关的邮件" value={p.emailUnsubscribed} disabled={busy} onChange={(v) => save({ emailUnsubscribed: v })} />
          </SettingsSection>
          {p.categories.map((c) => {
            const l = NOTIFICATION_CATEGORY_LABELS[c.category];
            return (
              <SettingsSection key={c.category} title={l.label} footer={l.description}>
                <ChannelToggles
                  row={c}
                  locked={c.mandatory ? ["inApp", "email"] : p.emailUnsubscribed ? ["email"] : []}
                  disabled={busy || (p.allOff && !c.mandatory)}
                  onChange={(ch, v) => save({ categories: [{ category: c.category, [ch]: v }] })}
                />
              </SettingsSection>
            );
          })}
          {p.spaces.length > 0 && (
            <SettingsSection title="空间里的新帖子 · 所有空间">
              <ChannelToggles
                row={{ inApp: all("inApp"), email: all("email"), push: all("push") }}
                locked={p.emailUnsubscribed ? ["email"] : []}
                disabled={p.allOff || busy}
                onChange={(ch, v) => save({ applyToSpaces: { inApp: all("inApp"), email: all("email"), push: all("push"), [ch]: v } })}
              />
            </SettingsSection>
          )}
          {p.spaces.map((s) => (
            <SettingsSection key={s.spaceId} title={process.env.EXPO_OS === "ios" ? (s.emoji ? `${s.emoji} ${s.name}` : s.name) : `${s.emoji ?? "#"} ${s.name}`}>
              <ChannelToggles row={s} locked={p.emailUnsubscribed ? ["email"] : []} disabled={busy || p.allOff} onChange={(ch, v) => save({ spaces: [{ spaceId: s.spaceId, [ch]: v }] })} />
            </SettingsSection>
          ))}
          <SettingsSection title="邮件摘要">
            <SettingsToggle label="每日未读汇总" value={p.dailySummary} disabled={busy || p.emailUnsubscribed} onChange={(v) => save({ dailySummary: v })} />
            <SettingsToggle label="每周精选" note="本周新帖少于 2 篇时不发" value={p.weeklyDigest} disabled={busy || p.emailUnsubscribed} onChange={(v) => save({ weeklyDigest: v })} />
          </SettingsSection>
          {update.error && (
            <SettingsSection>
              <SettingsText danger>{update.error.message}</SettingsText>
            </SettingsSection>
          )}
        </SettingsForm>
      )}
    </>
  );
}
