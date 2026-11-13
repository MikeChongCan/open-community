import * as WebBrowser from "expo-web-browser";
import { Text } from "react-native";
import { webUrl } from "@/lib/api";
import { useColors } from "@/lib/colors";

/** The terms and privacy policy live on the web (/terms, /privacy); the app shows them in an in-app browser. */
export function openLegal(page: "terms" | "privacy") {
  void WebBrowser.openBrowserAsync(`${webUrl}/${page}`);
}

/** 「继续即表示你同意《服务条款》和《隐私政策》」 under the sign-in form. */
export function LegalConsent() {
  const c = useColors();
  const link = { color: c.label, textDecorationLine: "underline" } as const;
  return (
    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel, textAlign: "center", paddingHorizontal: 24 }}>
      继续即表示你同意
      <Text accessibilityRole="link" style={link} onPress={() => openLegal("terms")}>
        《服务条款》
      </Text>
      和
      <Text accessibilityRole="link" style={link} onPress={() => openLegal("privacy")}>
        《隐私政策》
      </Text>
    </Text>
  );
}
