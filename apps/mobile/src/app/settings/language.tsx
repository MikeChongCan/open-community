import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { LOCALE_NAMES, LOCALES, type Locale } from "@terminus/i18n";
import { orpc } from "@/lib/api";
import { chooseLocale, clearLocale } from "@/lib/i18n";
import { SettingsChoice, SettingsForm, SettingsSection } from "@/components/settings-form";
import { SkeletonRows } from "@/components/ui";

const COMMUNITY = "community";
type Choice = Locale | typeof COMMUNITY;

/** Language: the member's own pick (saved on the account, so web and email follow it too) or the community's language. */
export default function LanguageSettings() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const save = useMutation(
    orpc.me.updateProfile.mutationOptions({
      onSuccess: async (next, input) => {
        if (input.language) await chooseLocale(input.language);
        else await clearLocale(next.defaultLanguage);
        queryClient.setQueryData(orpc.me.profile.queryKey(), next);
        await queryClient.invalidateQueries({ queryKey: orpc.me.key() });
      },
    }),
  );
  const p = profile.data;
  const pending = save.isPending ? save.variables?.language : undefined;
  const value: Choice = (pending === undefined ? p?.language : pending) ?? COMMUNITY;
  const communityLanguage = p ? LOCALE_NAMES[p.defaultLanguage] : "";
  const options: [Choice, string][] = p
    ? [[COMMUNITY, t`Follow community (${communityLanguage})`], ...LOCALES.map((l): [Choice, string] => [l, LOCALE_NAMES[l]])]
    : [];
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Language` }} />
      <SettingsForm>
        {p ? (
          <SettingsSection footer={t`Used in the app, on the web and in emails sent to you.`}>
            <SettingsChoice options={options} value={value} onChange={(v) => save.mutate({ language: v === COMMUNITY ? null : v })} />
          </SettingsSection>
        ) : (
          <SkeletonRows of={profile} />
        )}
      </SettingsForm>
    </>
  );
}
