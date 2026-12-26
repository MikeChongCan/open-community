import { defineConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";

/**
 * Catalogs for the packages, which run without a build step (the Bun API and worker) and so use explicit-id message
 * descriptors (`/* i18n *\/ { id, message }`) instead of macros:
 * - shared: @terminus/contract and @terminus/client, loaded by the web and mobile apps and the server;
 * - server: @terminus/core, @terminus/auth and the API (emails, notifications, digests), loaded by the server only.
 * Compiled to TypeScript next to each .po (`bun run compile`) so Bun imports them directly.
 */
export default defineConfig({
  sourceLocale: "en",
  locales: ["en", "zh-CN", "zh-TW", "es", "fr"],
  format: formatter({ lineNumbers: false }),
  compileNamespace: "ts",
  catalogs: [
    {
      path: "<rootDir>/locales/shared/{locale}",
      include: ["<rootDir>/../contract/src", "<rootDir>/../client/src"],
      exclude: ["**/*.test.ts", "**/node_modules/**"],
    },
    {
      path: "<rootDir>/locales/server/{locale}",
      // Each modules/<name>/src (Lingui's extractor treats a glob here as one directory, so the dirs are listed).
      include: [
        "<rootDir>/../core/src",
        "<rootDir>/../auth/src",
        "<rootDir>/../../apps/api/src",
        "<rootDir>/../../modules/commerce-stripe/src",
        "<rootDir>/../../modules/live-livekit/src",
        "<rootDir>/../../modules/newsletter/src",
        "<rootDir>/../../modules/paywall-stripe/src",
      ],
      exclude: ["**/*.test.ts", "**/node_modules/**"],
    },
  ],
});
