import { Stack } from "expo-router";
import { setThemeChoice, THEME_LABELS, useThemeChoice, type ThemeChoice } from "@/lib/theme";
import { SettingsChoice, SettingsForm, SettingsSection } from "@/components/settings-form";

/** 外观: follow the system, or always light or dark (kept on this device). */
export default function Appearance() {
  const current = useThemeChoice();
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "外观" }} />
      <SettingsForm>
        <SettingsSection footer="只对这台设备生效。">
          <SettingsChoice options={Object.entries(THEME_LABELS) as [ThemeChoice, string][]} value={current} onChange={setThemeChoice} />
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
