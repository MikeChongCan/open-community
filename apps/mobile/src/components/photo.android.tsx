import { Image as ExpoImage, type ImageProps as ExpoImageProps } from "expo-image";
import type { ComponentProps } from "react";
import type { Image as RNImage } from "react-native";
import { withUniwind } from "uniwind";

const Styled = withUniwind(ExpoImage);

type Props = Omit<ComponentProps<typeof RNImage>, "source" | "onLoad" | "resizeMode"> & Pick<ExpoImageProps, "source"> & {
  resizeMode?: "cover" | "contain" | "stretch" | "center";
  onLoad?: (e: { nativeEvent: { source: { width: number; height: number } } }) => void;
};

/**
 * A picture from a URL or `fileSource(…)`, with React Native's Image props. React Native's Android Image drops a source's
 * `headers` (the session cookie that private uploads need, so photos stayed gray); expo-image sends them.
 */
export function Image({ resizeMode = "cover", onLoad, source, className, ...rest }: Props) {
  return (
    <Styled
      {...(rest as object)}
      className={className}
      source={source}
      contentFit={resizeMode === "stretch" ? "fill" : resizeMode === "center" ? "none" : resizeMode}
      onLoad={onLoad && ((e) => onLoad({ nativeEvent: { source: { width: e.source.width, height: e.source.height } } }))}
    />
  );
}
