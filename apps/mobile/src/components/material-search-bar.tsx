import { Pressable, TextInput, View } from "react-native";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";

/**
 * The Material 3 search bar: a 56dp pill on surfaceContainerHigh with a leading search icon, Body Large input and a
 * clear button once there is text.
 */
export function MaterialSearchBar({ value, onChangeText, onSubmit, placeholder = "搜索帖子、消息、成员、空间…", label = "搜索" }: { value: string; onChangeText: (v: string) => void; onSubmit?: (v: string) => void; placeholder?: string; label?: string }) {
  const c = useColors();
  return (
    <View style={{ height: 56, flexDirection: "row", alignItems: "center", gap: 16, paddingLeft: 16, paddingRight: 4, borderRadius: 28, backgroundColor: c.secondarySystemFill }}>
      <Symbol name="magnifyingglass" size={24} color={c.label} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        onSubmitEditing={(e) => onSubmit?.(e.nativeEvent.text)}
        placeholder={placeholder}
        placeholderTextColor={c.secondaryLabel}
        cursorColor={c.tint as string}
        returnKeyType="search"
        accessibilityLabel={label}
        style={{ flex: 1, height: 56, fontSize: 16, color: c.label }}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="清除" onPress={() => onChangeText("")} android_ripple={{ color: `${c.label as string}1F`, borderless: true, radius: 20 }} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
          <Symbol name="xmark" size={24} color={c.secondaryLabel} />
        </Pressable>
      ) : null}
    </View>
  );
}
