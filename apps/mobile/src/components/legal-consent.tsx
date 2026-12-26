import { i18n } from "@lingui/core";
import { Trans } from "@lingui/react/macro";
import * as WebBrowser from "expo-web-browser";
import { Text } from "react-native";
import { webUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";

/** The terms and privacy policy live on the web (/terms, /privacy); the app shows them in an in-app browser. */
export function openLegal(page: "terms" | "privacy") {
  void WebBrowser.openBrowserAsync(`${webUrl}/${page}?lang=${i18n.locale}`);
}

/** "By continuing, you agree to the Terms of Service and Privacy Policy" under the sign-in form. */
export function LegalConsent() {
  const c = useColors();
  const link = { color: c.label, textDecorationLine: "underline" } as const;
  return (
    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel, textAlign: "center", paddingHorizontal: 24 }}>
      <Trans>
        By continuing, you agree to the{" "}
        <Text accessibilityRole="link" style={link} onPress={() => openLegal("terms")}>
          Terms of Service
        </Text>{" "}
        and{" "}
        <Text accessibilityRole="link" style={link} onPress={() => openLegal("privacy")}>
          Privacy Policy
        </Text>
        .
      </Trans>
    </Text>
  );
}
