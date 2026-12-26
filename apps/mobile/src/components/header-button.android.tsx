import { Pressable, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { useM3 } from "@/lib/theme";

/** Standard Material 3 48 dp top-bar icon button with state-layer ripple (no iOS glass circles). */
export function HeaderButton({ systemImage, label, selected, onPress }: { systemImage: string; label: string; selected?: boolean; onPress: () => void }) {
  const m = useM3()!;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!selected }}
      onPress={onPress}
      android_ripple={{ color: `${m.onSurface}1F`, borderless: true, radius: 22 }}
      style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
    >
      <View
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: selected ? m.secondaryContainer : "transparent",
        }}
      >
        <Symbol name={systemImage} size={24} color={selected ? m.onSecondaryContainer : m.onSurface} />
      </View>
    </Pressable>
  );
}
