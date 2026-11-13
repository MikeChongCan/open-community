import "@/lib/intl-locales";
import "../global.css";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { authClient, orpc } from "@/lib/api";
import { NetworkBanner } from "@/components/network-banner";
import { DialogHost } from "@/components/dialog-host";
import { useChatEvents } from "@/lib/chat-events";
import { clearSavedCache, restoreAndPersist, wireOnlineAndFocus } from "@/lib/offline";
import { usePushNotifications } from "@/lib/push";
import { loadTheme, serif, useTokens } from "@/lib/theme";
import { useColors, useNavColors } from "@/lib/colors";
import { applyMaterialTheme } from "@/lib/material";

// Android: Material 3 color roles for the design tokens (no-op elsewhere). After global.css, which resets them.
applyMaterialTheme();

// A screen opened from a push or a link still has the tabs to go back to.
export const unstable_settings = { initialRouteName: "(tabs)" };

/** While an active member is signed in: the live chat stream and (native builds) push notifications, on every screen. */
function Live() {
  const session = authClient.useSession();
  const me = useQuery({ ...orpc.me.get.queryOptions(), enabled: !!session.data, retry: false });
  const active = !!session.data && me.data?.status === "active";
  useChatEvents(active ? me.data?.communityId : undefined);
  usePushNotifications(active);
  return null;
}

// An expired session sends the user back to sign in; someone awaiting approval or banned sees the pending screen.
const onError = (error: unknown) => {
  if ((error as { status?: number }).status === 401) {
    queryClient.clear();
    clearSavedCache();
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

const formSheet = { presentation: "formSheet", sheetAllowedDetents: "fitToContents", sheetGrabberVisible: true } as const;

export default function RootLayout() {
  const t = useTokens();
  const c = useColors();
  const nav = useNavColors();
  const ios = process.env.EXPO_OS === "ios";
  useEffect(() => void loadTheme(), []);
  // The saved cache is read before the first screen so a cold start offline already has data.
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    let stop = () => {};
    let alive = true;
    void restoreAndPersist(queryClient).then((dispose) => {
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
        {process.env.EXPO_OS === "android" ? <StatusBar style="auto" /> : null}
        <Stack
          screenOptions={{
            // Screens turn their header on; iOS uses system colors and native title typography.
            headerShown: false,
            // Navigator colors must be strings (never PlatformColor). The bar background is set explicitly so it follows
            // the app's 外观 choice, not the system trait, when the member forces light or dark.
            headerStyle: { backgroundColor: nav.background },
            headerShadowVisible: false,
            headerTintColor: ios ? c.tint : t.foreground,
            // Android: the Material 3 top app bar title (Title Large, 22sp, system sans).
            headerTitleStyle: ios
              ? { fontWeight: "600", fontSize: 17, color: nav.label }
              : process.env.EXPO_OS === "android"
                ? { fontWeight: "400", fontSize: 22, color: t.foreground }
                : { fontFamily: serif, fontWeight: "600", fontSize: 18, color: t.foreground },
            headerBackTitle: "返回",
            ...(ios ? { headerBackButtonDisplayMode: "minimal" as const } : {}),
            contentStyle: { backgroundColor: nav.background },
          }}
        >
          {/* Sheets are declared here: a screen setting its own presentation after it was pushed loses its header on iOS. */}
          {/* 发帖 is long writing: the full page sheet (iOS "modal" = UIModalPresentationPageSheet) with 取消 / 发布 in its
              navigation bar. A formSheet with a header and a flex: 1 scrolling body lays the body out at zero height on iOS. */}
          {/* A live room is immersive; leaving goes through 离开 instead of an accidental swipe. */}
          <Stack.Screen name="live/[eventId]" options={{ presentation: "fullScreenModal", headerShown: false, animation: ios ? undefined : "slide_from_bottom", contentStyle: { backgroundColor: "#000" }, gestureEnabled: false }} />
          <Stack.Screen name="compose" options={{ presentation: "modal", headerShown: true }} />
          {/* 切换社区 is a page sheet on iOS (communities.ios.tsx); Android keeps its pushed screen. */}
          {ios ? <Stack.Screen name="communities" options={{ presentation: "modal", headerShown: true }} /> : null}
          <Stack.Screen name="events/new" options={{ presentation: "modal", headerShown: true }} />
          <Stack.Screen name="messages/new" options={{ presentation: "modal", headerShown: true }} />
          {/* Small forms are native sheets sized to their content (iOS: a sheet with a grabber; Android: a bottom sheet).
              Long writing uses a page sheet whose body scrolls above the keyboard. */}
          <Stack.Screen name="report" options={formSheet} />
          <Stack.Screen name="sheet" options={formSheet} />
          <Stack.Screen name="sheet-page" options={{ presentation: "modal" }} />
        </Stack>
        <NetworkBanner />
        {/* Android: the Material 3 dialog behind confirmAction / notice (nothing elsewhere). */}
        <DialogHost />
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
