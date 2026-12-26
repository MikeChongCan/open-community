import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { Pressable, Text, type PressableProps } from "react-native";
import { formatNumber } from "@terminus/client";
import { useColors } from "@/lib/colors";
import { useFileOpener } from "@/lib/open-file";
import { RIPPLE } from "@/lib/style";

/**
 * A tappable file: it downloads and opens in the app, and the row says how far it has got. The caller draws the
 * row's look; `children` get the progress line to put where the row has room.
 */
export function FileRow({
  url,
  name,
  children,
  ...props
}: Omit<PressableProps, "children" | "onPress"> & { url: string; name?: string | null; children: (progress: ReactNode) => ReactNode }) {
  const { t } = useLingui();
  const c = useColors();
  const file = useFileOpener();
  const percent = file.progress === null ? null : formatNumber(file.progress, { style: "percent", maximumFractionDigits: 0 });
  return (
    <Pressable android_ripple={RIPPLE} accessibilityRole="button" accessibilityState={{ busy: percent !== null }} onPress={() => void file.open(url, name)} {...props}>
      {children(
        percent === null ? null : (
          <Text accessibilityLiveRegion="polite" style={{ fontSize: 13, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
            {t`Downloading ${percent}`}
          </Text>
        ),
      )}
    </Pressable>
  );
}
