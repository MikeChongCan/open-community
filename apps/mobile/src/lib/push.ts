import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
// Named import: eslint-plugin-import cannot see enums in expo-notifications' compiled namespace.
import { AndroidImportance } from "expo-notifications";
import { router } from "expo-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { Linking, Platform } from "react-native";
import { client } from "./api";
import { pushHref } from "./links";
import { openUnlessLive } from "./live-guard";
import { t } from "@lingui/core/macro";

// Notifications that arrive while the app is open still show as a banner.
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
});

let registered: string | null = null;

/**
 * Get this device's Expo push token and register it for the signed-in member. Asks for permission only with `ask`
 * (the member chose to turn push on); on sign-in it registers silently when permission was already given, so the
 * system prompt never appears out of context.
 */
export async function registerPushToken(ask = false) {
  if (Platform.OS === "web") return null;
  try {
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync("default", { name: t`Notifications`, importance: AndroidImportance.DEFAULT });
    }
    let { status, canAskAgain } = await Notifications.getPermissionsAsync();
    if (status !== "granted" && ask && canAskAgain) ({ status } = await Notifications.requestPermissionsAsync());
    if (status !== "granted") return null;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    const { data: token } = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    await client.notifications.registerPushToken({ token, platform: Platform.OS === "ios" ? "ios" : "android" });
    registered = token;
    return token;
  } catch (error) {
    // No push without an EAS project id or on a simulator; the app works without it.
    console.warn("push registration skipped", error);
    return null;
  }
}

type PushPermission = "granted" | "undetermined" | "denied" | null;

/**
 * Whether this device may show push notifications, and a way to turn them on: the system prompt the first time,
 * the app's page in Settings after the member said no. null while unknown (and on the web).
 */
export function usePushPermission() {
  const [status, setStatus] = useState<PushPermission>(null);
  const refresh = useCallback(() => {
    if (Platform.OS === "web") return;
    Notifications.getPermissionsAsync()
      .then((p) => setStatus(p.status === "granted" ? "granted" : p.canAskAgain ? "undetermined" : "denied"))
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);
  const enable = useCallback(async () => {
    if (status === "denied") return Linking.openSettings();
    await registerPushToken(true);
    refresh();
  }, [status, refresh]);
  return { status, enable };
}

/** On sign-out the device stops receiving this member's notifications. */
export async function unregisterPushToken() {
  if (!registered) return;
  await client.notifications.unregisterPushToken({ token: registered }).catch(() => {});
  registered = null;
}

/**
 * Open what a tapped notification is about, and mark it read. A notification from another of the member's
 * communities switches to it first (the cache belonged to the previous one).
 */
async function openResponse(response: Notifications.NotificationResponse, queryClient: QueryClient) {
  const data = response.notification.request.content.data ?? {};
  if (typeof data.communityId === "string") {
    const mine = await client.me.communities().catch(() => null);
    if (mine && mine.activeCommunityId !== data.communityId && mine.items.some((c) => c.id === data.communityId)) {
      await client.me.switchCommunity({ communityId: data.communityId });
      await queryClient.resetQueries();
    }
  }
  if (typeof data.notificationId === "string") client.notifications.markRead({ ids: [data.notificationId] }).catch(() => {});
  openUnlessLive(() => router.push(pushHref(data)));
}

let handledLaunch = false;

/**
 * After sign-in: register the device, and open what a tapped notification is about, including the one that started
 * the app from a cold start.
 */
export function usePushNotifications(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled || Platform.OS === "web") return;
    registerPushToken();
    if (!handledLaunch) {
      handledLaunch = true;
      Notifications.getLastNotificationResponseAsync()
        .then((response) => response && openResponse(response, queryClient))
        .catch(() => {});
    }
    const sub = Notifications.addNotificationResponseReceivedListener((response) => void openResponse(response, queryClient).catch(() => {}));
    return () => sub.remove();
  }, [enabled, queryClient]);
}
