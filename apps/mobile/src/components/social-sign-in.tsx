import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Platform, Text, View } from "react-native";
import { authErrorMessage, type SignInProviders } from "@terminus/client";
import { AppleNativeSignIn } from "@/components/apple-native-sign-in";
import { Button } from "@/components/ui";
import { authClient, baseUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { Trans, useLingui } from "@lingui/react/macro";

const ios = process.env.EXPO_OS === "ios";

/**
 * "Continue with Google" and "Continue with Apple" under the sign-in form, only for the providers an admin has configured.
 * Google (and Apple outside iOS) open the provider's page in an in-app browser that returns to the app signed in;
 * on iOS, Apple uses the system sheet when the server knows the app's bundle ID, and Google shows only alongside it.
 */
export function SocialSignIn({ onError }: { onError: (message: string | null) => void }) {
  const { t } = useLingui();
  const c = useColors();
  const [busy, setBusy] = useState(false);
  const providers = useQuery({
    queryKey: ["public", "sign-in-providers"],
    queryFn: async (): Promise<SignInProviders> => {
      const res = await fetch(`${baseUrl}/api/public/sign-in-providers`);
      return res.ok ? res.json() : { google: false, apple: false, appleNative: false };
    },
    staleTime: 60_000,
    retry: false,
  }).data;
  const appleNative = ios && !!providers?.appleNative;
  const appleBrowser = !appleNative && !!providers?.apple;
  // App Store 4.8: an iOS app that offers Google must offer Sign in with Apple too, so Google waits for it.
  const google = !!providers?.google && (!ios || appleNative || appleBrowser);
  if (!google && !appleNative && !appleBrowser) return null;

  async function browser(provider: "google" | "apple") {
    onError(null);
    setBusy(true);
    try {
      // The Expo plugin opens the page and brings the session back through terminus://. A failed sign-in redirects to
      // errorCallbackURL: Android opens /login?error=…; on iOS the auth session hands that URL (with an expired state
      // cookie) to the plugin, which keeps it for us (patches/@better-auth%2Fexpo@1.7.7.patch) instead of dropping it.
      const holder = globalThis as { __betterAuthExpoResultURL?: string };
      holder.__betterAuthExpoResultURL = undefined;
      const result = await authClient.signIn.social({ provider, callbackURL: "/", errorCallbackURL: "/login" });
      const returned = holder.__betterAuthExpoResultURL;
      holder.__betterAuthExpoResultURL = undefined;
      const failed = returned ? new URL(returned).searchParams : null;
      if (result.error) {
        onError(authErrorMessage(result.error, t`Couldn't sign in with that account. Try again.`));
      } else if (Platform.OS === "ios" && failed?.get("error")) {
        onError(authErrorMessage({ code: failed.get("error")!, message: failed.get("error_description") ?? undefined }, t`Couldn't sign in with that account. Try again.`));
      }
    } catch (error) {
      onError(authErrorMessage(error instanceof Error ? { message: error.message } : {}, t`Couldn't sign in with that account. Try again.`));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={{ flex: 1, height: 0.5, backgroundColor: c.separator }} />
        <Text style={{ fontSize: 13, color: c.secondaryLabel }}>
          <Trans context="sign-in divider">or</Trans>
        </Text>
        <View style={{ flex: 1, height: 0.5, backgroundColor: c.separator }} />
      </View>
      {appleNative && <AppleNativeSignIn disabled={busy} onError={onError} onBusy={setBusy} />}
      {google && <Button variant="outline" label={t`Continue with Google`} disabled={busy} onPress={() => browser("google")} />}
      {appleBrowser && <Button variant="outline" label={t`Continue with Apple`} disabled={busy} onPress={() => browser("apple")} />}
    </View>
  );
}
