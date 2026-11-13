import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { orpc, fileSource } from "@/lib/api";
import { useColors, useSheetHeader } from "@/lib/colors";
import { closeScreen } from "@/lib/close-screen";
import { COMMUNITY_ROLE_LABELS, useJoinCommunity, useSwitchCommunity } from "@/lib/communities";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { Symbol } from "@/components/symbol";
import { Avatar, ListState } from "@/components/ui";

const LOGO = 40;

/**
 * 切换社区 on iOS, a page sheet: each community with its logo, name and address (the slug), a tint dot when something
 * is new there and a check on the one in use; below it the box to join another by invite code or link.
 */
export default function Communities() {
  const c = useColors();
  const sheet = useSheetHeader(true);
  const mine = useQuery(orpc.me.communities.queryOptions());
  const switching = useSwitchCommunity();
  const join = useJoinCommunity();
  const [text, setText] = useState("");
  const busy = switching.isPending || join.isPending;
  const items = mine.data?.items ?? [];
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: switching.isPending ? "正在切换…" : "切换社区", ...sheet }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button accessibilityLabel="完成" style={{ fontWeight: "600" }} onPress={closeScreen}>
          完成
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 16, paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
        <InsetGroup title="我的社区">
          {items.length === 0 ? (
            <ListState query={mine} />
          ) : (
            items.map((community, i) => {
              const active = community.id === mine.data?.activeCommunityId;
              const role = community.status === "pending" ? "等待审批" : COMMUNITY_ROLE_LABELS[community.role];
              return (
                <Cell
                  key={community.id}
                  accessibilityLabel={`${community.name}，${community.slug}，${active ? "当前，" : ""}${role}${community.hasUnread && !active ? "，有新内容" : ""}`}
                  leading={
                    community.logoUrl ? (
                      <View accessibilityElementsHidden style={{ width: LOGO, height: LOGO, borderRadius: 9, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.systemFill }}>
                        <Image source={fileSource(community.logoUrl)} style={{ width: LOGO, height: LOGO }} />
                      </View>
                    ) : (
                      <Avatar name={community.name} kind="space" size={LOGO} />
                    )
                  }
                  title={community.name}
                  subtitle={`${community.slug} · ${role}`}
                  trailing={
                    active ? (
                      <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} />
                    ) : community.hasUnread ? (
                      <View accessibilityElementsHidden style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: c.tint }} />
                    ) : undefined
                  }
                  inset={16 + LOGO + 12}
                  separator={i < items.length - 1}
                  onPress={busy || active ? undefined : () => switching.mutate(community.id)}
                />
              );
            })
          )}
        </InsetGroup>
        {switching.error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 32, marginTop: -16 }}>
            {switching.error.message}
          </Text>
        )}
        <InsetGroup title="加入社区" footer="输入邀请码或邀请链接，也可以输入社区的链接或标识。">
          <TextInput
            accessibilityLabel="邀请码或社区链接"
            value={text}
            onChangeText={setText}
            placeholder="邀请码或链接"
            placeholderTextColor={c.placeholderText}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={() => text.trim() && !busy && join.mutate(text)}
            style={{ minHeight: 44, paddingHorizontal: 16, fontSize: 17, color: c.label }}
          />
          <View style={{ height: 0.5, marginLeft: 16, backgroundColor: c.separator }} />
          <Pressable
            accessibilityRole="button"
            disabled={busy || !text.trim()}
            onPress={() => join.mutate(text)}
            style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, opacity: busy || !text.trim() ? 0.4 : pressed ? 0.6 : 1 })}
          >
            {join.isPending && <ActivityIndicator color={c.tint} />}
            <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.tint }}>
              {join.isPending ? "正在加入…" : "加入这个社区"}
            </Text>
          </Pressable>
        </InsetGroup>
        {join.error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 32, marginTop: -16 }}>
            {join.error.message}
          </Text>
        )}
      </ScrollView>
    </>
  );
}
