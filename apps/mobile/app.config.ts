import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * app.json plus what differs per build machine: the EAS project (push tokens need its ID in production builds), the
 * Android Firebase file, and, for another brand, the app's name and icon. A git-ignored app.config.js (QA bundle IDs, signing team) still applies
 * last to local builds: Expo reads app.config.ts before app.config.js, so this file hands its result to that one.
 */
export default function appConfig(ctx: ConfigContext): ExpoConfig {
  const env = process.env;
  const config = ctx.config as ExpoConfig;
  const projectId = env.EAS_PROJECT_ID || config.extra?.eas?.projectId;
  const merged: ExpoConfig = {
    ...config,
    name: env.APP_NAME || config.name,
    icon: env.APP_ICON || config.icon,
    owner: env.EAS_OWNER || config.owner,
    // Android gets its FCM token (which Expo push needs) from Firebase: an EAS file variable gives the file's path.
    android: { ...config.android, ...(env.GOOGLE_SERVICES_JSON ? { googleServicesFile: env.GOOGLE_SERVICES_JSON } : {}) },
    extra: { ...config.extra, eas: { ...config.extra?.eas, ...(projectId ? { projectId } : {}) } },
  };
  // EAS evaluates the config on this Mac and again on its servers, which never see the local file: skip it for both.
  const local = env.EAS_BUILD_PROFILE ? null : localOverride(ctx.projectRoot);
  return local ? local({ ...ctx, config: merged }) : merged;
}

type Override = (ctx: ConfigContext) => ExpoConfig;

/**
 * Expo caches this file's compiled module under the name app.config.js, so `require("./app.config.js")` would return
 * this file again: the local override is read and evaluated directly.
 */
function localOverride(projectRoot: string): Override | null {
  const fs = require("node:fs");
  const file = `${projectRoot}/app.config.js`;
  if (!fs.existsSync(file)) return null;
  const mod: { exports: Override | { default: Override } } = { exports: {} as Override };
  new Function("module", "exports", "require", fs.readFileSync(file, "utf8"))(mod, mod.exports, require);
  return "default" in mod.exports ? mod.exports.default : mod.exports;
}
