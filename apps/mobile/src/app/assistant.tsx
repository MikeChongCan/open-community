import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ASSISTANT_STATUS as STATUS, useAssistant, useRateAnswer, type AssistantMessage as Message } from "@/lib/assistant";
import { useColors } from "@/lib/colors";
import { useM3 } from "@/lib/theme";
import { useKeyboardShown } from "@/lib/chat-screens";
import { ActorAvatar } from "@/components/actor";
import { HeaderButton } from "@/components/header-button";
import { Citations, ONLY_VISIBLE } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { AgentBadge, Button } from "@/components/ui";

function MessageItem({ message }: { message: Message }) {
  const c = useColors();
  const rate = useRateAnswer();
  if (message.role === "member") {
    return (
      <View className="ml-10 self-end rounded-2xl rounded-br-md bg-accent px-3.5 py-2">
        <Text className="text-body text-foreground">{message.text}</Text>
      </View>
    );
  }
  return (
    <View className="flex-row gap-2.5">
      <ActorAvatar actor={message.author} size={28} />
      <View className="min-w-0 flex-1 gap-2">
        <View className="flex-row items-center gap-1.5">
          <Text className="text-meta font-medium text-foreground">{message.author.displayName}</Text>
          {message.author.kind === "agent" ? <AgentBadge /> : message.role === "human" ? <Text className="text-meta text-muted-foreground">（人工回复）</Text> : null}
        </View>
        <Text className="text-body text-foreground">{message.text}</Text>
        <Citations citations={message.citations} />
        {message.role === "agent" && (
          <View className="flex-row gap-1">
            {([true, false] as const).map((helpful) => (
              <Pressable
                key={String(helpful)}
                accessibilityRole="button"
                accessibilityLabel={helpful ? "有帮助" : "没帮助"}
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
 * 问知了 (design v0.4): the members' single entry to the community's agent. Its bio and suggested questions, answers
 * that cite only what the member can see, 有帮助/没帮助, history, and "没帮助，转给负责人" when an answer does not help.
 */
export default function Assistant() {
  const headerHeight = useHeaderHeight();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const m3 = useM3();
  const keyboard = useKeyboardShown();
  const android = Platform.OS === "android";
  const { info, history, conversation: c, showHistory, setShowHistory, text, setText, pending, ask, lastAgent, error, handOff, newConversation, openConversation } = useAssistant();
  const scroller = useRef<ScrollView>(null);
  const agent = info.data?.agent;
  return (
    // Android draws edge to edge (the window no longer resizes for the keyboard): pad on both platforms.
    <KeyboardAvoidingView className="flex-1 bg-background" behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "问知了",
          headerRight: () => (
            <View className="flex-row">
              <HeaderButton systemImage="clock.arrow.circlepath" label="历史" selected={showHistory} onPress={() => setShowHistory((v) => !v)} />
              <HeaderButton
                systemImage="square.and.pencil"
                label="新对话"
                onPress={newConversation}
              />
            </View>
          ),
        }}
      />
      <ScrollView ref={scroller} contentContainerClassName="gap-4 p-4" onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })} keyboardShouldPersistTaps="handled">
        <View className="flex-row items-center gap-3">
          {agent ? (
            <ActorAvatar actor={agent} size={40} />
          ) : (
            <View className="size-10 items-center justify-center rounded-[11px] border border-input bg-muted">
              <Text className="font-semibold text-foreground">知</Text>
            </View>
          )}
          <Text className="flex-1 text-meta text-muted-foreground">{info.data?.bio ?? info.data?.description ?? "社区里的任何问题"}</Text>
        </View>
        {c && c.status !== "ai" && (
          <View className="rounded-xl bg-muted px-3 py-2">
            <Text className="text-meta text-foreground">
              <Text className="font-medium">{STATUS[c.status]}</Text>
              <Text className="text-muted-foreground">
                {c.status === "human" ? ` · ${c.takenOverBy?.displayName ?? "负责人"} 正在回复你` : ` · ${info.data?.owner?.displayName ?? "负责人"} 会在这里回复你，知了暂时不回答`}
              </Text>
            </Text>
          </View>
        )}
        {info.isError && <Text className="text-sm text-muted-foreground">社区还没有设置知了。</Text>}
        {showHistory ? (
          <View className="gap-1">
            <Text className="text-xs font-medium text-muted-foreground">历史对话</Text>
            {history.data?.items.length === 0 && <Text className="py-6 text-center text-sm text-muted-foreground">还没有对话。</Text>}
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
                {STATUS[h.status] && <Text className="rounded-sm bg-muted px-1.5 text-xs text-muted-foreground">{STATUS[h.status]}</Text>}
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
                <Text className="text-meta text-accent-foreground">没帮助？转给负责人{info.data?.owner ? `（${info.data.owner.displayName}）` : ""}</Text>
              </Pressable>
            )}
          </>
        ) : (
          !pending &&
          info.data && (
            <View className="gap-2">
              {info.data.suggestedQuestions.length > 0 && <Text className="text-xs font-medium text-muted-foreground">可以这样问</Text>}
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
        {pending && <View accessibilityLabel="知了正在查找" className="h-16 rounded-xl bg-muted" />}
        {error && <Text className="text-sm text-destructive">{error.message}</Text>}
      </ScrollView>
      {/* Android: the input clears the gesture bar; the field is a filled pill with a send icon button (Material 3). */}
      <View className={android ? "gap-1 px-2 pt-2" : "gap-2 border-t border-border p-3"} style={android ? { paddingBottom: (keyboard ? 0 : insets.bottom) + 8 } : undefined}>
        {android ? (
          <View className="flex-row items-end gap-1">
            <TextInput
              accessibilityLabel="问题"
              placeholder={c && c.status !== "ai" ? "留言给负责人……" : "例如：第 3 课的模板在哪里下载？"}
              placeholderTextColor={colors.secondaryLabel}
              cursorColor={colors.tint as string}
              returnKeyType="send"
              value={text}
              onChangeText={setText}
              onSubmitEditing={() => text.trim() && !pending && ask(text.trim())}
              style={{ flex: 1, height: 48, borderRadius: 24, paddingHorizontal: 20, fontSize: 16, color: colors.label, backgroundColor: colors.secondarySystemFill }}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送"
              accessibilityState={{ disabled: !text.trim() || pending || info.isError }}
              disabled={!text.trim() || pending || info.isError}
              onPress={() => ask(text.trim())}
              className="size-12 items-center justify-center"
            >
              <View className={`size-10 items-center justify-center rounded-full ${!text.trim() || pending || info.isError ? "bg-muted" : "bg-primary"}`}>
                <Symbol name="paperplane.fill" size={20} color={!text.trim() || pending || info.isError ? colors.tertiaryLabel : (m3?.onPrimary ?? "#FFFFFF")} />
              </View>
            </Pressable>
          </View>
        ) : (
          <View className="flex-row gap-2">
            <TextInput
              accessibilityLabel="问题"
              className="h-11 flex-1 rounded-lg border border-input bg-background px-3 text-body text-foreground"
              placeholder={c && c.status !== "ai" ? "留言给负责人……" : "例如：第 3 课的模板在哪里下载？"}
              placeholderTextColor="#8f8a80"
              returnKeyType="send"
              value={text}
              onChangeText={setText}
              onSubmitEditing={() => text.trim() && !pending && ask(text.trim())}
            />
            <Button label="发送" disabled={!text.trim() || pending || info.isError} onPress={() => ask(text.trim())} />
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
