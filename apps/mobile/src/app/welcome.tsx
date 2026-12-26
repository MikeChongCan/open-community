import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { randomUUID } from "expo-crypto";
import { router, Stack } from "expo-router";
import { useEffect, useRef } from "react";
import { KeyboardAvoidingView, Linking, ScrollView, Text, View, type TextInputInstance } from "react-native";
import { formatNumber, textToDoc } from "@terminus/client";
import { joinSentences } from "@terminus/i18n";
import { client, orpc } from "@/lib/api";
import { prefillChat } from "@/lib/chat-screens";
import { introReady, selectBlank, sendIntro, type IntroDraft } from "@/lib/intro";
import { useColors } from "@/lib/colors";
import { drafts, useDraft, useDraftActor } from "@/lib/draft-store";
import { haptics } from "@/lib/haptics";
import { sendOnce } from "@/lib/send-once";
import { serif } from "@/lib/theme";
import { ActorAvatar } from "@/components/actor";
import { Cell, InsetGroup } from "@/components/inset-grouped";
import { InputBar } from "@/components/keyboard-bar";
import { Capsule, ScreenToolbar } from "@/components/screen-controls";
import { Button, Field, Heading, SkeletonRows } from "@/components/ui";
import { useHeaderHeight } from "expo-router/react-navigation";

const ios = process.env.EXPO_OS === "ios";

/** Say hello: opens the DM with a greeting in the field, for the member to read, change and send. */
function Wave({ actorId, myName }: { actorId: string; myName: string }) {
  const { t } = useLingui();
  const c = useColors();
  const wave = useMutation({
    mutationFn: () => client.chat.openDm({ actorId }),
    onSuccess: (room) => {
      prefillChat(room.id, t`Hi! I'm ${myName}, I just joined. Nice to meet you.`);
      router.push({ pathname: "/messages/[roomId]", params: { roomId: room.id } });
    },
    onError: () => haptics.error(),
  });
  if (ios) {
    return (
      <View style={{ alignItems: "flex-end", gap: 2 }}>
        <Capsule small label={t`Say hello`} icon="hand.wave" disabled={wave.isPending} onPress={() => wave.mutate()} />
        {wave.error && (
          <Text dynamicTypeRamp="caption1" style={{ maxWidth: 160, textAlign: "right", fontSize: 12, color: c.systemRed }}>
            {wave.error.message}
          </Text>
        )}
      </View>
    );
  }
  return (
    <View className="items-end gap-1">
      <Button small variant="outline" icon="hand.wave" label={t`Say hello`} disabled={wave.isPending} onPress={() => wave.mutate()} />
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
  const headerHeight = useHeaderHeight();
  const { t, i18n } = useLingui();
  const c = useColors();
  const queryClient = useQueryClient();
  const me = useQuery(orpc.me.get.queryOptions());
  const welcome = useQuery(orpc.onboarding.welcome.queryOptions());
  const actor = useDraftActor();
  const [draft, setDraft] = useDraft<IntroDraft>("intro");
  const setText = (next: string) => setDraft((current) => ({ ...current, text: next }));
  const seen = useMutation(orpc.onboarding.update.mutationOptions({ onSuccess: (data) => queryClient.setQueryData(orpc.onboarding.get.queryKey(), data) }));
  const markSeen = seen.mutate;
  useEffect(() => markSeen({ welcomeSeen: true }), [markSeen]);
  const introduce = useMutation({
    mutationFn: (post: Parameters<typeof client.posts.create>[0]) =>
      sendIntro(drafts, text, post, randomUUID, (input) => sendOnce(queryClient, () => client.posts.create(input))),
    onSuccess: async () => {
      haptics.success();
      await queryClient.invalidateQueries();
      router.replace("/");
    },
    onError: () => haptics.error(),
  });
  const w = welcome.data;
  const text = draft?.text ?? w?.introDraft ?? "";
  const ready = introReady(text, w?.introDraft ?? "");
  const canSend = ready && !introduce.isPending;
  const input = useRef<TextInputInstance>(null);
  // Focusing the draft selects its blank, after the tap has placed the cursor.
  const fillBlank = () => {
    const blank = selectBlank(text);
    if (!blank) return;
    setText(blank.text);
    setTimeout(() => input.current?.setSelection(blank.start, blank.end), 100);
  };
  const name = me.data?.displayName ?? "";
  const send = () => introduce.mutate({ spaceId: w!.introSpace!.id, title: t`Hi everyone, I'm ${name}`, body: textToDoc(text.trim()), topicIds: [] });
  const greeting = t`Welcome, ${name}`;
  const community = w?.community.name ?? "";
  const members = formatNumber(w?.memberCount ?? 0);
  const summary = joinSentences(i18n.locale, [
    plural(w?.memberCount ?? 0, { one: `${members} member in ${community}.`, other: `${members} members in ${community}.` }),
    w?.similar.length ? plural(w.similar.length, { one: "Meet the # person most like you.", other: "Meet the # people most like you." }) : "",
  ]);
  const space = w?.introSpace ? `${w.introSpace.emoji ? `${w.introSpace.emoji} ` : ""}${w.introSpace.name}` : "";
  const sayInSpace = t`Say something in ${space}`;
  const replaceHint = t`Finish the sentence in your own words, then post it.`;

  if (ios) {
    return (
      <View style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}>
        <Stack.Screen options={{ headerShown: true, title: t`Welcome`, headerTitle: "", headerBackVisible: false, headerTransparent: true, headerStyle: { backgroundColor: "transparent" }, headerShadowVisible: false }} />
        {w?.introSpace && <ScreenToolbar items={[{ label: t`Look around first`, onPress: () => router.replace("/") }]} />}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView
            style={{ flex: 1 }}
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 28, paddingTop: 12, paddingBottom: 32 }}
          >
            {!w ? (
              <SkeletonRows of={welcome} />
            ) : (
              <>
                <View style={{ gap: 10, paddingHorizontal: 20 }}>
                  <Text accessibilityRole="header" style={{ fontFamily: serif, fontSize: 34, lineHeight: 42, fontWeight: "700", color: c.label }}>
                    {greeting}
                  </Text>
                  <Text dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.secondaryLabel }}>
                    {summary}
                  </Text>
                  {w.community.introVideoUrl && (
                    <View style={{ flexDirection: "row", marginTop: 6 }}>
                      <Capsule label={t`Watch the intro video`} icon="play.fill" onPress={() => Linking.openURL(w.community.introVideoUrl!)} />
                    </View>
                  )}
                </View>
                {w.similar.length > 0 && (
                  <InsetGroup title={t`People most like you`}>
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
                    <Capsule prominent label={t`Enter the community`} onPress={() => router.replace("/")} />
                  </View>
                )}
              </>
            )}
          </ScrollView>
          {w?.introSpace && (
            <InputBar
              accessibilityLabel={t`Introduction`}
              placeholder={t`Introduce yourself`}
              inputRef={input}
              inputProps={{ onFocus: fillBlank, editable: !!actor && !introduce.isPending }}
              value={text}
              onChangeText={setText}
              canSend={canSend}
              sending={introduce.isPending}
              onSend={() => {
                haptics.light();
                send();
              }}
              above={
                <View style={{ gap: 2, paddingHorizontal: 4 }}>
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, fontWeight: "600", color: c.secondaryLabel }}>
                    {sayInSpace}
                  </Text>
                  {introduce.error ? (
                    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed }}>
                      {introduce.error.message}
                    </Text>
                  ) : !ready ? (
                    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
                      {replaceHint}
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
      <Stack.Screen options={{ headerShown: true, title: t`Welcome`, headerBackVisible: false }} />
      {/* Edge to edge the window does not resize for the keyboard (and the scroll view's own inset is iOS only). */}
      <KeyboardAvoidingView className="flex-1" behavior="padding" keyboardVerticalOffset={headerHeight}>
        <ScrollView automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive" contentContainerClassName="gap-6 p-4 pb-12" keyboardShouldPersistTaps="handled">
          {!w ? (
            <SkeletonRows of={welcome} />
          ) : (
            <>
              <View className="gap-2">
                <Heading>{greeting}</Heading>
                <Text className="text-body text-muted-foreground">{summary}</Text>
              </View>
              {w.community.introVideoUrl && <Button variant="outline" icon="play.fill" label={t`Watch the intro video`} onPress={() => Linking.openURL(w.community.introVideoUrl!)} />}
              {w.similar.length > 0 && (
                <View className="overflow-hidden rounded-xl border border-border">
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
                <View className="gap-3 rounded-xl border border-border p-4">
                  <Text className="text-h2 font-semibold text-foreground">{sayInSpace}</Text>
                  <Field ref={input} accessibilityLabel={t`Introduction`} onFocus={fillBlank} editable={!!actor && !introduce.isPending} multiline value={text} onChangeText={setText} className="min-h-32" />
                  {!ready && <Text className="text-meta text-muted-foreground">{replaceHint}</Text>}
                  {introduce.error && <Text className="text-sm text-destructive">{introduce.error.message}</Text>}
                  <View className="flex-row flex-wrap justify-end gap-2">
                    <Button variant="ghost" label={t`Look around first`} onPress={() => router.replace("/")} />
                    <Button label={t`Post it`} disabled={!canSend} onPress={send} />
                  </View>
                </View>
              )}
              {!w.introSpace && <Button label={t`Enter the community`} onPress={() => router.replace("/")} />}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}
