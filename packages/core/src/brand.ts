import { brandFromEnv, type Brand } from "@terminus/config/brand";
import type { SettingsStore } from "./settings";

export type { Brand } from "@terminus/config/brand";

type Env = Record<string, string | undefined>;

/** This deployment's brand, from the BRAND_* environment variables (see @terminus/config/brand). Read on each call: it is cheap. */
export const deploymentBrand = (env: Env = process.env): Brand => brandFromEnv(env);

/** The settings center's brand section, by the BRAND_* variable each setting stands in for. */
export const BRAND_SETTING_ENV = {
  "brand.name": "BRAND_NAME",
  "brand.supportEmail": "BRAND_SUPPORT_EMAIL",
  "brand.logoUrl": "BRAND_LOGO_URL",
} as const;

/**
 * The environment with the settings center's brand values filled in where the BRAND_* variable is unset, so
 * `brandFromEnv` sees one source: environment > settings database > the neutral default (derived values such as the
 * short name and the email sender name follow the resolved name).
 */
export function brandEnvWithSettings(env: Env, values: Record<string, string | undefined>): Env {
  const out: Env = { ...env };
  for (const [key, name] of Object.entries(BRAND_SETTING_ENV)) {
    if (!env[name]?.trim() && values[key]?.trim()) out[name] = values[key];
  }
  return out;
}

/**
 * The deployment brand including what admins set in the settings center (brand section). Precedence per field:
 * BRAND_* environment variable > settings database > default. Falls back to the environment alone when settings cannot be read.
 */
export async function settingsBrand(store: Pick<SettingsStore, "values">, env: Env = process.env): Promise<Brand> {
  const values = await store.values("brand").catch(() => ({}));
  return brandFromEnv(brandEnvWithSettings(env, values));
}
