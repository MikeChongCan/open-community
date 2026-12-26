import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { FlatList, Pressable, Text, TextInput, View } from "react-native";
import { DM_RESTRICTION_TEXT } from "@terminus/client";
import { useNewMessage } from "@/lib/chat-screens";
import { useColors } from "@/lib/colors";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { AgentBadge, Button, EmptyState, Field, HeaderCancel, SkeletonRows } from "@/components/ui";

/** New message: find someone to message; pick one for a DM, or several people (no agents) for a group. */
export default function NewMessage() {
  const { t } = useLingui();
  const c = useColors();
  const { q, setQ, picked, toggle, title, setTitle, people, dm, error, start, pending } = useNewMessage();
  const first = picked[0]?.displayName ?? "";
  const size = picked.length + 1;
  const startLabel = picked.length === 1 ? t`Message ${first}` : plural(size, { one: "Create a group chat with # person", other: "Create a group chat with # people" });
  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: t`New message`, headerLeft: () => <HeaderCancel /> }} />
      <FlatList
        contentContainerClassName="gap-1 p-4 pb-12"
        keyboardShouldPersistTaps="handled"
        data={people.data?.items ?? []}
        keyExtractor={(p) => p.id}
        ListHeaderComponent={
          <View className="gap-3 pb-2">
            <TextInput
              accessibilityLabel={t`Search members`}
              className="h-11 rounded-lg border border-input bg-background px-3 text-body text-foreground"
              placeholder={t`Search by name or username`}
              placeholderTextColor="#8f8a80"
              autoFocus
              value={q}
              onChangeText={setQ}
            />
            {picked.length > 0 && (
              <View className="gap-2 rounded-xl border border-border p-3">
                <View className="flex-row flex-wrap gap-1.5">
                  {picked.map((p) => (
                    <Pressable key={p.id} accessibilityRole="button" accessibilityLabel={t`Remove ${p.displayName}`} onPress={() => toggle(p)} className="h-9 shrink-0 flex-row items-center gap-1 rounded-full bg-foreground px-3">
                      <Text className="text-meta font-medium text-background">{p.displayName}</Text>
                      <Symbol name="xmark" size={12} color={c.systemBackground} />
                    </Pressable>
                  ))}
                </View>
                {picked.length >= 2 && <Field value={title} onChangeText={setTitle} maxLength={100} placeholder={t`Group chat name (optional)`} />}
                <Button label={startLabel} disabled={pending || picked.length > 9} onPress={start} />
                {picked.length > 9 && <Text className="text-sm text-destructive">{t`A group chat can have up to 10 people.`}</Text>}
              </View>
            )}
            {error && <Text className="text-sm text-destructive">{error.message}</Text>}
          </View>
        }
        ListEmptyComponent={people.isPending ? <SkeletonRows of={people} /> : <EmptyState title={t`No members found`} description={t`Try a different search.`} />}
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
              <ActorAvatar actor={actor} size={36} />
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
