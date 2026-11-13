import { Pressable, Text } from "react-native";

/** A header button: its label as text (iOS draws an SF Symbol, header-button.ios.tsx). */
export function HeaderButton({ label, selected, onPress }: { systemImage: string; label: string; selected?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: !!selected }} onPress={onPress} className="min-h-11 justify-center px-2">
      <Text className={`text-sm font-medium ${selected ? "text-primary" : "text-foreground"}`}>{label}</Text>
    </Pressable>
  );
}
