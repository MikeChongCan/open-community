import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { MessageDescriptor } from "@lingui/core";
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
const CHANNELS: [Channel, MessageDescriptor][] = [
  ["inApp", msg({ message: "In app", comment: "Notification channel" })],
  ["email", msg({ message: "Email", comment: "Notification channel" })],
  ["push", msg({ message: "Push", comment: "Notification channel" })],
];

/** One switch per channel (in app / email / push) for one row of the matrix. */
function ChannelToggles({ row, locked = [], disabled, onChange }: { row: Channels; locked?: Channel[]; disabled: boolean; onChange: (c: Channel, v: boolean) => void }) {
  const { t } = useLingui();
  return (
    <>
      {CHANNELS.map(([c, name]) => (
        <SettingsToggle key={c} label={t(name)} value={row[c]} disabled={disabled || locked.includes(c)} onChange={(v) => onChange(c, v)} />
      ))}
    </>
  );
}

/**
 * Notification settings: the same matrix as the web (categories and joined spaces × in app / email / push), all spaces at once,
 * turn everything off, email unsubscribe and the digest emails.
 */
export default function NotificationSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const prefs = useQuery(orpc.notifications.preferences.queryOptions());
  const update = useMutation(
    orpc.notifications.updatePreferences.mutationOptions({
      onSuccess: (data) => queryClient.setQueryData(orpc.notifications.preferences.queryKey(), data),
    }),
  );
  const p = prefs.data;
  const push = usePushPermission();
  // Turning a push switch on is when the system asks for permission (never at sign-in).
  const save = (input: Update) => {
    if (push.status === "undetermined" && JSON.stringify(input).includes('"push":true')) void push.enable();
    update.mutate(input);
  };
  const busy = update.isPending;
  const all = (c: Channel) => !!p?.spaces.length && p.spaces.every((s) => s[c]);
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Notification settings` }} />
      {!p ? (
        <SkeletonRows of={prefs} />
      ) : (
        <SettingsForm>
          {(push.status === "undetermined" || push.status === "denied") && (
            <SettingsSection footer={push.status === "denied" ? t`Push notifications are turned off in system settings, so the Push switches below won't take effect for now.` : undefined}>
              <SettingsAction
                label={t`Push on this device`}
                note={t`Replies, direct messages and mentions are pushed to this device`}
                action={push.status === "denied" ? t`Open Settings` : t`Turn on`}
                onPress={() => void push.enable()}
              />
            </SettingsSection>
          )}
          <SettingsSection>
            <SettingsToggle label={t`Turn all off`} note={t`System notifications still arrive in the app and by email`} value={p.allOff} disabled={busy} onChange={(v) => save({ allOff: v })} />
            <SettingsToggle label={t`Unsubscribe from all email`} note={t`Only account and security emails are kept`} value={p.emailUnsubscribed} disabled={busy} onChange={(v) => save({ emailUnsubscribed: v })} />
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
            <SettingsSection title={t`New posts in spaces · All spaces`}>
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
          <SettingsSection title={t`Email digests`}>
            <SettingsToggle label={t`Daily unread summary`} value={p.dailySummary} disabled={busy || p.emailUnsubscribed} onChange={(v) => save({ dailySummary: v })} />
            <SettingsToggle label={t`Weekly highlights`} note={t`Not sent when there are fewer than 2 new posts that week`} value={p.weeklyDigest} disabled={busy || p.emailUnsubscribed} onChange={(v) => save({ weeklyDigest: v })} />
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
