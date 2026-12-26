// Android: the app's native theme is Material 3 (DayNight), so system-drawn UI that React Native hands to Android
// (Alert dialogs, text selection handles, the date picker, the splash-to-app window) matches the Material 3 screens
// the JS draws, in the brand's palette (the same seed as src/lib/material.android.ts), light and dark.
const fs = require("fs");
const path = require("path");
const { withAndroidColors, withAndroidColorsNight, withAndroidStyles, withDangerousMod, AndroidConfig } = require("expo/config-plugins");

const LIGHT = { colorPrimary: "#3354E8", colorOnPrimary: "#FFFFFF", m3Surface: "#FFFFFF", m3OnSurface: "#111113", m3SurfaceContainerHigh: "#EEF0F4", m3OnSurfaceVariant: "#5F6368" };
const DARK = { colorPrimary: "#6F86F5", colorOnPrimary: "#0D1030", m3Surface: "#000000", m3OnSurface: "#FFFFFF", m3SurfaceContainerHigh: "#2A2A2E", m3OnSurfaceVariant: "#A0A4AA" };

const LIGHT_BOOLS = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <bool name="m3_light_system_bars">true</bool>\n</resources>\n`;
const DARK_BOOLS = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n  <bool name="m3_light_system_bars">false</bool>\n</resources>\n`;
// The Material 3 dialog container: 28dp corners on surfaceContainerHigh, inset from the screen edges.
const DIALOG_BACKGROUND = `<?xml version="1.0" encoding="utf-8"?>
<inset xmlns:android="http://schemas.android.com/apk/res/android" android:insetLeft="16dp" android:insetRight="16dp" android:insetTop="16dp" android:insetBottom="16dp">
  <shape android:shape="rectangle">
    <corners android:radius="28dp" />
    <solid android:color="@color/m3SurfaceContainerHigh" />
  </shape>
</inset>
`;

function setColors(colors, values) {
  for (const [name, value] of Object.entries(values)) {
    colors = AndroidConfig.Colors.assignColorValue(colors, { name, value });
  }
  return colors;
}

module.exports = function withMaterial3Theme(config) {
  config = withAndroidColors(config, (c) => {
    c.modResults = setColors(c.modResults, LIGHT);
    return c;
  });
  config = withAndroidColorsNight(config, (c) => {
    c.modResults = setColors(c.modResults, DARK);
    return c;
  });
  config = withDangerousMod(config, [
    "android",
    (c) => {
      const res = path.join(c.modRequest.platformProjectRoot, "app/src/main/res");
      const drawable = path.join(res, "drawable");
      const values = path.join(res, "values");
      const valuesNight = path.join(res, "values-night");
      fs.mkdirSync(drawable, { recursive: true });
      fs.mkdirSync(values, { recursive: true });
      fs.mkdirSync(valuesNight, { recursive: true });
      fs.writeFileSync(path.join(drawable, "m3_dialog_background.xml"), DIALOG_BACKGROUND);
      fs.writeFileSync(path.join(values, "m3_system_bars.xml"), LIGHT_BOOLS);
      fs.writeFileSync(path.join(valuesNight, "m3_system_bars.xml"), DARK_BOOLS);
      return c;
    },
  ]);
  return withAndroidStyles(config, (c) => {
    const app = c.modResults.resources.style?.find((s) => s.$.name === "AppTheme");
    if (!app) throw new Error("with-material3-theme: AppTheme not found");
    app.$.parent = "Theme.Material3.DayNight.NoActionBar";
    const set = (name, value) => {
      app.item = (app.item ?? []).filter((i) => i.$.name !== name);
      app.item.push({ $: { name }, _: value });
    };
    set("colorPrimary", "@color/colorPrimary");
    set("colorOnPrimary", "@color/colorOnPrimary");
    set("colorSurface", "@color/m3Surface");
    set("colorOnSurface", "@color/m3OnSurface");
    set("android:windowBackground", "@color/m3Surface");
    // Disable system 3-button navigation bar contrast scrim so BottomNavigationView's surfaceContainer extends seamlessly behind it.
    set("android:navigationBarColor", "@android:color/transparent");
    set("android:enforceNavigationBarContrast", "false");
    set("android:windowLightNavigationBar", "@bool/m3_light_system_bars");
    set("android:windowLightStatusBar", "@bool/m3_light_system_bars");
    set("alertDialogTheme", "@style/AppAlertDialog");
    // React Native's Alert is an AppCompat AlertDialog: give it the Material 3 container, title and button styles.
    const styles = c.modResults.resources.style;
    if (!styles.some((s) => s.$.name === "AppAlertDialog")) {
      styles.push({
        $: { name: "AppAlertDialog", parent: "ThemeOverlay.Material3.Dialog.Alert" },
        item: [
          { $: { name: "android:windowBackground" }, _: "@drawable/m3_dialog_background" },
          { $: { name: "android:textColorPrimary" }, _: "@color/m3OnSurface" },
          { $: { name: "android:textColorSecondary" }, _: "@color/m3OnSurfaceVariant" },
        ],
      });
    }
    return c;
  });
};
