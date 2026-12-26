import { useLingui } from "@lingui/react/macro";
import * as AppleAuthentication from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import { useEffect, useState } from "react";
import { useColorScheme } from "react-native";
import { authErrorMessage } from "@terminus/client";
import { authClient } from "@/lib/api";

/**
 * Sign in with Apple in the iOS app: the system sheet, then Apple's ID token goes to the server, which checks it
 * against the app's bundle ID (no browser, no Services ID). A random nonce ties the token to this attempt: Apple signs
 * its SHA-256, the server is sent the original.
 */
export function AppleNativeSignIn({ disabled, onError, onBusy }: { disabled?: boolean; onError: (message: string | null) => void; onBusy: (busy: boolean) => void }) {
  const scheme = useColorScheme();
  const { t } = useLingui();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    AppleAuthentication.isAvailableAsync().then(setAvailable, () => setAvailable(false));
  }, []);
  if (!available) return null;

  async function signIn() {
    onError(null);
    const nonce = Crypto.randomUUID();
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [AppleAuthentication.AppleAuthenticationScope.FULL_NAME, AppleAuthentication.AppleAuthenticationScope.EMAIL],
        nonce: await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce),
      });
      if (!credential.identityToken) return onError(t`Apple didn't return sign-in credentials. Please try again.`);
      onBusy(true);
      // Apple sends the name only the first time someone signs in to this app.
      const name = credential.fullName?.givenName || credential.fullName?.familyName ? { firstName: credential.fullName?.givenName ?? "", lastName: credential.fullName?.familyName ?? "" } : undefined;
      const result = await authClient.signIn.social({ provider: "apple", idToken: { token: credential.identityToken, nonce, ...(name ? { user: { name } } : {}) } as never });
      onBusy(false);
      if (result.error) onError(authErrorMessage(result.error, t`Apple sign-in failed. Please try again.`));
    } catch (error) {
      onBusy(false);
      if ((error as { code?: string }).code === "ERR_REQUEST_CANCELED") return;
      onError(t`Apple sign-in failed. Please try again.`);
    }
  }

  return (
    <AppleAuthentication.AppleAuthenticationButton
      buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
      buttonStyle={scheme === "dark" ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
      cornerRadius={22}
      style={{ height: 44, opacity: disabled ? 0.4 : 1 }}
      onPress={() => !disabled && signIn()}
    />
  );
}
