const { getDefaultConfig } = require("expo/metro-config");
const { withUniwindConfig } = require("uniwind/metro");

const config = getDefaultConfig(__dirname);

// Lingui: `import { messages } from "./locales/fr.po"` compiles the catalog at bundle time.
config.transformer = { ...config.transformer, babelTransformerPath: require.resolve("@lingui/metro-transformer/expo") };
config.resolver = { ...config.resolver, sourceExts: [...config.resolver.sourceExts, "po"] };

// withUniwindConfig must stay the outermost wrapper.
module.exports = withUniwindConfig(config, {
  cssEntryFile: "./src/global.css",
  dtsFile: "./src/uniwind-types.d.ts",
});
