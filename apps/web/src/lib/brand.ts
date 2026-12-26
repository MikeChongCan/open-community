import { withBrandDefaults, type Brand } from "@terminus/config/brand";

declare global {
  interface Window {
    /** Injected into index.html by the API (and by Vite's dev server) from the BRAND_* env vars; see @terminus/config/brand. */
    __BRAND__?: Partial<Brand>;
  }
}

/** The deployment's brand (product name, legal entity, support email, default language). Neutral defaults when nothing was injected. */
export const brand: Brand = withBrandDefaults(typeof window === "undefined" ? undefined : window.__BRAND__);
