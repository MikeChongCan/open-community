import { defineConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";

/** The web app's catalog. Messages are English macros (`t`, `<Trans>`, `plural`); words shared with mobile live in @terminus/i18n. */
export default defineConfig({
  sourceLocale: "en",
  locales: ["en", "zh-CN", "zh-TW", "es", "fr"],
  format: formatter({ lineNumbers: false }),
  catalogs: [
    {
      path: "<rootDir>/src/locales/{locale}",
      include: ["<rootDir>/src"],
      exclude: ["**/*.test.ts", "**/*.test.tsx", "**/routeTree.gen.ts", "**/node_modules/**"],
    },
  ],
});
