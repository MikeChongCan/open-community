import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { notice } from "@/lib/confirm";
import { haptics } from "@/lib/haptics";
import type { SpaceSummary } from "@/lib/types";
import { Cell, EmojiTile, InsetGroup } from "@/components/inset-grouped";
import { Capsule } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, IconTile, ListState } from "@/components/ui";
import { UnreadBadge } from "@/components/unread";

const ios = process.env.EXPO_OS === "ios";
const TYPE_LABELS = { posts: "帖子", chat: "聊天", events: "活动", course: "课程", images: "图片" } as const;
type SpaceType = keyof typeof TYPE_LABELS;
/** The SF Symbol tile of a space without its own emoji, by type (iOS). */
const TYPE_ICONS: Record<SpaceType, [string, "systemBlue" | "systemGreen" | "systemRed" | "systemOrange" | "systemPurple"]> = {
  posts: ["text.bubble.fill", "systemBlue"],
  chat: ["bubble.left.and.bubble.right.fill", "systemGreen"],
  events: ["calendar", "systemRed"],
  course: ["book.fill", "systemOrange"],
  images: ["photo.fill", "systemPurple"],
};

/** A space's emoji (its data) on a grey tile, or the SF Symbol of its type. */
function SpaceTile({ space }: { space: Pick<SpaceSummary, "emoji" | "type"> }) {
  const c = useColors();
  if (space.emoji) return <EmojiTile emoji={space.emoji} />;
  const [icon, color] = TYPE_ICONS[space.type as SpaceType] ?? ["number", "systemBlue"];
  return <IconTile icon={icon} color={c[color]} />;
}

/** 空间 Tab: every space the member can see by group, joined or not (the web's 浏览空间). */
export default function Spaces() {
  const c = useColors();
  const queryClient = useQueryClient();
  const sidebar = useQuery(orpc.spaces.list.queryOptions());
  const { refetch } = sidebar;
  // Unread counts change while the tab stays mounted, so each visit reloads them.
  useFocusEffect(useCallback(() => void refetch(), [refetch]));
  const join = useMutation(
    orpc.spaces.join.mutationOptions({
      onSuccess: () => {
        haptics.success();
        return queryClient.invalidateQueries();
      },
      onError: (e) => notice(e.message),
    }),
  );
  const groups = [...(sidebar.data?.groups ?? []), { id: null, name: "其他空间" }];
  const open = (s: { id: string; type: string }) =>
    s.type === "course" ? router.push({ pathname: "/courses/[courseId]", params: { courseId: s.id } }) : router.push({ pathname: "/spaces/[spaceId]", params: { spaceId: s.id } });

  if (ios) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<RefreshControl refreshing={sidebar.isRefetching} onRefresh={() => void refetch()} />}
        style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
        contentContainerStyle={{ gap: 28, paddingTop: 8, paddingBottom: 32 }}
      >
        <ListState query={sidebar} empty={sidebar.data?.spaces.length === 0 ? <EmptyState icon="square.grid.2x2" title="还没有空间" description="管理员创建空间后会出现在这里。" /> : undefined}>
          {groups.map((group) => {
            const spaces = sidebar.data?.spaces.filter((s) => s.groupId === group.id) ?? [];
            if (spaces.length === 0) return null;
            return (
              <InsetGroup key={group.id ?? "none"} title={group.name}>
                {spaces.map((s, i) => (
                  <Cell
                    key={s.id}
                    leading={<SpaceTile space={s} />}
                    inset={57}
                    separator={i < spaces.length - 1}
                    onPress={() => open(s)}
                    chevron={s.isMember}
                    title={
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text numberOfLines={1} dynamicTypeRamp="body" style={{ flexShrink: 1, fontSize: 17, fontWeight: s.unreadCount > 0 ? "600" : "400", color: c.label }}>
                          {s.name}
                        </Text>
                        {s.visibility !== "open" && <Symbol name="lock.fill" size={12} color={c.tertiaryLabel} />}
                      </View>
                    }
                    subtitle={
                      <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                        {TYPE_LABELS[s.type as SpaceType] ?? ""}
                        {s.description ? ` · ${s.description}` : ""}
                      </Text>
                    }
                    trailing={
                      s.unreadCount > 0 ? (
                        <UnreadBadge count={s.unreadCount} />
                      ) : s.isMember ? (
                        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
                          已加入
                        </Text>
                      ) : s.visibility === "open" ? (
                        <Capsule small prominent label="加入" disabled={join.isPending} onPress={() => join.mutate({ spaceId: s.id })} />
                      ) : (
                        <Capsule small label="申请加入" onPress={() => open(s)} />
                      )
                    }
                  />
                ))}
              </InsetGroup>
            );
          })}
          <InsetGroup>
            <Cell leading={<IconTile icon="checkmark.shield.fill" color={c.systemGray} />} inset={57} title="社区规则" chevron separator={false} onPress={() => router.push("/rules")} />
          </InsetGroup>
        </ListState>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1 bg-background" contentContainerClassName="gap-6 p-4">
      <ListState query={sidebar} empty={sidebar.data?.spaces.length === 0 ? <EmptyState title="还没有空间" description="管理员创建空间后会出现在这里。" /> : undefined}>
        {groups.map((group) => {
          const spaces = sidebar.data?.spaces.filter((s) => s.groupId === group.id) ?? [];
          if (spaces.length === 0) return null;
          return (
            <View key={group.id ?? "none"} className="gap-2">
              <Text className="text-sm font-medium text-muted-foreground">{group.name}</Text>
              <View className="overflow-hidden rounded-2xl border border-border">
                {spaces.map((s, i) => (
                  <View key={s.id} className={`flex-row items-center gap-3 px-4 py-3 ${i > 0 ? "border-t border-border" : ""}`}>
                    <Pressable accessibilityRole="link" onPress={() => open(s)} className="min-h-11 flex-1 justify-center">
                      <View className="flex-row items-center gap-1.5">
                        <Text className={`shrink text-body text-foreground ${s.unreadCount > 0 ? "font-semibold" : "font-medium"}`}>
                          {s.emoji ?? "#"} {s.name}
                        </Text>
                        {s.visibility !== "open" && <Symbol name="lock.fill" size={13} color={c.secondaryLabel} />}
                      </View>
                      <Text numberOfLines={1} className="text-meta text-muted-foreground">
                        {TYPE_LABELS[s.type as SpaceType] ?? ""}
                        {s.description ? ` · ${s.description}` : ""}
                      </Text>
                    </Pressable>
                    {s.unreadCount > 0 ? (
                      <UnreadBadge count={s.unreadCount} />
                    ) : s.isMember ? (
                      <Text className="text-xs text-muted-foreground">已加入</Text>
                    ) : s.visibility === "open" ? (
                      <Button small variant="outline" label="加入" disabled={join.isPending} onPress={() => join.mutate({ spaceId: s.id })} />
                    ) : (
                      <Pressable onPress={() => open(s)} className="h-9 justify-center">
                        <Text className="text-xs text-accent-foreground">申请加入</Text>
                      </Pressable>
                    )}
                  </View>
                ))}
              </View>
            </View>
          );
        })}
        <Pressable onPress={() => router.push("/rules")} className="h-11 items-center justify-center">
          <Text className="text-sm text-muted-foreground">社区规则</Text>
        </Pressable>
      </ListState>
    </ScrollView>
  );
}
