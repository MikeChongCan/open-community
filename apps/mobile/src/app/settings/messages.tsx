import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DM_RESTRICTION_TEXT, formatDate } from "@terminus/client";
import { Stack } from "expo-router";
import { orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { SettingsAction, SettingsForm, SettingsSection, SettingsText, SettingsToggle } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

/** Messages and blocking: DMs on or off, whether agents may message first, the community's rules, and the block list. */
export default function MessageSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.chat.settings.queryOptions());
  const blocks = useQuery(orpc.chat.blocks.queryOptions());
  const update = useMutation(orpc.chat.updateSettings.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.chat.settings.queryKey(), data) }));
  const unblock = useMutation(orpc.chat.unblock.mutationOptions({ onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.chat.key() }) }));
  const s = settings.data;
  const level = s?.community.dmMinLevel ?? 0;
  const restriction = s?.restriction ? (s.restriction === "level_too_low" ? t`Direct messages unlock at level ${level}` : DM_RESTRICTION_TEXT[s.restriction]) : null;
  const notice = s?.disabledByAdmin
    ? t`An admin turned off your direct messages. You can still talk with admins and moderators.`
    : s && !s.community.dmsEnabled
      ? t`This community has turned off direct messages between members.`
      : null;
  const count = blocks.data?.items.length ?? s?.blockedCount ?? 0;
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Messages and blocking` }} />
      {!s ? (
        <SkeletonRows of={settings} />
      ) : (
        <SettingsForm>
          {notice && (
            <SettingsSection>
              <SettingsText danger={s.disabledByAdmin}>{notice}</SettingsText>
            </SettingsSection>
          )}
          <SettingsSection footer={update.error?.message ?? (restriction && t`You can't message members first yet: ${restriction}`)}>
            <SettingsToggle label={t`Receive direct messages`} note={t`When off, direct messages are hidden, except conversations with admins and moderators`} value={s.allowDms} disabled={s.disabledByAdmin || update.isPending} onChange={(v) => update.mutate({ allowDms: v })} />
            <SettingsToggle label={t`Let Agents message me first`} note={t`When off, an Agent can only reply in conversations you started`} value={s.allowAgentDms} disabled={update.isPending} onChange={(v) => update.mutate({ allowAgentDms: v })} />
          </SettingsSection>
          <SettingsSection title={t`Blocked (${count})`}>
            {blocks.data?.items.length === 0 && <SettingsText>{t`You haven't blocked anyone. People you block can't message you, and they aren't notified.`}</SettingsText>}
            {blocks.data?.items.map((b) => {
              const name = b.actor.displayName;
              const date = formatDate(b.createdAt);
              return (
                <SettingsAction
                  key={b.actor.id}
                  label={name}
                  note={t`Blocked ${date}`}
                  action={t`Unblock`}
                  disabled={unblock.isPending}
                  onPress={() => confirmAction(t`Unblock ${name}?`, t`They'll be able to message you again.`, t`Unblock`, () => unblock.mutate({ actorId: b.actor.id }))}
                />
              );
            })}
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}
