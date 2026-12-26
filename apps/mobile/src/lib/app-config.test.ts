import { expect, test } from "bun:test";
import appConfig from "../../app.config";
import appJson from "../../app.json";
import en from "../../locales/en.json";
import es from "../../locales/es.json";
import fr from "../../locales/fr.json";
import zhHans from "../../locales/zh-Hans.json";
import zhHant from "../../locales/zh-Hant.json";

// Issue #23: these keys were once written by a WebRTC config plugin and disappeared when that plugin was swapped
// out. They live in app.json itself now, so a plugin change cannot drop them again.

const { ios, android, locales, plugins } = appJson.expo;
const LIVE_KEYS = ["NSCameraUsageDescription", "NSMicrophoneUsageDescription"] as const;

test("iOS declares camera and microphone usage descriptions for live", () => {
  expect(ios.infoPlist.NSCameraUsageDescription).toContain("camera");
  expect(ios.infoPlist.NSMicrophoneUsageDescription).toContain("microphone");
});

test("iOS keeps background audio for the live room", () => {
  expect(ios.infoPlist.UIBackgroundModes).toContain("audio");
});

test("Android declares the live camera and audio permissions", () => {
  expect(android.permissions).toEqual(
    expect.arrayContaining([
      "android.permission.CAMERA",
      "android.permission.RECORD_AUDIO",
      "android.permission.MODIFY_AUDIO_SETTINGS",
    ]),
  );
});

const LANGUAGES = ["en", "zh-Hans", "zh-Hant", "es", "fr"];
const STRINGS = { en, "zh-Hans": zhHans, "zh-Hant": zhHant, es, fr };

test("the usage descriptions are localized in the app's five languages, English first", () => {
  expect(ios.infoPlist.CFBundleDevelopmentRegion).toBe("en");
  expect(ios.infoPlist.CFBundleLocalizations).toEqual(LANGUAGES);
  expect(locales).toEqual(Object.fromEntries(LANGUAGES.map((l) => [l, `./locales/${l}.json`])));
  const keys = Object.keys(en.ios).sort();
  for (const strings of Object.values(STRINGS)) expect(Object.keys(strings.ios).sort()).toEqual(keys);
  for (const key of LIVE_KEYS) {
    expect(en.ios[key]).toBe(ios.infoPlist[key]);
    expect(en.ios[key]).toMatch(/^Allow Terminus to use the (camera|microphone)/);
  }
});

test("iOS and Android offer the five languages in per-app language settings", () => {
  expect(plugins).toContainEqual(["expo-localization", { supportedLocales: LANGUAGES }]);
});

test("no config plugin is relied on for the live permissions", () => {
  // The LiveKit plugin only adds pod sources (and optional audio/screen-share flags); it declares no permissions.
  expect(plugins).toContain("@livekit/react-native-expo-plugin");
  expect(JSON.stringify(plugins)).not.toContain("react-native-webrtc");
});

// Issue #58: the store builds need committed IDs, the export-compliance answer, and the EAS project for push.

test("the production bundle ID and package are committed", () => {
  expect((ios as { bundleIdentifier?: string }).bundleIdentifier).toBe("com.example.opencommunity");
  expect((android as { package?: string }).package).toBe("com.example.opencommunity");
});

test("iOS declares that the app uses no non-exempt encryption", () => {
  expect((ios.infoPlist as Record<string, unknown>).ITSAppUsesNonExemptEncryption).toBe(false);
});

test("the EAS project ID, name and icon come from the build's environment", () => {
  const saved = { ...process.env };
  Object.assign(process.env, { EAS_PROJECT_ID: "11111111-2222-3333-4444-555555555555", APP_NAME: "Acme Academy", APP_ICON: "./assets/brand-icon.png" });
  try {
    const config = appConfig({ projectRoot: `${import.meta.dir}/../..`, staticConfigPath: null, packageJsonPath: null, config: structuredClone(appJson.expo) as never });
    expect(config.extra?.eas?.projectId).toBe("11111111-2222-3333-4444-555555555555");
    expect(config.name).toBe("Acme Academy");
    expect(config.icon).toBe("./assets/brand-icon.png");
  } finally {
    process.env = saved;
  }
});

test("an Android build gets its Firebase file from GOOGLE_SERVICES_JSON, and goes without it when unset", () => {
  const saved = { ...process.env };
  const config = () => appConfig({ projectRoot: `${import.meta.dir}/../..`, staticConfigPath: null, packageJsonPath: null, config: structuredClone(appJson.expo) as never });
  try {
    process.env.EAS_BUILD_PROFILE = "production";
    delete process.env.GOOGLE_SERVICES_JSON;
    expect(config().android?.googleServicesFile).toBeUndefined();
    process.env.GOOGLE_SERVICES_JSON = "/home/expo/workingdir/google-services.json";
    const android = config().android;
    expect(android?.googleServicesFile).toBe("/home/expo/workingdir/google-services.json");
    expect(android?.package).toBe(appJson.expo.android.package);
  } finally {
    process.env = saved;
  }
});
