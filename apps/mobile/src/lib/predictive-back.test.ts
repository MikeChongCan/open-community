import { expect, test } from "bun:test";

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the plugin is CommonJS, as Expo loads it
const { addBackCallback } = require("../../plugins/with-predictive-back.js") as { addBackCallback: (source: string) => string };

// The parts of the Expo template's MainActivity.kt that the plugin touches.
const template = `package com.helloworld

import android.os.Build
import android.os.Bundle

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  override fun invokeDefaultOnBackPressed() {
      super.invokeDefaultOnBackPressed()
  }
}
`;

test("the default back action runs with the app's own callback off, so the first screen can be left", () => {
  const out = addBackCallback(template);
  expect(out).toContain("onBackPressedDispatcher.addCallback(this, callback)");
  expect(out).toMatch(/invokeDefaultOnBackPressed\(\) \{\s*reactBack\?\.isEnabled = false\s*try \{\s*defaultBack\(\)\s*\} finally \{\s*reactBack\?\.isEnabled = true/);
  expect(out).toMatch(/private fun defaultBack\(\) \{\s*super\.invokeDefaultOnBackPressed\(\)/);
  expect(addBackCallback(out)).toBe(out);
});

test("a template without the back override fails the build instead of shipping the loop", () => {
  expect(() => addBackCallback(template.replace("invokeDefaultOnBackPressed()", "other()"))).toThrow("invokeDefaultOnBackPressed");
});
