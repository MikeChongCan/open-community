import "@/lib/plural-rules";
import "@/lib/intl-locales";
import { applyMemberLocale, restoreLocale, useLocale } from "@/lib/i18n";
import "../global.css";
import { followSavedTimeZone } from "@terminus/client";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { useLingui } from "@lingui/react/macro";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { router, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { useUniwind } from "uniwind";
import { authClient, orpc } from "@/lib/api";
import { NetworkBanner } from "@/components/network-banner";
import { DialogHost } from "@/components/dialog-host";
import { useChatEvents } from "@/lib/chat-events";
import { drafts } from "@/lib/draft-store";
import { clearSavedCache, restoreAndPersist, wireOnlineAndFocus } from "@/lib/offline";
import { usePushNotifications } from "@/lib/push";
import { useTimezoneSync } from "@/lib/timezone-sync";
import { brandStore, loadTheme, serif, useTokens } from "@/lib/theme";
import { useNavColors, useNavTheme } from "@/lib/colors";
import { applyMaterialTheme } from "@/lib/material";

// Android: Material 3 color roles for the design tokens (no-op elsewhere). After global.css, which resets them.
applyMaterialTheme(brandStore.get());

// A screen opened from a push or a link still has the tabs to go back to.
export const unstable_settings = { anchor: "(tabs)" };

/** While an active member is signed in: the live chat stream and (native builds) push notifications, on every screen. */
function Live() {
  const session = authClient.useSession();
  const me = useQuery({ ...orpc.me.get.queryOptions(), enabled: !!session.data, retry: false });
  const active = !!session.data && me.data?.status === "active";
  useChatEvents(active ? me.data?.communityId : undefined);
  const memberId = me.data?.id;
  const userId = session.data?.user.id;
  useEffect(() => drafts.open(userId ?? null, memberId ?? null), [userId, memberId]);
  // The member's own language (profile) wins over this device's; follows changes made on another device.
  const memberLanguage = me.data?.memberLanguage;
  const language = me.data?.language;
  useEffect(() => {
    if (language !== undefined) void applyMemberLocale(memberLanguage ?? null, language);
  }, [memberLanguage, language]);
  // The brand colour is the one of the community the session works in, and goes with the session.
  const about = useQuery({ ...orpc.community.about.queryOptions(), enabled: active });
  const communityId = session.data ? me.data?.communityId : undefined;
  const brandColor = active ? about.data?.brandColor : undefined;
  useEffect(() => {
    if (communityId) brandStore.show(communityId, brandColor);
  }, [communityId, brandColor]);
  // An error is no answer (offline): only a session known to be gone resets it.
  const signedOut = !session.isPending && !session.data && !session.error;
  useEffect(() => {
    if (signedOut) brandStore.reset();
  }, [signedOut]);
  useTimezoneSync(active ? me.data : undefined);
  usePushNotifications(active);
  return null;
}

// An expired session sends the user back to sign in; someone awaiting approval or banned sees the pending screen.
const onError = (error: unknown) => {
  if ((error as { status?: number }).status === 401) {
    queryClient.clear();
    clearSavedCache();
    brandStore.reset();
    router.replace("/login");
  }
  const code = (error as { code?: string }).code;
  if (code === "PENDING_APPROVAL" || code === "BANNED") router.replace("/pending");
};
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  // Mutations run even offline (and fail at once with a clear message) instead of waiting for a connection that may never come.
  defaultOptions: { mutations: { networkMode: "always" }, queries: { staleTime: 30_000, retry: (count, error) => ![401, 403, 404].includes((error as { status?: number }).status ?? 0) && count < 2 } },
});

wireOnlineAndFocus();
// Every date and time on screen is in the member's saved zone (`me.timezone`).
followSavedTimeZone(queryClient, orpc.me.get.queryKey());

const formSheet = { presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true } as const;
// A screen on black: iOS takes the status bar's style from the screen itself, so it is set here or not at all.
const onBlack = { presentation: "fullScreenModal", headerShown: false, contentStyle: { backgroundColor: "#000" }, ...(process.env.EXPO_OS === "ios" ? { statusBarStyle: "light" as const } : {}) } as const;

export default function RootLayout() {
  return (
    <I18nProvider i18n={i18n}>
      <AppRoot />
    </I18nProvider>
  );
}

function AppRoot() {
  const { t: tr } = useLingui();
  const t = useTokens();
  // Labels the API translates (notification types, reactions, levels) are refetched in the new language.
  const locale = useLocale();
  const firstLocale = useRef(locale);
  useEffect(() => {
    if (locale !== firstLocale.current) void queryClient.invalidateQueries();
  }, [locale]);
  const nav = useNavColors();
  const navTheme = useNavTheme();
  const dark = useUniwind().theme === "dark";
  const ios = process.env.EXPO_OS === "ios";
  useEffect(() => void loadTheme(), []);
  // The saved cache is read before the first screen so a cold start offline already has data, and the saved brand colour
  // so it does not start on the default one.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let stop = () => {};
    let alive = true;
    void restoreLocale();
    void Promise.all([restoreAndPersist(queryClient), brandStore.restore()]).then(([dispose]) => {
      if (alive) {
        stop = dispose;
        setRestored(true);
      } else dispose();
    });
    return () => {
      alive = false;
      stop();
    };
  }, []);
  if (!restored) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <Live />
        {/* Android draws edge to edge: the status bar icons follow the app theme (dark on light, light on dark). */}
        {process.env.EXPO_OS === "android" ? <StatusBar style={dark ? "light" : "dark"} /> : null}
        <ThemeProvider value={navTheme}>
          <Stack
            screenOptions={{
              // Screens turn their header on; iOS uses system colors and native title typography.
              headerShown: false,
              // Navigator colors must be strings (never PlatformColor). The bar background is set explicitly so it follows
              // the app's Appearance choice, not the system trait, when the member forces light or dark.
              headerStyle: { backgroundColor: nav.background },
              headerShadowVisible: false,
              headerTintColor: nav.label,
              // Android: the Material 3 top app bar title (Title Large, 22sp, system sans).
              headerTitleStyle: ios
                ? { fontWeight: "600", fontSize: 17, color: nav.label }
                : process.env.EXPO_OS === "android"
                  ? { fontWeight: "400", fontSize: 22, color: t.foreground }
                  : { fontFamily: serif, fontWeight: "600", fontSize: 18, color: t.foreground },
              ...(ios ? { headerLargeTitleStyle: { color: nav.label } } : {}),
              headerBackTitle: tr`Back`,
              ...(ios ? { headerBackButtonDisplayMode: "minimal" as const } : {}),
              contentStyle: { backgroundColor: nav.background },
            }}
          >
            {/* Sheets are declared here: a screen setting its own presentation after it was pushed loses its header on iOS. */}
            {/* Posting is long writing: the full page sheet (iOS "modal" = UIModalPresentationPageSheet) with Cancel / Post in its
                navigation bar. A formSheet with a header and a flex: 1 scrolling body lays the body out at zero height on iOS. */}
            {/* A live room is immersive; leaving goes through Leave instead of an accidental swipe. */}
            <Stack.Screen name="live/[eventId]" options={{ ...onBlack, animation: ios ? undefined : "slide_from_bottom", gestureEnabled: false }} />
            <Stack.Screen name="compose" options={{ presentation: "modal", headerShown: true }} />
            {/* A tapped picture, full screen on black. */}
            <Stack.Screen name="picture" options={{ ...onBlack, animation: "fade" }} />
            {/* Community switcher sheet: the system material, sized to its content. */}
            <Stack.Screen name="communities" options={{ presentation: "formSheet", headerShown: false, sheetGrabberVisible: ios, sheetAllowedDetents: "fitToContents", contentStyle: { backgroundColor: ios ? "transparent" : nav.sheetBackground } }} />
            <Stack.Screen name="events/new" options={{ presentation: "modal", headerShown: true }} />
            <Stack.Screen name="messages/new" options={{ presentation: "modal", headerShown: true }} />
            {/* Small forms are native sheets sized to their content (iOS: a sheet with a grabber; Android: a bottom sheet).
                Long writing uses a page sheet whose body scrolls above the keyboard. */}
            <Stack.Screen name="report" options={formSheet} />
            <Stack.Screen name="sheet" options={formSheet} />
            <Stack.Screen name="sheet-page" options={{ presentation: "modal" }} />
          </Stack>
        </ThemeProvider>
        <NetworkBanner />
        {/* Android: the Material 3 dialog behind confirmAction / notice (nothing elsewhere). */}
        <DialogHost />
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
