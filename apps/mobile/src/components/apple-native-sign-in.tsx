/** Native Sign in with Apple exists only on iOS (apple-native-sign-in.ios.tsx); elsewhere Apple goes through the browser. */
export function AppleNativeSignIn(_: { disabled?: boolean; onError: (message: string | null) => void; onBusy: (busy: boolean) => void }) {
  return null;
}
