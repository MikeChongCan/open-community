import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { orpc } from "@/lib/api";
import { confirmAction, notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import { zonePick } from "@/lib/zone-pick";
import { SettingsForm, SettingsLink, SettingsSection, SettingsText, SettingsValue } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

/**
 * Community settings (admins): the community's time zone, which event pages show beside each member's own, and the
 * imported members still hidden from the directory because the import did not say whether the source platform listed them.
 */
export default function CommunityAdmin() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const settings = useQuery(orpc.community.settings.queryOptions());
  const hidden = useQuery(orpc.members.importedHidden.queryOptions());
  const save = useMutation(
    orpc.community.updateSettings.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries({ queryKey: orpc.community.key() }).then(() => queryClient.invalidateQueries({ queryKey: orpc.me.key() }));
      },
      onError: (e) => notice(e.message),
    }),
  );
  const reveal = useMutation(
    orpc.members.revealImported.mutationOptions({
      onSuccess: ({ revealed }) => {
        haptics.success();
        void queryClient.invalidateQueries();
        notice(plural(revealed, { one: "Made # imported member visible", other: "Made # imported members visible" }));
      },
      onError: (e) => notice(e.message),
    }),
  );
  // The time zone picker screen hands its choice back through zonePick.
  const picked = useSyncExternalStore(zonePick.subscribe, zonePick.get);
  useEffect(() => {
    if (!picked) return;
    zonePick.set(null);
    save.mutate({ timezone: picked });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked]);
  const zone = settings.data?.timezone ?? null;
  const count = hidden.data?.count ?? 0;
  const confirmReveal = () =>
    confirmAction(
      t`Make all these imported members visible?`,
      plural(count, {
        one: "# imported member who hasn't claimed their account will appear in the member directory, marked \"Unclaimed\". Members explicitly set to hidden are not affected; once they claim their accounts they can decide for themselves. This is recorded in the audit log.",
        other:
          "# imported members who haven't claimed their accounts will appear in the member directory, marked \"Unclaimed\". Members explicitly set to hidden are not affected; once they claim their accounts they can decide for themselves. This is recorded in the audit log.",
      }),
      t`Make all visible`,
      () => reveal.mutate({}),
      t`Cancel`,
      false,
    );
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Community settings` }} />
      {!settings.data ? (
        <SkeletonRows of={settings} />
      ) : (
        <SettingsForm>
          <SettingsSection title={t`Time zone`} footer={t`Event pages show the community's time next to each member's own time zone.`}>
            <SettingsLink
              label={t`Community time zone`}
              icon="globe"
              iconColor="blue"
              value={zone ?? t`Not set`}
              onPress={() => router.push({ pathname: "/settings/timezone", params: zone ? { zone } : {} })}
            />
            {zone && <SettingsLink label={t`Clear community time zone`} danger onPress={() => save.mutate({ timezone: null })} />}
          </SettingsSection>
          <SettingsSection
            title={t`Imported members`}
            footer={t`Imported members are hidden at first if the import didn't say whether they were listed in the member directory. Once visible they are still marked "Unclaimed"; after claiming their accounts they can decide for themselves.`}
          >
            {hidden.data ? (
              count > 0 ? (
                <>
                  <SettingsValue label={t`Hidden because visibility is unknown`} value={plural(count, { one: "# member", other: "# members" })} />
                  <SettingsLink label={t`Make all visible`} icon="eye" iconColor="blue" onPress={reveal.isPending ? undefined : confirmReveal} />
                </>
              ) : (
                <SettingsText>{t`No imported members are hidden because of unknown visibility.`}</SettingsText>
              )
            ) : (
              <SettingsText>{hidden.error ? hidden.error.message : t`Loading…`}</SettingsText>
            )}
          </SettingsSection>
        </SettingsForm>
      )}
    </>
  );
}
