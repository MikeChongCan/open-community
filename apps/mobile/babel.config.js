module.exports = function (api) {
  api.cache(true);
  return {
    presets: ["babel-preset-expo"],
    // Lingui macros (`t`, `<Trans>`, `plural` from @lingui/*/macro) become catalog lookups at build time.
    plugins: ["@lingui/babel-plugin-lingui-macro"],
  };
};
