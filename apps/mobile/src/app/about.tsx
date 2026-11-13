import { useQuery } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { Linking, ScrollView, Text, View } from "react-native";
import { Image } from "@/components/photo";
import { authClient, baseUrl, fileSource } from "@/lib/api";
import { RichText } from "@/components/rich-text";
import { InsetGroup, RowSeparator } from "@/components/inset-grouped";
import { Capsule } from "@/components/screen-controls";
import { Button, Heading, Notice, SkeletonRows } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";
const POLICY = { open: "公开加入", approval: "需审批", invite: "仅限邀请" } as const;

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
  const session = authClient.useSession();
  const about = useQuery({
    queryKey: ["public-about"],
    queryFn: async (): Promise<AboutData> => {
      const res = await fetch(`${baseUrl}/api/public/about`);
      if (!res.ok) throw new Error("社区不存在");
      return res.json();
    },
  });
  const a = about.data;
  const c = useColors();
  if (ios) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 40, gap: 24 }} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ headerShown: true, title: "关于社区", headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
        {about.isError ? (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, textAlign: "center", padding: 32 }}>
            没有找到这个社区。
          </Text>
        ) : !a ? (
          <SkeletonRows />
        ) : (
          <>
            <View style={{ alignItems: "center", gap: 6, paddingHorizontal: 24 }}>
              {a.logoUrl ? (
                <View style={{ width: 80, height: 80, borderRadius: 18, borderCurve: "continuous", overflow: "hidden" }}><Image source={fileSource(a.logoUrl)} style={{ width: 80, height: 80 }} /></View>
              ) : (
                <View style={{ width: 80, height: 80, borderRadius: 18, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
                  <Text style={{ fontSize: 34, fontWeight: "600", color: c.label }}>{a.name.slice(0, 1)}</Text>
                </View>
              )}
              <Text selectable accessibilityRole="header" dynamicTypeRamp="title2" style={{ marginTop: 8, fontSize: 22, fontWeight: "700", color: c.label, textAlign: "center" }}>
                {a.name}
              </Text>
              <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
                {a.memberCount.toLocaleString("zh-CN")} 位成员 · {POLICY[a.joinPolicy]}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10, marginTop: 12 }}>
                {session.data ? (
                  !router.canGoBack() && <Capsule size="regular" prominent label="进入社区" onPress={() => router.replace("/")} />
                ) : a.joinPolicy !== "invite" ? (
                  <Capsule size="regular" prominent label={a.joinPolicy === "open" ? "加入社区" : "申请加入"} onPress={() => router.replace({ pathname: "/login", params: { mode: "signUp" } })} />
                ) : null}
                {a.introVideoUrl && <Capsule size="regular" icon="play.fill" label="观看介绍视频" onPress={() => Linking.openURL(a.introVideoUrl!)} />}
              </View>
              {!session.data && a.joinPolicy === "approval" && (
                <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, textAlign: "center", marginTop: 4 }}>
                  注册后回答几个问题，管理员通过后即可加入。
                </Text>
              )}
            </View>
            {!session.data && a.joinPolicy === "invite" && (
              <View style={{ marginHorizontal: 16 }}>
                <Notice>这个社区只能通过邀请链接加入，请向管理员索取。已是成员可以直接登录。</Notice>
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
              <InsetGroup header="管理员">
                {a.admins.map((admin, i) => (
                  <View key={admin.handle} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10 }}>
                    <View style={{ width: 40, height: 40, borderRadius: 20, overflow: "hidden", alignItems: "center", justifyContent: "center", backgroundColor: c.systemFill }}>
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
      <Stack.Screen options={{ headerShown: true, title: "关于社区" }} />
      {about.isError ? (
        <Text className="text-sm text-muted-foreground">没有找到这个社区。</Text>
      ) : !a ? (
        <SkeletonRows />
      ) : (
        <>
          <View className="flex-row items-center gap-4">
            {a.logoUrl ? (
              <Image source={fileSource(a.logoUrl)} className="size-14 rounded-2xl" />
            ) : (
              <View className="size-14 items-center justify-center rounded-2xl bg-accent">
                <Text className="text-title font-semibold text-accent-foreground">{a.name.slice(0, 1)}</Text>
              </View>
            )}
            <View className="flex-1">
              <Heading>{a.name}</Heading>
              <Text className="text-meta text-muted-foreground">
                {a.memberCount.toLocaleString("zh-CN")} 位成员 · {a.joinPolicy === "open" ? "公开加入" : a.joinPolicy === "approval" ? "需审批" : "仅限邀请"}
              </Text>
            </View>
          </View>
          {a.introVideoUrl && <Button variant="outline" icon="play.fill" label="观看介绍视频" onPress={() => Linking.openURL(a.introVideoUrl!)} />}
          {a.about ? <RichText doc={a.about} /> : a.description && <Text className="text-body text-foreground">{a.description}</Text>}
          {session.data ? (
            // Opened from 我的, the back button is the way in; 进入社区 only when the page was opened on its own (a link).
            !router.canGoBack() && <Button label="进入社区" onPress={() => router.replace("/")} />
          ) : a.joinPolicy === "invite" ? (
            <Notice>这个社区只能通过邀请链接加入，请向管理员索取。已是成员可以直接登录。</Notice>
          ) : (
            <View className="gap-2">
              <Button label={a.joinPolicy === "open" ? "加入社区" : "申请加入"} onPress={() => router.replace({ pathname: "/login", params: { mode: "signUp" } })} />
              {a.joinPolicy === "approval" && <Text className="text-sm text-muted-foreground">注册后回答几个问题，管理员通过后即可加入。</Text>}
            </View>
          )}
          {a.admins.length > 0 && (
            <View className="gap-3">
              <Text className="text-h2 font-semibold text-foreground">管理员</Text>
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
