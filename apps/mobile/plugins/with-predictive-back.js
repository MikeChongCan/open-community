// Android: predictive back (`predictiveBackGestureEnabled` in app.json turns on enableOnBackInvokedCallback). React
// Native registers its own back callback only on API 36+, so below that the system would finish the activity on a back
// gesture instead of letting the app go back a screen. This registers a callback on those versions that hands the
// press to React Native (screens, sheets and modals close first; at the root the activity's default runs).
// That default goes through the same dispatcher, so the callback stands aside while it runs: left enabled, it would
// catch the press again and hand it back to React Native for ever (the app could not be left from its first screen).
const { withMainActivity } = require("expo/config-plugins");

const MARK = "// with-predictive-back";
const IMPORTS = ["import androidx.activity.OnBackPressedCallback"];
const FIELD = `  ${MARK}: registered below API 36, where React Native does not listen for back itself.
  private var reactBack: OnBackPressedCallback? = null
`;
const CALLBACK = `
    if (Build.VERSION.SDK_INT < 36) {
      val callback = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          isEnabled = false
          onBackPressed()
          isEnabled = true
        }
      }
      reactBack = callback
      onBackPressedDispatcher.addCallback(this, callback)
    }`;
const DEFAULT_BACK = `override fun invokeDefaultOnBackPressed() {
    reactBack?.isEnabled = false
    try {
      defaultBack()
    } finally {
      reactBack?.isEnabled = true
    }
  }

  private fun defaultBack() {`;

/** MainActivity.kt (the Expo template's) with the back callback added. */
function addBackCallback(source) {
  if (source.includes(MARK)) return source;
  let src = source;
  for (const line of [...IMPORTS, "import android.os.Build"]) {
    if (!src.includes(line)) src = src.replace(/^(package [^\n]+\n)/, `$1\n${line}`);
  }
  const edit = (anchor, what, replace) => {
    if (!anchor.test(src)) throw new Error(`with-predictive-back: ${what} not found in MainActivity`);
    src = src.replace(anchor, replace);
  };
  edit(/class MainActivity[^{]*\{\n/, "the class", (m) => `${m}${FIELD}\n`);
  edit(/super\.onCreate\([^)]*\)\n/, "super.onCreate", (m) => `${m}${CALLBACK}\n`);
  edit(/override fun invokeDefaultOnBackPressed\(\)\s*\{/, "invokeDefaultOnBackPressed", () => DEFAULT_BACK);
  return src;
}

module.exports = function withPredictiveBack(config) {
  return withMainActivity(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-predictive-back: MainActivity must be Kotlin");
    c.modResults.contents = addBackCallback(c.modResults.contents);
    return c;
  });
};
module.exports.addBackCallback = addBackCallback;
