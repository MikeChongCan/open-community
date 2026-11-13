import { router } from "expo-router";

/**
 * Close the screen on top: back when there is something behind it, else the home tab. A screen can be the first and
 * only route (the app restored into a sheet, a deep link), and `router.back()` then raises "GO_BACK was not handled"
 * and leaves the person stuck.
 */
export function closeScreen() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}
