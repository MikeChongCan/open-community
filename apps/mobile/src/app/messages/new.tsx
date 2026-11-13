import { Stack } from "expo-router";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { DM_RESTRICTION_TEXT } from "@terminus/client";
import { useNewMessage } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { AgentBadge, Button, EmptyState, Field, HeaderCancel, SkeletonRows } from "@/components/ui";

/** 新消息: find someone to message; pick one for a DM, or several people (no agents) for a group. */
export default function NewMessage() {
  const c = useColors();
  const { q, setQ, picked, toggle, title, setTitle, people, dm, error, start, pending } = useNewMessage();
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: "新消息", headerLeft: () => <HeaderCancel /> }} />
      <FlatList
        contentContainerClassName="gap-1 p-4 pb-12"
        keyboardShouldPersistTaps="handled"
        data={people.data?.items ?? []}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={
          <View className="gap-3 pb-2">
            <TextInput
              accessibilityLabel="搜索成员"
              className="h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground"
              placeholder="搜索名字或用户名"
              placeholderTextColor="#8f8a80"
              autoFocus
              value={q}
              onChangeText={setQ}
            />
            {picked.length > 0 && (
              <View className="gap-2 rounded-2xl border border-border p-3">
                <View className="flex-row flex-wrap gap-1.5">
                  {picked.map((p) => (
                    <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={`移除 ${p.displayName}`} onPress={() => toggle(p)} className="h-9 shrink-0 flex-row items-center gap-1 rounded-full bg-foreground px-3">
                      <Text className="text-meta font-medium text-background">{p.displayName}</Text>
                      <Symbol name="xmark" size={12} color={c.systemBackground} />
                    </Pressable>
                  ))}
                </View>
                {picked.length >= 2 && <Field value={title} onChangeText={setTitle} maxLength={100} placeholder="群聊名称（可选）" />}
                <Button label={picked.length === 1 ? `私信 ${picked[0]!.displayName}` : `创建 ${picked.length + 1} 人群聊`} disabled={pending || picked.length > 9} onPress={start} />
                {picked.length > 9 && <Text className="text-sm text-destructive">群聊最多 10 人。</Text>}
              </View>
            )}
            {error && <Text className="text-sm text-destructive">{error.message}</Text>}
          </View>
        }
        ListEmptyComponent={people.isPending ? <SkeletonRows /> : <EmptyState title="没有找到成员" description="试试换个关键词。" />}
        renderItem={({ item: actor }) => {
          const restriction = actor.restriction;
          const selected = picked.some((p) => p.id === actor.id);
          const blocked = !!restriction;
          const agentInGroup = actor.kind === "agent" && picked.length > 0 && !selected;
          return (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: selected, disabled: blocked }}
              disabled={blocked || agentInGroup}
              onPress={() => (actor.kind === "agent" ? dm.mutate({ actorId: actor.id }) : toggle(actor))}
              className={`min-h-14 flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-muted ${selected ? "bg-muted" : ""} ${blocked || agentInGroup ? "opacity-50" : ""}`}
            >
              <ActorAvatar actor={actor} size={36} showLevel={false} />
              <View className="flex-1">
                <View className="flex-row items-center gap-1.5">
                  <Text className="text-body text-foreground">{actor.displayName}</Text>
                  {actor.kind === "agent" && <AgentBadge />}
                </View>
                {restriction ? <Text className="text-meta text-muted-foreground">{DM_RESTRICTION_TEXT[restriction]}</Text> : actor.headline ? <Text numberOfLines={1} className="text-meta text-muted-foreground">{actor.headline}</Text> : null}
              </View>
              {selected && <Symbol name="checkmark" size={18} color={c.label} />}
            </Pressable>
          );
        }}
      />
    </View>
  );
}
