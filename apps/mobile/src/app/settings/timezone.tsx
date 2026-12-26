import { useLingui } from "@lingui/react/macro";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, View } from "react-native";
import { ListRow } from "@/components/ui";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { allTimeZones, zoneLabel } from "@/lib/time-zones";
import { zonePick } from "@/lib/zone-pick";

const ios = process.env.EXPO_OS === "ios";

/** "Choose time zone": every zone with its UTC offset, searchable by city or offset; the choice goes back to "Edit profile". */
export default function PickTimeZone() {
  const { t } = useLingui();
  const c = useColors();
  const [q, setQ] = useState("");
  const { zone: current } = useLocalSearchParams<{ zone?: string }>();
  const zones = useMemo(() => allTimeZones([current, Intl.DateTimeFormat().resolvedOptions().timeZone]), [current]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/\s+/g, "");
    if (!needle) return zones;
    return zones.filter((z) => `${z} ${zoneLabel(z)}`.toLowerCase().replace(/[\s_]+/g, "").includes(needle));
  }, [zones, q]);
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t`Choose time zone`,
          headerSearchBarOptions: { placeholder: t`Search by city or UTC offset`, autoCapitalize: "none", hideWhenScrolling: false, onChangeText: (e) => setQ(e.nativeEvent.text) },
        }}
      />
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        className="flex-1 bg-background"
        style={ios ? { backgroundColor: c.systemGroupedBackground } : undefined}
        data={shown}
        keyExtractor={(z) => z}
        initialNumToRender={24}
        renderItem={({ item: z }) => (
          <ListRow
            label={zoneLabel(z)}
            note={z}
            onPress={() => {
              haptics.selection();
              zonePick.set(z);
              router.back();
            }}
            right={z === current ? <Symbol name="checkmark" size={18} color={c.tint} weight="semibold" /> : <View />}
          />
        )}
      />
    </>
  );
}
