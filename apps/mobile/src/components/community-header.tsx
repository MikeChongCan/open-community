import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { Symbol } from "@/components/symbol";
import { fileSource, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useM3 } from "@/lib/theme";

/** The community name at the top of 首页; members of several communities tap it to switch or join another. */
export function CommunityHeader() {
  const c = useColors();
  const on = useM3()?.onPrimary ?? "#fff";
  const about = useQuery(orpc.community.about.queryOptions());
  const mine = useQuery(orpc.me.communities.queryOptions());
  if (!about.data) return null;
  const several = (mine.data?.items.length ?? 0) > 1;
  const { name, logoUrl } = about.data;
  const content = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}>
      {logoUrl ? (
        <Image source={fileSource(logoUrl)} style={{ width: 28, height: 28, borderRadius: 7 }} />
      ) : (
        <View style={{ width: 28, height: 28, borderRadius: 7, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: on }}>{name.slice(0, 1)}</Text>
        </View>
      )}
      <Text numberOfLines={1} dynamicTypeRamp="headline" style={{ flexShrink: 1, fontSize: 17, fontWeight: "600", color: c.label }}>
        {name}
      </Text>
      {several && <Symbol name="chevron.up.chevron.down" size={13} weight="semibold" color={c.secondaryLabel} />}
    </View>
  );
  if (!several) return <View accessibilityRole="header">{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}，切换社区`}
      onPress={() => { haptics.selection(); router.push("/communities"); }}
      style={({ pressed }) => ({ alignSelf: "flex-start", opacity: pressed ? 0.6 : 1 })}
    >
      {content}
    </Pressable>
  );
}
