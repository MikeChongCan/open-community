import { useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { setThemeChoice, THEME_LABELS, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { SettingsChoice, SettingsForm, SettingsSection } from "@/components/settings-form";

/** Appearance: follow the system, or always light or dark (kept on this device). */
export default function Appearance() {
  const { t } = useLingui();
  const current = useThemeChoice();
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t`Appearance` }} />
      <SettingsForm>
        <SettingsSection footer={t`Only applies to this device.`}>
          <SettingsChoice options={Object.entries(THEME_LABELS) as [ThemeChoice, string][]} value={current} onChange={setThemeChoice} />
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
