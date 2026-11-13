import { DM_RESTRICTION_TEXT } from "@terminus/client";
import { Stack } from "expo-router";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { AgentBadge, EmptyState, Field, HeaderCancel, SkeletonRows } from "@/components/ui";
import { useNewMessage } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

const AVATAR = 40;

/** 新消息 on iOS: the system search field in the bar, people as a plain list, picked people as tokens, the action in the bar. */
export default function NewMessage() {
  const c = useColors();
  const { setQ, picked, toggle, title, setTitle, people, dm, error, start, pending } = useNewMessage();
  const action = picked.length === 1 ? "私信" : "创建群聊";
  return (
    <>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "新消息",
          headerLeft: () => <HeaderCancel />,
          headerSearchBarOptions: {
            placeholder: "搜索名字或用户名",
            autoCapitalize: "none",
            autoFocus: true,
            hideWhenScrolling: false,
            hideNavigationBar: false,
            obscureBackground: false,
            placement: "stacked",
            onChangeText: (e) => setQ(e.nativeEvent.text),
          },
        }}
      />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button
          hidden={picked.length === 0}
          disabled={pending || picked.length > 9}
          variant="prominent"
          tintColor={c.tint}
          accessibilityLabel={picked.length === 1 ? `私信 ${picked[0]!.displayName}` : `创建 ${picked.length + 1} 人群聊`}
          onPress={() => { haptics.selection(); start(); }}
        >
          {action}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
      <FlatList
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        style={{ flex: 1, backgroundColor: c.systemBackground }}
        contentContainerStyle={{ paddingBottom: 32 }}
        data={people.data?.items ?? []}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={
          picked.length > 0 || error ? (
            <View style={{ gap: 10, paddingVertical: 10 }}>
              {picked.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }} keyboardShouldPersistTaps="handled">
                  {picked.map((p) => (
                    <Pressable
                      key={p.id}
                      accessibilityRole="button"
                      accessibilityLabel={`移除 ${p.displayName}`}
                      onPress={() => { haptics.selection(); toggle(p); }}
                      style={({ pressed }) => ({ height: 32, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 12, paddingRight: 8, borderRadius: 16, borderCurve: "continuous", backgroundColor: c.tint, opacity: pressed ? 0.7 : 1 })}
                    >
                      <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "500", color: "#FFFFFF" }}>{p.displayName}</Text>
                      <Symbol name="xmark.circle.fill" size={16} color="rgba(255,255,255,0.8)" />
                    </Pressable>
                  ))}
                </ScrollView>
              )}
              {picked.length >= 2 && (
                <View style={{ paddingHorizontal: 16 }}>
                  <Field value={title} onChangeText={setTitle} maxLength={100} placeholder="群聊名称（可选）" />
                </View>
              )}
              {picked.length > 9 && <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 16, fontSize: 13, color: c.destructive }}>群聊最多 10 人。</Text>}
              {error && <Text dynamicTypeRamp="footnote" style={{ paddingHorizontal: 16, fontSize: 13, color: c.destructive }}>{error.message}</Text>}
            </View>
          ) : null
        }
        ItemSeparatorComponent={() => <View style={{ marginLeft: 16 + AVATAR + 12, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
        ListEmptyComponent={people.isPending ? <SkeletonRows /> : <EmptyState icon="magnifyingglass" title="没有找到成员" description="试试换个关键词。" />}
        renderItem={({ item: actor }) => {
          const restriction = actor.restriction;
          const selected = picked.some((p) => p.id === actor.id);
          const agent = actor.kind === "agent";
          const disabled = !!restriction || (agent && picked.length > 0 && !selected);
          return (
            <Pressable
              accessibilityRole={agent ? "button" : "checkbox"}
              accessibilityState={{ checked: agent ? undefined : selected, disabled }}
              disabled={disabled}
              onPress={() => {
                haptics.selection();
                if (agent) dm.mutate({ actorId: actor.id });
                else toggle(actor);
              }}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingHorizontal: 16, paddingVertical: 8, opacity: disabled ? 0.4 : 1, backgroundColor: pressed ? c.systemFill : c.systemBackground })}
            >
              <ActorAvatar actor={actor} size={AVATAR} showLevel={false} />
              <View style={{ flex: 1, gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text numberOfLines={1} dynamicTypeRamp="body" style={{ flexShrink: 1, fontSize: 17, color: c.label }}>{actor.displayName}</Text>
                  {agent && <AgentBadge />}
                </View>
                {restriction ? (
                  <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{DM_RESTRICTION_TEXT[restriction]}</Text>
                ) : actor.headline ? (
                  <Text numberOfLines={1} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{actor.headline}</Text>
                ) : null}
              </View>
              {agent ? (
                <Symbol name="chevron.right" size={13} weight="semibold" color={c.tertiaryLabel} />
              ) : (
                <Symbol name={selected ? "checkmark.circle.fill" : "circle"} size={22} color={selected ? c.tint : c.tertiaryLabel} />
              )}
            </Pressable>
          );
        }}
      />
    </>
  );
}
