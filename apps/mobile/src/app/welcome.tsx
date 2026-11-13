import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Linking, ScrollView, Text, View } from "react-native";
import { textToDoc } from "@terminus/client";
import { client, orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { serif } from "@/lib/theme";
import { ActorAvatar } from "@/components/actor";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { InputBar } from "@/components/keyboard-bar";
import { Capsule, ScreenToolbar } from "@/components/screen-controls";
import { Symbol } from "@/components/symbol";
import { Button, Field, Heading, SkeletonRows } from "@/components/ui";

const ios = process.env.EXPO_OS === "ios";

/** 打招呼: opens the DM and says hello in one tap. */
function Wave({ actorId, myName }: { actorId: string; myName: string }) {
  const c = useColors();
  const [done, setDone] = useState(false);
  const wave = useMutation({
    mutationFn: async () => {
      const room = await client.chat.openDm({ actorId });
      await client.chat.send({ roomId: room.id, body: textToDoc(`你好！我是刚加入的${myName}，很高兴认识你。`) });
    },
    onSuccess: () => {
      haptics.success();
      setDone(true);
    },
    onError: () => haptics.error(),
  });
  if (ios) {
    if (done) {
      return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Symbol name="checkmark" size={13} weight="semibold" color={c.secondaryLabel} />
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            已打招呼
          </Text>
        </View>
      );
    }
    return (
      <View style={{ alignItems: "flex-end", gap: 2 }}>
        <Capsule small label="打招呼" icon="hand.wave" disabled={wave.isPending} onPress={() => wave.mutate()} />
        {wave.error && (
          <Text dynamicTypeRamp="caption1" style={{ maxWidth: 160, textAlign: "right", fontSize: 12, color: c.systemRed }}>
            {wave.error.message}
          </Text>
        )}
      </View>
    );
  }
  if (done) return <Text className="text-sm text-muted-foreground">已打招呼</Text>;
  return (
    <View className="items-end gap-1">
      <Button small variant="outline" icon="hand.wave" label="打招呼" disabled={wave.isPending} onPress={() => wave.mutate()} />
      {wave.error && <Text className="max-w-40 text-right text-xs text-destructive">{wave.error.message}</Text>}
    </View>
  );
}

/**
 * Key moment 1 (design v0.4): the first minute after joining. A welcome, three members most like you to say hello
 * to, and a prefilled introduction for the introductions space. Seen once. On iOS the greeting is the screen's one
 * serif moment (the bar has no title), and the introduction is a quick post in a bar on the keyboard.
 */
export default function Welcome() {
  const c = useColors();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const welcome = useQuery(orpc.onboarding.welcome.queryOptions());
  const [draft, setDraft] = useState<string | null>(null);
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const markSeen = seen.mutate;
  useEffect(() => markSeen({ welcomeSeen: true }), [markSeen]);
  const introduce = useMutation(
    orpc.posts.create.mutationOptions({
      onSuccess: async () => {
        haptics.success();
        await queryClient.invalidateQueries();
        router.replace("/");
      },
      onError: () => haptics.error(),
    }),
  );
  const w = welcome.data;
  const text = draft ?? w?.introDraft ?? "";
  const canSend = !!text.trim() && !text.includes("……") && !introduce.isPending;
  const send = () => introduce.mutate({ spaceId: w!.introSpace!.id, title: `大家好，我是${me.data?.displayName ?? ""}`, body: textToDoc(text.trim()), topicIds: [] });

  if (ios) {
    return (
      <View style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}>
        <Stack.Screen options={{ headerShown: true, title: "欢迎", headerTitle: "", headerBackVisible: false, headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerShadowVisible: false }} />
        {w?.introSpace && <ScreenToolbar items={[{ label: "先逛逛", onPress: () => router.replace("/") }]} />}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView
            style={{ flex: 1 }}
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 28, paddingTop: 12, paddingBottom: 32 }}
          >
            {!w ? (
              <SkeletonRows />
            ) : (
              <>
                <View style={{ gap: 10, paddingHorizontal: 20 }}>
                  <Text accessibilityRole="header" style={{ fontFamily: serif, fontSize: 34, lineHeight: 42, fontWeight: "700", color: c.label }}>
                    欢迎你，{me.data?.displayName}
                  </Text>
                  <Text dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.secondaryLabel }}>
                    {w.memberCount.toLocaleString("zh-CN")} 位成员在{w.community.name}。{w.similar.length ? `先认识 ${w.similar.length} 位跟你最像的人。` : ""}
                  </Text>
                  {w.community.introVideoUrl && (
                    <View style={{ flexDirection: "row", marginTop: 6 }}>
                      <Capsule label="观看入门视频" icon="play.fill" onPress={() => Linking.openURL(w.community.introVideoUrl!)} />
                    </View>
                  )}
                </View>
                {w.similar.length > 0 && (
                  <InsetGroup title="跟你最像的人">
                    {w.similar.map(({ actor, reason }, i) => (
                      <Cell
                        key={actor.id}
                        leading={<ActorAvatar actor={actor} size={40} />}
                        title={actor.displayName}
                        subtitle={[actor.headline, reason].filter(Boolean).join(" · ")}
                        trailing={<Wave actorId={actor.id} myName={me.data?.displayName ?? ""} />}
                        onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: actor.id } })}
                        inset={68}
                        separator={i < w.similar.length - 1}
                      />
                    ))}
                  </InsetGroup>
                )}
                {!w.introSpace && (
                  <View style={{ alignItems: "center" }}>
                    <Capsule prominent label="进入社区" onPress={() => router.replace("/")} />
                  </View>
                )}
              </>
            )}
          </ScrollView>
          {w?.introSpace && (
            <InputBar
              accessibilityLabel="自我介绍"
              placeholder="介绍一下你自己"
              value={text}
              onChangeText={setDraft}
              canSend={canSend}
              sending={introduce.isPending}
              onSend={() => {
                haptics.light();
                send();
              }}
              above={
                <View style={{ gap: 2, paddingHorizontal: 4 }}>
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.secondaryLabel }}>
                    在{w.introSpace.emoji ? `${w.introSpace.emoji} ` : ""}
                    {w.introSpace.name}说一句
                  </Text>
                  {introduce.error ? (
                    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed }}>
                      {introduce.error.message}
                    </Text>
                  ) : text.includes("……") ? (
                    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                      把"……"换成你想说的话再发。
                    </Text>
                  ) : null}
                </View>
              }
            />
          )}
        </KeyboardAvoidingView>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <Stack.Screen options={{ headerShown: true, title: "欢迎", headerBackVisible: false }} />
      <ScrollView automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="gap-6 p-4 pb-12" keyboardShouldPersistTaps="handled">
        {!w ? (
          <SkeletonRows />
        ) : (
          <>
            <View className="gap-2">
              <Heading>欢迎你，{me.data?.displayName}</Heading>
              <Text className="text-body text-muted-foreground">
                {w.memberCount.toLocaleString("zh-CN")} 位成员在{w.community.name}。{w.similar.length ? `先认识 ${w.similar.length} 位跟你最像的人。` : ""}
              </Text>
            </View>
            {w.community.introVideoUrl && <Button variant="outline" icon="play.fill" label="观看入门视频" onPress={() => Linking.openURL(w.community.introVideoUrl!)} />}
            {w.similar.length > 0 && (
              <View className="overflow-hidden rounded-2xl border border-border">
                {w.similar.map(({ actor, reason }, i) => (
                  <View key={actor.id} className={`flex-row items-center gap-3 px-4 py-3 ${i > 0 ? "border-t border-border" : ""}`}>
                    <ActorAvatar actor={actor} size={40} />
                    <View className="min-w-0 flex-1">
                      <Text className="font-medium text-foreground" onPress={() => router.push({ pathname: "/members/[actorId]", params: { actorId: actor.id } })}>
                        {actor.displayName}
                      </Text>
                      <Text numberOfLines={1} className="text-meta text-muted-foreground">
                        {[actor.headline, reason].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <Wave actorId={actor.id} myName={me.data?.displayName ?? ""} />
                  </View>
                ))}
              </View>
            )}
            {w.introSpace && (
              <View className="gap-3 rounded-2xl border border-border p-4">
                <Text className="text-h2 font-semibold text-foreground">
                  在{w.introSpace.emoji ? `${w.introSpace.emoji} ` : ""}
                  {w.introSpace.name}说一句
                </Text>
                <Field accessibilityLabel="自我介绍" multiline value={text} onChangeText={setDraft} className="min-h-32" />
                {text.includes("……") && <Text className="text-meta text-muted-foreground">把"……"换成你想说的话再发。</Text>}
                {introduce.error && <Text className="text-sm text-destructive">{introduce.error.message}</Text>}
                <View className="flex-row justify-end gap-2">
                  <Button variant="ghost" label="先逛逛" onPress={() => router.replace("/")} />
                  <Button label="发出去" disabled={!canSend} onPress={send} />
                </View>
              </View>
            )}
            {!w.introSpace && <Button label="进入社区" onPress={() => router.replace("/")} />}
          </>
        )}
      </ScrollView>
    </View>
  );
}
