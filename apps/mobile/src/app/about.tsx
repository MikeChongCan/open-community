import { msg } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router, Stack, useCanGoBack } from "expo-router";
import { Linking, ScrollView, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { authClient, baseUrl, fileSource } from "@/lib/api";
import { RichText } from "@/components/rich-text";
import { InsetGroup, RowSeparator } from "@/components/inset-grouped";
import { Capsule } from "@/components/screen-controls";
import { Button, Heading, Notice, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { RADIUS } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";
const POLICY = { open: msg`Open to join`, approval: msg`Approval required`, invite: msg`Invite only` } as const;

type AboutData = {
  name: string;
  logoUrl: string | null;
  description: string | null;
  about: { type: "doc"; content?: unknown[] } | null;
  introVideoUrl: string | null;
  joinPolicy: "open" | "approval" | "invite";
  memberCount: number;
  admins: { displayName: string; handle: string; avatarUrl: string | null; headline: string | null }[];
};

/** The public About page: what visitors see before joining (no sign-in needed), and the way in by join policy. */
export default function About() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const canGoBack = useCanGoBack();
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<AboutData> => {
      const res = await fetch(`${baseUrl}/api/public/about`);
      if (!res.ok) throw new Error(t`Community not found`);
      return res.json();
    },
  });
  const a = about.data;
  const c = useColors();
  if (ios) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ headerShown: true, title: t`About the community`, headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
        {about.isError ? (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, textAlign: "center", padding: 32 }}>
            {t`We couldn't find this community.`}
          </Text>
        ) : !a ? (
          <SkeletonRows of={about} />
        ) : (
          <>
            <View style={{ alignItems: "center", gap: 6, paddingHorizontal: 24 }}>
              {a.logoUrl ? (
                <View style={{ width: 80, height: 80, borderRadius: RADIUS.sheet, borderCurve: "continuous", overflow: "hidden" }}><Image source={fileSource(a.logoUrl)} style={{ width: 80, height: 80 }} /></View>
              ) : (
                <View style={{ width: 80, height: 80, borderRadius: RADIUS.sheet, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
                  <Text style={{ fontSize: 34, fontWeight: "600", color: c.label }}>{a.name.slice(0, 1)}</Text>
                </View>
              )}
              <Text selectable accessibilityRole="header" dynamicTypeRamp="title2" style={{ marginTop: 8, fontSize: 22, fontWeight: "700", color: c.label, textAlign: "center" }}>
                {a.name}
              </Text>
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"], textAlign: "center" }}>
                <Plural value={a.memberCount} one="# member" other="# members" /> · {t(POLICY[a.joinPolicy])}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10, marginTop: 12 }}>
                {session.data ? (
                  !canGoBack && <Capsule size="regular" prominent label={t`Enter community`} onPress={() => router.replace("/")} />
                ) : a.joinPolicy !== "invite" ? (
                  <Capsule size="regular" prominent label={a.joinPolicy === "open" ? t`Join community` : t`Request to join`} onPress={() => router.replace({ pathname: "/login", params: { mode: "signUp" } })} />
                ) : null}
                {a.introVideoUrl && <Capsule size="regular" icon="play.fill" label={t`Watch intro video`} onPress={() => Linking.openURL(a.introVideoUrl!)} />}
              </View>
              {!session.data && a.joinPolicy === "approval" && (
                <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, textAlign: "center", marginTop: 4 }}>
                  <Trans>After signing up, answer a few questions. You can join once an admin approves you.</Trans>
                </Text>
              )}
            </View>
            {!session.data && a.joinPolicy === "invite" && (
              <View style={{ marginHorizontal: 16 }}>
                <Notice>
                  {t`This community can only be joined with an invite link. Ask an admin for one. Members can sign in directly.`}
                </Notice>
              </View>
            )}
            {(a.about || a.description) && (
              <InsetGroup>
                <View style={{ padding: 16 }}>
                  {a.about ? (
                    <RichText doc={a.about} />
                  ) : (
                    <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.label }}>
                      {a.description}
                    </Text>
                  )}
                </View>
              </InsetGroup>
            )}
            {a.admins.length > 0 && (
              <InsetGroup header={t`Admins`}>
                {a.admins.map((admin, i) => (
                  <View key={admin.handle} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
                    <View style={{ width: 40, height: 40, borderRadius: RADIUS.full, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
                      {admin.avatarUrl ? (
                        <Image source={fileSource(admin.avatarUrl)} style={{ width: 40, height: 40 }} />
                      ) : (
                        <Text style={{ fontSize: 16, fontWeight: "600", color: c.label }}>{admin.displayName.slice(0, 1)}</Text>
                      )}
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                        {admin.displayName}
                      </Text>
                      {admin.headline && (
                        <Text numberOfLines={1} dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                          {admin.headline}
                        </Text>
                      )}
                    </View>
                    {i < a.admins.length - 1 && <RowSeparator inset={68} />}
                  </View>
                ))}
              </InsetGroup>
            )}
          </>
        )}
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-6 p-5 pb-12">
      <Stack.Screen options={{ headerShown: true, title: t`About the community` }} />
      {about.isError ? (
        <Text className="text-sm text-muted-foreground">
          {t`We couldn't find this community.`}
        </Text>
      ) : !a ? (
        <SkeletonRows of={about} />
      ) : (
        <>
          <View className="flex-row items-center gap-4">
            {a.logoUrl ? (
              <Image source={fileSource(a.logoUrl)} className="size-14 rounded-xl" />
            ) : (
              <View className="size-14 items-center justify-center rounded-xl bg-accent">
                <Text className="text-title font-semibold text-accent-foreground">{a.name.slice(0, 1)}</Text>
              </View>
            )}
            <View className="flex-1">
              <Heading>{a.name}</Heading>
              <Text className="text-meta text-muted-foreground">
                <Plural value={a.memberCount} one="# member" other="# members" /> · {t(POLICY[a.joinPolicy])}
              </Text>
            </View>
          </View>
          {a.introVideoUrl && <Button variant="outline" icon="play.fill" label={t`Watch intro video`} onPress={() => Linking.openURL(a.introVideoUrl!)} />}
          {a.about ? <RichText doc={a.about} /> : a.description && <Text className="text-body text-foreground">{a.description}</Text>}
          {session.data ? (
            // Opened from Me, the back button is the way in; "Enter community" only when the page was opened on its own (a link).
            !canGoBack && <Button label={t`Enter community`} onPress={() => router.replace("/")} />
          ) : a.joinPolicy === "invite" ? (
            <Notice>
              {t`This community can only be joined with an invite link. Ask an admin for one. Members can sign in directly.`}
            </Notice>
          ) : (
            <View className="gap-2">
              <Button label={a.joinPolicy === "open" ? t`Join community` : t`Request to join`} onPress={() => router.replace({ pathname: "/login", params: { mode: "signUp" } })} />
              {a.joinPolicy === "approval" && (
                <Text className="text-sm text-muted-foreground">
                  <Trans>After signing up, answer a few questions. You can join once an admin approves you.</Trans>
                </Text>
              )}
            </View>
          )}
          {a.admins.length > 0 && (
            <View className="gap-3">
              <Text className="text-h2 font-semibold text-foreground">
                <Trans>Admins</Trans>
              </Text>
              {a.admins.map((admin) => (
                <View key={admin.handle} className="flex-row items-center gap-3">
                  <View className="size-10 items-center justify-center overflow-hidden rounded-full bg-accent">
                    {admin.avatarUrl ? <Image source={fileSource(admin.avatarUrl)} className="size-10" /> : <Text className="font-semibold text-accent-foreground">{admin.displayName.slice(0, 1)}</Text>}
                  </View>
                  <View>
                    <Text className="font-medium text-foreground">{admin.displayName}</Text>
                    {admin.headline && <Text className="text-meta text-muted-foreground">{admin.headline}</Text>}
                  </View>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}
