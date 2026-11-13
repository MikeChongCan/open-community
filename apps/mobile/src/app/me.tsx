import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, type Href } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { authClient, orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { unregisterPushToken } from "@/lib/push";
import { THEME_LABELS, useThemeChoice } from "@/lib/theme";
import { ActorAvatar } from "@/components/actor";
import { openLegal } from "@/components/legal-consent";
import { LevelProgress, useGamification } from "@/components/members";
import { SettingsForm, SettingsHeader, SettingsLink, SettingsRow, SettingsSection } from "@/components/settings-form";
import { Symbol } from "@/components/symbol";
import { Heading } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

type Me = Awaited<ReturnType<typeof import("@/lib/api").client.me.get>>;

/**
 * iOS: the first row of the list, as the Apple ID row in Settings: avatar, name (Title 3), @handle, then the level
 * and the way to the next one. The whole row opens 我的主页.
 */
function ProfileRow({ me, level, points, onPress }: { me: Me; level: number | null; points: number | null; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${me.displayName}，我的主页`} onPress={onPress} style={({ pressed }) => ({ gap: 12, paddingVertical: 6, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <ActorAvatar actor={{ ...me, level }} size={60} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text numberOfLines={1} dynamicTypeRamp="title2" style={{ fontSize: 22, fontWeight: "600", color: c.label }}>
            {me.displayName}
          </Text>
          <Text numberOfLines={1} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            @{me.handle}
          </Text>
        </View>
        <Symbol name="chevron.right" size={14} weight="semibold" color={c.tertiaryLabel} />
      </View>
      {level != null && points != null && <LevelProgress level={level} points={points} />}
    </Pressable>
  );
}

/** 我的: the member's own corner on the phone: profile, saved posts, the community's pages, settings and sign out. */
export default function MeScreen() {
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const g = useGamification();
  const theme = useThemeChoice();
  const go = (href: Href) => () => router.push(href);
  const staff = me.data?.role === "admin" || me.data?.role === "moderator";
  const signOut = () =>
    confirmAction("退出登录？", undefined, "退出", async () => {
      await unregisterPushToken();
      await authClient.signOut();
      // Signing out empties the session; the tabs guard then replaces itself with the login screen. Pop back to it
      // first so that is the only navigation: replacing from here as well raced it and froze the transition.
      router.dismissAll();
      queryClient.clear();
    });
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: "我的" }} />
      <SettingsForm>
        {me.data &&
          (ios ? (
            <SettingsRow>
              <ProfileRow me={me.data} level={g.data?.me?.level ?? null} points={g.data?.me?.points ?? null} onPress={go({ pathname: "/members/[actorId]", params: { actorId: me.data.id } })} />
            </SettingsRow>
          ) : (
            <SettingsHeader>
              <View className="gap-4 rounded-2xl border border-border bg-background p-4">
                <View className="flex-row items-center gap-4">
                  <ActorAvatar actor={{ ...me.data, level: g.data?.me?.level ?? null }} size={56} />
                  <View className="min-w-0 flex-1">
                    <Heading className="text-title-sm">{me.data.displayName}</Heading>
                    <Text className="text-meta text-muted-foreground">@{me.data.handle}</Text>
                  </View>
                </View>
                {g.data?.me && <LevelProgress level={g.data.me.level} points={g.data.me.points} />}
              </View>
            </SettingsHeader>
          ))}
        <SettingsSection>
          <SettingsLink icon="person.crop.circle" iconColor="blue" label="我的主页" onPress={me.data ? go({ pathname: "/members/[actorId]", params: { actorId: me.data.id } }) : undefined} />
          <SettingsLink icon="pencil" iconColor="gray" label="编辑资料" note={ios ? undefined : "头像、一句话介绍和资料字段"} onPress={go("/settings/profile")} />
          <SettingsLink icon="bookmark" iconColor="orange" label="已收藏" onPress={go("/saved")} />
        </SettingsSection>
        <SettingsSection title="社区">
          <SettingsLink icon="book" iconColor="indigo" label="课程" onPress={go("/courses")} />
          <SettingsLink icon="calendar" iconColor="red" label="活动" onPress={go("/events")} />
          <SettingsLink icon="person.2" iconColor="blue" label="成员" onPress={go("/members")} />
          <SettingsLink icon="trophy" iconColor="yellow" label="排行榜" onPress={go("/leaderboard")} />
          <SettingsLink icon="list.bullet" iconColor="green" label="社区规则" onPress={go("/rules")} />
          <SettingsLink icon="info.circle" iconColor="gray" label="关于社区" onPress={go("/about")} />
          <SettingsLink icon="doc.text" iconColor="gray" label="服务条款" onPress={() => openLegal("terms")} />
          <SettingsLink icon="hand.raised" iconColor="blue" label="隐私政策" onPress={() => openLegal("privacy")} />
        </SettingsSection>
        {staff && (
          <SettingsSection title="管理" footer={ios ? "待审核的帖子和入群申请，社区时区。其他管理功能请用网页版。" : undefined}>
            <SettingsLink
              icon="shield"
              iconColor="purple"
              label="审核队列"
              note={ios ? undefined : "待审核的帖子和入群申请。其他管理功能请用网页版。"}
              onPress={go("/admin/moderation")}
            />
            {me.data?.role === "admin" && me.data.kind === "human" && <SettingsLink icon="gearshape" iconColor="gray" label="社区设置" note={ios ? undefined : "社区时区和导入成员的可见性"} onPress={go("/admin/community")} />}
          </SettingsSection>
        )}
        <SettingsSection title="设置">
          <SettingsLink icon="bell" iconColor="red" label="通知" onPress={go("/settings/notifications")} />
          <SettingsLink icon="bubble.left" iconColor="green" label="私信与屏蔽" onPress={go("/settings/messages")} />
          <SettingsLink icon="sun.max" iconColor="blue" label="外观" value={THEME_LABELS[theme]} onPress={go("/settings/appearance")} />
        </SettingsSection>
        <SettingsSection>
          <SettingsLink label="退出登录" danger onPress={signOut} />
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
