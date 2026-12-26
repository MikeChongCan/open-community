// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    // Compiled Lingui catalogs are generated, not written.
    ignores: ["dist/*", "src/locales/*.js"],
  }
]);
