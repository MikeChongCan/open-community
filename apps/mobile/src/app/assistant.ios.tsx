import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, Text, View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { InputBar } from "@/components/keyboard-bar";
import { Citations, ONLY_VISIBLE } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { AgentBadge, ListRow } from "@/components/ui";
import { ASSISTANT_STATUS, useAssistant, useRateAnswer, type AssistantMessage } from "@/lib/assistant";
import { useColors, useNavColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

const WHITE = "#FFFFFF";
const group = { marginHorizontal: 16, borderRadius: 12, borderCurve: "continuous", overflow: "hidden" } as const;

function SectionHeader({ children }: { children: string }) {
  const c = useColors();
  return (
    <Text dynamicTypeRamp="footnote" style={{ marginHorizontal: 32, marginBottom: 6, fontSize: 13, color: c.secondaryLabel }}>
      {children}
    </Text>
  );
}

function MessageItem({ message }: { message: AssistantMessage }) {
  const c = useColors();
  const rate = useRateAnswer();
  if (message.role === "member") {
    return (
      <View style={{ alignSelf: "flex-end", maxWidth: "80%", marginHorizontal: 16, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 19, borderCurve: "continuous", backgroundColor: c.tint }}>
        <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 22, color: WHITE }}>
          {message.text}
        </Text>
      </View>
    );
  }
  return (
    <View style={[group, { padding: 14, gap: 10, backgroundColor: c.secondarySystemGroupedBackground }]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <ActorAvatar actor={message.author} size={24} showLevel={false} />
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, fontWeight: "600", color: c.label }}>
          {message.author.displayName}
        </Text>
        {message.author.kind === "agent" ? (
          <AgentBadge />
        ) : message.role === "human" ? (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
            人工回复
          </Text>
        ) : null}
      </View>
      <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 24, color: c.label }}>
        {message.text}
      </Text>
      <Citations citations={message.citations} />
      {message.role === "agent" && (
        <View style={{ flexDirection: "row", gap: 4, marginLeft: -10, marginBottom: -8 }}>
          {([true, false] as const).map((helpful) => {
            const on = message.helpful === helpful;
            return (
              <Pressable
                key={String(helpful)}
                accessibilityRole="button"
                accessibilityLabel={helpful ? "有帮助" : "没帮助"}
                accessibilityState={{ selected: on, disabled: rate.pending }}
                disabled={rate.pending}
                onPress={() => rate.set(message, helpful)}
                style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.5 : 1 })}
              >
                <Symbol name={`${helpful ? "hand.thumbsup" : "hand.thumbsdown"}${on ? ".fill" : ""}`} size={18} color={on ? c.tint : c.secondaryLabel} />
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** 问知了 on iOS: answers on grouped blocks, my questions as bubbles, an iMessage-style bar above the keyboard. */
export default function Assistant() {
  const c = useColors();
  const nav = useNavColors();
  const headerHeight = useHeaderHeight();
  const { info, history, conversation, showHistory, setShowHistory, text, setText, pending, ask, lastAgent, error, handOff, newConversation, openConversation } = useAssistant();
  const scroller = useRef<ScrollView>(null);
  const agent = info.data?.agent;
  const canAsk = !!text.trim() && !pending && !info.isError;
  const submit = () => {
    if (!canAsk) return;
    haptics.light();
    ask(text.trim());
  };
  const items = history.data?.items ?? [];
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ headerShown: true, title: "问知了", headerStyle: { backgroundColor: nav.groupedBackground } }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="clock.arrow.circlepath" accessibilityLabel="历史" selected={showHistory} tintColor={c.tint} onPress={() => { haptics.selection(); setShowHistory((v) => !v); }} />
        <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel="新对话" tintColor={c.tint} onPress={() => { haptics.selection(); newConversation(); }} />
      </Stack.Toolbar>
      <ScrollView
        ref={scroller}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 16, paddingVertical: 16 }}
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: true })}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 16 }}>
          {agent ? (
            <ActorAvatar actor={agent} size={44} />
          ) : (
            <View style={{ width: 44, height: 44, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.tint }}>
              <Symbol name="sparkles" size={22} color={WHITE} />
            </View>
          )}
          <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
            {info.data?.bio ?? info.data?.description ?? "社区里的任何问题"}
          </Text>
        </View>
        {conversation && conversation.status !== "ai" && (
          <View style={[group, { flexDirection: "row", gap: 10, padding: 12, backgroundColor: c.secondarySystemGroupedBackground }]}>
            <Symbol name="person.fill" size={18} color={c.systemOrange} />
            <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.label }}>
              <Text style={{ fontWeight: "600" }}>{ASSISTANT_STATUS[conversation.status]}</Text>
              <Text style={{ color: c.secondaryLabel }}>
                {conversation.status === "human"
                  ? ` · ${conversation.takenOverBy?.displayName ?? "负责人"} 正在回复你`
                  : ` · ${info.data?.owner?.displayName ?? "负责人"} 会在这里回复你，知了暂时不回答`}
              </Text>
            </Text>
          </View>
        )}
        {info.isError && (
          <Text dynamicTypeRamp="subheadline" style={{ marginHorizontal: 16, fontSize: 15, color: c.secondaryLabel }}>
            社区还没有设置知了。
          </Text>
        )}
        {showHistory ? (
          <View>
            <SectionHeader>历史对话</SectionHeader>
            {items.length === 0 ? (
              <Text dynamicTypeRamp="subheadline" style={{ paddingVertical: 24, textAlign: "center", fontSize: 15, color: c.secondaryLabel }}>
                还没有对话。
              </Text>
            ) : (
              <View style={group}>
                {items.map((h, i) => (
                  <ListRow key={h.id} label={h.title} value={ASSISTANT_STATUS[h.status]} separator={i < items.length - 1} onPress={() => openConversation(h.id)} />
                ))}
              </View>
            )}
          </View>
        ) : conversation ? (
          <>
            {conversation.messages.map((m) => (
              <MessageItem key={m.id} message={m} />
            ))}
            {conversation.status === "ai" && lastAgent && lastAgent.helpful !== true && (
              <Pressable
                accessibilityRole="button"
                disabled={handOff.isPending}
                onPress={() => { haptics.selection(); handOff.mutate({ conversationId: conversation.id }); }}
                style={({ pressed }) => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, marginHorizontal: 16, opacity: pressed || handOff.isPending ? 0.5 : 1 })}
              >
                <Symbol name="person.crop.circle" size={17} color={c.tint} />
                <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.tint }}>
                  没帮助？转给负责人{info.data?.owner ? `（${info.data.owner.displayName}）` : ""}
                </Text>
              </Pressable>
            )}
          </>
        ) : (
          !pending &&
          info.data &&
          info.data.suggestedQuestions.length > 0 && (
            <View>
              <SectionHeader>可以这样问</SectionHeader>
              <View style={group}>
                {info.data.suggestedQuestions.map((sq, i, all) => (
                  <ListRow key={sq} label={sq} icon="sparkles" iconColor={c.systemIndigo} separator={i < all.length - 1} onPress={() => { haptics.selection(); ask(sq); }} />
                ))}
              </View>
            </View>
          )
        )}
        {pending && (
          <View accessibilityLabel="知了正在查找" style={[group, { flexDirection: "row", alignItems: "center", gap: 10, padding: 14, backgroundColor: c.secondarySystemGroupedBackground }]}>
            <ActivityIndicator size="small" />
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
              知了正在查找…
            </Text>
          </View>
        )}
        {error && (
          <Text dynamicTypeRamp="footnote" style={{ marginHorizontal: 16, fontSize: 13, color: c.destructive }}>
            {error.message}
          </Text>
        )}
      </ScrollView>
      <InputBar
        value={text}
        onChangeText={setText}
        onSend={submit}
        canSend={canAsk}
        sending={pending}
        accessibilityLabel="问题"
        placeholder={conversation && conversation.status !== "ai" ? "留言给负责人……" : "例如：第 3 课的模板在哪里下载？"}
        below={
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}>
            <Symbol name="checkmark.shield" size={12} color={c.secondaryLabel} />
            <Text dynamicTypeRamp="caption1" style={{ fontSize: 12, color: c.secondaryLabel }}>
              {ONLY_VISIBLE}
            </Text>
          </View>
        }
      />
    </KeyboardAvoidingView>
  );
}
