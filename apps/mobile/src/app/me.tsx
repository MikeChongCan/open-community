import { useLingui } from "@lingui/react/macro";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, type Href } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { orpc } from "@/lib/api";
import { confirmAction } from "@/lib/confirm";
import { endSession } from "@/lib/sign-out";
import { THEME_LABELS, useThemeChoice } from "@/lib/theme";
import { LOCALE_NAMES } from "@terminus/i18n";
import { formatNumber } from "@terminus/client";
import { useMySubscriptions } from "@/lib/commerce";
import { useHostableEvents } from "@/lib/live-hosting";
import { useLocale } from "@/lib/i18n";
import { ActorAvatar } from "@/components/actor";
import { openLegal } from "@/components/legal-consent";
import { LevelProgress, useGamification } from "@/components/members";
import { SettingsForm, SettingsHeader, SettingsLink, SettingsRow, SettingsSection } from "@/components/settings-form";
import { Symbol } from "@/components/symbol";
import { Heading } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { PRESSED_OPACITY } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";

type Me = Awaited<ReturnType<typeof import("@/lib/api").client.me.get>>;

/**
 * iOS: the first row of the list, as the Apple ID row in Settings: avatar, name (Title 3), @handle, then the level
 * and the way to the next one. The whole row opens "My profile".
 */
function ProfileRow({ me, level, points, onPress }: { me: Me; level: number | null; points: number | null; onPress: () => void }) {
  const { t } = useLingui();
  const c = useColors();
  const name = me.displayName;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={t`${name}, my profile`} onPress={onPress} style={({ pressed }) => ({ gap: 12, paddingVertical: 6, opacity: pressed ? PRESSED_OPACITY : 1 })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
        <ActorAvatar actor={{ ...me, level }} size={60} showLevel />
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
      {level != null && points != null && <LevelProgress level={level} points={points} mine />}
    </Pressable>
  );
}

/** Me: the member's own corner on the phone: profile, saved posts, the community's pages, settings and sign out. */
export default function MeScreen() {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const g = useGamification();
  const theme = useThemeChoice();
  const locale = useLocale();
  // Subscriptions bought on the web (commerce-stripe): a read-only list, shown only when there is one.
  const subscriptions = useMySubscriptions().items;
  const go = (href: Href) => () => router.push(href);
  const canGoLive = useHostableEvents().items.length > 0;
  const staff = me.data?.role === "admin" || me.data?.role === "moderator";
  const administers = me.data?.role === "admin" && me.data.kind === "human";
  const signOut = () => confirmAction(t`Sign out?`, undefined, t`Sign out`, () => endSession(queryClient));
  return (
    <>
      <Stack.Screen options={{ headerShown: true, title: t({ message: "Me", comment: "Title of the member's own tab: profile, saved items, settings" }) }} />
      <SettingsForm>
        {me.data &&
          (ios ? (
            <SettingsRow>
              <ProfileRow me={me.data} level={g.data?.me?.level ?? null} points={g.data?.me?.points ?? null} onPress={go({ pathname: "/members/[actorId]", params: { actorId: me.data.id } })} />
            </SettingsRow>
          ) : (
            <SettingsHeader>
              <View className="gap-4 rounded-xl border border-border bg-background p-4">
                <View className="flex-row items-center gap-4">
                  <ActorAvatar actor={{ ...me.data, level: g.data?.me?.level ?? null }} size={56} showLevel />
                  <View className="min-w-0 flex-1">
                    <Heading className="text-title-sm">{me.data.displayName}</Heading>
                    <Text className="text-meta text-muted-foreground">@{me.data.handle}</Text>
                  </View>
                </View>
                {g.data?.me && <LevelProgress level={g.data.me.level} points={g.data.me.points} mine />}
              </View>
            </SettingsHeader>
          ))}
        <SettingsSection>
          <SettingsLink icon="sparkles" iconColor="purple" label={t`Ask AI`} onPress={go("/assistant")} />
          <SettingsLink icon="person.crop.circle" iconColor="blue" label={t`My profile`} onPress={me.data ? go({ pathname: "/members/[actorId]", params: { actorId: me.data.id } }) : undefined} />
          <SettingsLink icon="pencil" iconColor="gray" label={t`Edit profile`} note={ios ? undefined : t`Avatar, headline and profile fields`} onPress={go("/settings/profile")} />
          <SettingsLink icon="bookmark" iconColor="orange" label={t`Saved`} onPress={go("/saved")} />
          {canGoLive && <SettingsLink icon="dot.radiowaves.left.and.right" iconColor="red" label={t`Go live`} onPress={go("/events/live")} />}
          {!!subscriptions?.length && (
            <SettingsLink icon="creditcard" iconColor="green" label={t`Subscriptions`} value={formatNumber(subscriptions.length)} onPress={go("/settings/subscriptions")} />
          )}
        </SettingsSection>
        <SettingsSection title={t`Community`}>
          <SettingsLink icon="list.bullet" iconColor="green" label={t`Community rules`} onPress={go("/rules")} />
          <SettingsLink icon="info.circle" iconColor="gray" label={t`About the community`} onPress={go("/about")} />
          <SettingsLink icon="doc.text" iconColor="gray" label={t`Terms of Service`} onPress={() => openLegal("terms")} />
          <SettingsLink icon="hand.raised" iconColor="blue" label={t`Privacy Policy`} onPress={() => openLegal("privacy")} />
        </SettingsSection>
        {staff && (
          <SettingsSection title={t`Admin`} footer={ios && administers ? t`Posts and join requests waiting for review, and the community time zone. Use the web for everything else.` : undefined}>
            <SettingsLink
              icon="shield"
              iconColor="purple"
              label={t`Review queue`}
              note={ios ? undefined : t`Posts and join requests waiting for review. Use the web for everything else.`}
              onPress={go("/admin/moderation")}
            />
            {administers && <SettingsLink icon="gearshape" iconColor="gray" label={t`Community settings`} note={ios ? undefined : t`Community time zone and visibility of imported members`} onPress={go("/admin/community")} />}
          </SettingsSection>
        )}
        <SettingsSection title={t`Settings`}>
          <SettingsLink icon="bell" iconColor="red" label={t`Notifications`} onPress={go("/settings/notifications")} />
          <SettingsLink icon="bubble.left" iconColor="green" label={t`Messages and blocking`} onPress={go("/settings/messages")} />
          <SettingsLink icon="sun.max" iconColor="blue" label={t`Appearance`} value={THEME_LABELS[theme]} onPress={go("/settings/appearance")} />
          <SettingsLink icon="globe" iconColor="blue" label={t`Language`} value={LOCALE_NAMES[locale]} onPress={go("/settings/language")} />
          <SettingsLink icon="person.crop.circle" iconColor="gray" label={t`Account`} onPress={go("/settings/account")} />
        </SettingsSection>
        <SettingsSection>
          <SettingsLink label={t`Sign out`} danger onPress={signOut} />
        </SettingsSection>
      </SettingsForm>
    </>
  );
}
