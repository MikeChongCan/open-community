import { Trans, useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ASSISTANT_STATUS as STATUS, useAssistant, useRateAnswer, type AssistantMessage as Message } from "@/lib/assistant";
import { useColors } from "@/lib/colors";
import { useKeyboardShown } from "@/lib/chat-screens";
import { RADIUS } from "@/lib/style";
import { ActorAvatar } from "@/components/actor";
import { HeaderButton } from "@/components/header-button";
import { Citations, ONLY_VISIBLE } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { Badge, AgentBadge, Button } from "@/components/ui";

function MessageItem({ message }: { message: Message }) {
  const { t } = useLingui();
  const c = useColors();
  const rate = useRateAnswer();
  if (message.role === "member") {
    return (
      <View className="ml-10 self-end rounded-xl rounded-br-md bg-accent px-3.5 py-2">
        <Text className="text-body text-foreground">{message.text}</Text>
      </View>
    );
  }
  return (
    <View className="flex-row gap-2.5">
      <ActorAvatar actor={message.author} size={28} />
      <View className="min-w-0 flex-1 gap-2">
        <View className="flex-row flex-wrap items-center gap-1.5">
          <Text className="shrink text-meta font-medium text-foreground">{message.author.displayName}</Text>
          {message.author.kind === "agent" ? (
            <AgentBadge />
          ) : message.role === "human" ? (
            <Text className="text-meta text-muted-foreground">
              <Trans>(Human reply)</Trans>
            </Text>
          ) : null}
        </View>
        <Text className="text-body text-foreground">{message.text}</Text>
        <Citations citations={message.citations} />
        {message.role === "agent" && (
          <View className="flex-row gap-1">
            {([true, false] as const).map((helpful) => (
              <Pressable
                key={String(helpful)}
                accessibilityRole="button"
                accessibilityLabel={helpful ? t`Helpful` : t`Not helpful`}
                accessibilityState={{ selected: message.helpful === helpful }}
                disabled={rate.pending}
                onPress={() => rate.set(message, helpful)}
                className={`size-9 items-center justify-center rounded-md ${message.helpful === helpful ? "bg-muted" : ""}`}
              >
                <Symbol
                  name={`${helpful ? "hand.thumbsup" : "hand.thumbsdown"}${message.helpful === helpful ? ".fill" : ""}`}
                  fallback={helpful ? (message.helpful === helpful ? "thumbs-up" : "thumbs-up-outline") : message.helpful === helpful ? "thumbs-down" : "thumbs-down-outline"}
                  size={18}
                  color={c.label}
                />
              </Pressable>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * Ask AI (design v0.4): the members' single entry to the community's agent. Its bio and suggested questions, answers
 * that cite only what the member can see, helpful / not helpful, history, and "Not helpful? Hand off" when an answer
 * does not help.
 */
export default function Assistant() {
  const { t } = useLingui();
  const headerHeight = useHeaderHeight();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardShown();
  const android = Platform.OS === "android";
  const { info, history, conversation: c, showHistory, setShowHistory, text, setText, pending, ask, lastAgent, error, handOff, newConversation, openConversation } = useAssistant();
  const scroller = useRef<ScrollViewInstance>(null);
  const agent = info.data?.agent;
  const takenOver = c?.takenOverBy?.displayName;
  const owner = info.data?.owner?.displayName;
  const placeholder = c && c.status !== "ai" ? t`Leave a message for the person in charge…` : t`For example: where can I download the template from lesson 3?`;
  return (
    // Android draws edge to edge (the window no longer resizes for the keyboard): pad on both platforms.
    <KeyboardAvoidingView className="flex-1 bg-background" behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: t`Ask AI`,
          headerRight: () => (
            <View className="flex-row">
              <HeaderButton systemImage="clock.arrow.circlepath" label={t`History`} selected={showHistory} onPress={() => setShowHistory((v) => !v)} />
              <HeaderButton systemImage="square.and.pencil" label={t`New chat`} onPress={newConversation} />
            </View>
          ),
        }}
      />
      <ScrollView ref={scroller} contentContainerClassName="gap-4 p-4" onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })} keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          {agent ? (
            <ActorAvatar actor={agent} size={40} />
          ) : (
            <View className="size-10 items-center justify-center rounded-lg border border-input bg-muted">
              <Symbol name="sparkles" size={18} color={colors.label} />
            </View>
          )}
          <Text className="flex-1 text-meta text-muted-foreground">{info.data?.bio ?? info.data?.description ?? t`Any question about the community`}</Text>
        </View>
        {c && c.status !== "ai" && (
          <View className="rounded-xl bg-muted px-3 py-2">
            <Text className="text-meta text-foreground">
              <Text className="font-medium">{STATUS[c.status]}</Text>
              <Text className="text-muted-foreground">
                {" · "}
                {c.status === "human"
                  ? takenOver
                    ? t`${takenOver} is replying to you`
                    : t`The person in charge is replying to you`
                  : owner
                    ? t`${owner} will reply to you here. The AI assistant is paused for now.`
                    : t`The person in charge will reply to you here. The AI assistant is paused for now.`}
              </Text>
            </Text>
          </View>
        )}
        {info.isError && (
          <Text className="text-sm text-muted-foreground">
            {t`This community hasn't set up its AI assistant yet.`}
          </Text>
        )}
        {showHistory ? (
          <View className="gap-1">
            <Text className="text-xs font-medium text-muted-foreground">
              <Trans>Past chats</Trans>
            </Text>
            {history.data?.items.length === 0 && (
              <Text className="py-6 text-center text-sm text-muted-foreground">
                <Trans>No chats yet.</Trans>
              </Text>
            )}
            {history.data?.items.map((h) => (
              <Pressable
                key={h.id}
                accessibilityRole="button"
                onPress={() => openConversation(h.id)}
                className="min-h-11 flex-row items-center gap-2 rounded-xl px-3 active:bg-muted"
              >
                <Text numberOfLines={1} className="flex-1 text-sm text-foreground">
                  {h.title}
                </Text>
                {STATUS[h.status] && <Badge>{STATUS[h.status]}</Badge>}
              </Pressable>
            ))}
          </View>
        ) : c ? (
          <>
            {c.messages.map((m) => (
              <MessageItem key={m.id} message={m} />
            ))}
            {c.status === "ai" && lastAgent && lastAgent.helpful !== true && (
              <Pressable accessibilityRole="button" disabled={handOff.isPending} onPress={() => handOff.mutate({ conversationId: c.id })} className="self-start py-2">
                <Text className="text-meta font-medium text-foreground">{owner ? t`Not helpful? Hand off to ${owner}` : t`Not helpful? Hand off to the person in charge`}</Text>
              </Pressable>
            )}
          </>
        ) : (
          !pending &&
          info.data && (
            <View className="gap-2">
              {info.data.suggestedQuestions.length > 0 && (
                <Text className="text-xs font-medium text-muted-foreground">
                  <Trans>Try asking</Trans>
                </Text>
              )}
              <View className="flex-row flex-wrap gap-2">
                {info.data.suggestedQuestions.map((sq) => (
                  <Pressable key={sq} accessibilityRole="button" onPress={() => ask(sq)} className="rounded-full border border-border px-3 py-2">
                    <Text className="text-meta text-foreground">{sq}</Text>
                  </Pressable>
                ))}
              </View>
            </View>
          )
        )}
        {pending && <View accessibilityLabel={t`The AI assistant is looking…`} className="h-16 rounded-xl bg-muted" />}
        {error && <Text className="text-sm text-destructive">{error.message}</Text>}
      </ScrollView>
      {/* Android: the input clears the gesture bar; the field is a filled pill with a send icon button (Material 3). */}
      <View className={android ? "gap-1 px-2 pt-2" : "gap-2 border-t border-border p-3"} style={android ? { paddingBottom: (keyboard ? 0 : insets.bottom) + 8 } : undefined}>
        {android ? (
          <View className="flex-row items-end gap-1">
            <TextInput
              accessibilityLabel={t`Question`}
              placeholder={placeholder}
              placeholderTextColor={colors.secondaryLabel}
              cursorColor={colors.tint as string}
              returnKeyType="send"
              value={text}
              onChangeText={setText}
              onSubmitEditing={() => text.trim() && !pending && ask(text.trim())}
              style={{ flex: 1, height: 48, borderRadius: RADIUS.full, paddingHorizontal: 20, fontSize: 16, color: colors.label, backgroundColor: colors.secondarySystemFill }}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t`Send`}
              accessibilityState={{ disabled: !text.trim() || pending || info.isError }}
              disabled={!text.trim() || pending || info.isError}
              onPress={() => ask(text.trim())}
              className="size-12 items-center justify-center"
            >
              <View className={`size-10 items-center justify-center rounded-full ${!text.trim() || pending || info.isError ? "bg-muted" : "bg-primary"}`}>
                <Symbol name="paperplane.fill" size={20} color={!text.trim() || pending || info.isError ? colors.tertiaryLabel : colors.onPrimary} />
              </View>
            </Pressable>
          </View>
        ) : (
          <View className="flex-row gap-2">
            <TextInput
              accessibilityLabel={t`Question`}
              className="h-11 flex-1 rounded-lg border border-input bg-background px-3 text-body text-foreground"
              placeholder={placeholder}
              placeholderTextColor="#8f8a80"
              returnKeyType="send"
              value={text}
              onChangeText={setText}
              onSubmitEditing={() => text.trim() && !pending && ask(text.trim())}
            />
            <Button label={t`Send`} disabled={!text.trim() || pending || info.isError} onPress={() => ask(text.trim())} />
          </View>
        )}
        <View className={android ? "flex-row items-center gap-1 px-3" : "flex-row items-center gap-1"}>
          <Symbol name="checkmark.shield" size={12} color={colors.secondaryLabel} />
          <Text className="flex-1 text-xs text-muted-foreground">{ONLY_VISIBLE}</Text>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
