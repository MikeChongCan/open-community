import { useLingui } from "@lingui/react/macro";
import { router, Stack } from "expo-router";
import { SettingsForm, SettingsLink, SettingsSection } from "@/components/settings-form";

/** The account itself. Deleting it is here: easy to find, and away from everyday actions such as signing out. */
export default function Account() {
  const { t } = useLingui();
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Account` }} />
      <SettingsForm>
        <SettingsSection>
          <SettingsLink label={t`Delete account`} danger onPress={() => router.push("/settings/delete-account")} />
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
