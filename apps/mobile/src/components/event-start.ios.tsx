import { Trans } from "@lingui/react/macro";

import { DatePicker } from "@expo/ui/swift-ui";
import { environment, tint } from "@expo/ui/swift-ui/modifiers";
import { viewerTimeZone } from "@terminus/client";
import { StyleSheet, Text, View } from "react-native";
import { useColors } from "@/lib/colors";
import { useHostColorScheme, useTokens } from "@/lib/theme";
import { InlineHost } from "@/components/inline-host";

export { defaultEventStart } from "./event-start-default";

/**
 * When the event starts, with the system date and time picker (compact: tap the date or the time), as one cell of
 * an inset group (the screen gives the group); the error under it in red.
 */
export function EventStart({ value, onChange, error }: { value: Date | null; onChange: (d: Date | null) => void; error?: string | null }) {
  const tokens = useTokens();
  const c = useColors();
  const hostScheme = useHostColorScheme();
  return (
    <View style={{ backgroundColor: c.secondarySystemGroupedBackground }}>
      <View style={{ minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 16 }}>
        <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
          <Trans context="event">Starts</Trans>
        </Text>
        <InlineHost matchContents colorScheme={hostScheme}>
          <DatePicker selection={value ?? undefined} range={{ start: new Date() }} displayedComponents={["date", "hourAndMinute"]} onDateChange={onChange} modifiers={[tint(tokens.primary), environment("timeZone", viewerTimeZone())]} />
        </InlineHost>
      </View>
      {error && (
        <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 16, paddingBottom: 10 }}>
          {error}
        </Text>
      )}
      <View style={{ position: "absolute", left: 16, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />
    </View>
  );
}
