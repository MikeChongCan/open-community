// Android: predictive back (`predictiveBackGestureEnabled` in app.json turns on enableOnBackInvokedCallback). React
// Native registers its own back callback only on API 36+, so below that the system would finish the activity on a back
// gesture instead of letting the app go back a screen. This registers a callback on those versions that hands the
// press to React Native (screens, sheets and modals close first; at the root the activity's default runs).
const { withMainActivity } = require("expo/config-plugins");

const MARK = "// with-predictive-back";
const IMPORTS = ["import androidx.activity.OnBackPressedCallback"];
const CALLBACK = `
    ${MARK}: below API 36 React Native does not listen for back itself; route it to React Native.
    if (Build.VERSION.SDK_INT < 36) {
      onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          isEnabled = false
          onBackPressed()
          isEnabled = true
        }
      })
    }`;

module.exports = function withPredictiveBack(config) {
  return withMainActivity(config, (c) => {
    let src = c.modResults.contents;
    if (c.modResults.language !== "kt") throw new Error("with-predictive-back: MainActivity must be Kotlin");
    if (src.includes(MARK)) return c;
    for (const line of [...IMPORTS, "import android.os.Build"]) {
      if (!src.includes(line)) src = src.replace(/^(package [^\n]+\n)/, `$1\n${line}`);
    }
    const anchor = /super\.onCreate\([^)]*\)\n/;
    if (!anchor.test(src)) throw new Error("with-predictive-back: super.onCreate not found in MainActivity");
    src = src.replace(anchor, (m) => `${m}${CALLBACK}\n`);
    c.modResults.contents = src;
    return c;
  });
};
