import { View, type ColorValue } from "react-native";

/**
 * A small ring filled clockwise from the top. Drawn with views: each half of the ring turns into place behind a clip
 * of its side.
 */
export function ProgressRing({ progress, size = 28, width = 3, color, track }: { progress: number; size?: number; width?: number; color: ColorValue; track: ColorValue }) {
  const half = size / 2;
  const angle = Math.max(0, Math.min(1, progress)) * 360;
  const ring = { width: size, height: size, borderRadius: half, borderWidth: width };
  const side = (at: "left" | "right", turn: number) => (
    <View style={{ position: "absolute", top: 0, [at]: 0, width: half, height: size, overflow: "hidden" }}>
      <View style={{ position: "absolute", top: 0, [at]: 0, width: size, height: size, transform: [{ rotate: `${turn}deg` }] }}>
        {/* The half ring that sits on the other side until it turns into this one. */}
        <View style={{ position: "absolute", top: 0, [at === "right" ? "left" : "right"]: 0, width: half, height: size, overflow: "hidden" }}>
          <View style={[ring, { position: "absolute", top: 0, [at === "right" ? "left" : "right"]: 0, borderColor: color }]} />
        </View>
      </View>
    </View>
  );
  return (
    <View style={{ width: size, height: size }}>
      <View style={[ring, { borderColor: track }]} />
      {side("right", Math.min(angle, 180))}
      {side("left", Math.max(angle - 180, 0))}
    </View>
  );
}
