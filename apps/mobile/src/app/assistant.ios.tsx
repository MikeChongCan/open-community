import { Trans, useLingui } from "@lingui/react/macro";
import { Stack } from "expo-router";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useRef } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, Text, View, type ScrollViewInstance } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { InputBar } from "@/components/keyboard-bar";
import { Citations, ONLY_VISIBLE } from "@/components/search";
import { Symbol } from "@/components/symbol";
import { AgentBadge, ListRow } from "@/components/ui";
import { ASSISTANT_STATUS, useAssistant, useRateAnswer, type AssistantMessage } from "@/lib/assistant";
import { useColors, useNavColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { PRESSED_OPACITY, RADIUS } from "@/lib/style";

const group = { marginHorizontal: 16, borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden" } as const;

function SectionHeader({ children }: { children: string }) {
  const c = useColors();
  return (
    <Text dynamicTypeRamp="footnote" style={{ marginHorizontal: 32, marginBottom: 6, fontSize: 13, color: c.secondaryLabel }}>
      {children}
    </Text>
  );
}

function MessageItem({ message }: { message: AssistantMessage }) {
  const { t } = useLingui();
  const c = useColors();
  const rate = useRateAnswer();
  if (message.role === "member") {
    return (
      <View style={{ alignSelf: "flex-end", maxWidth: "80%", marginHorizontal: 16, paddingHorizontal: 13, paddingVertical: 8, borderRadius: RADIUS.sheet, borderCurve: "continuous", backgroundColor: c.tint }}>
        <Text selectable dynamicTypeRamp="body" style={{ fontSize: 17, lineHeight: 22, color: c.onPrimary }}>
          {message.text}
        </Text>
      </View>
    );
  }
  return (
    <View style={[group, { padding: 14, gap: 10, backgroundColor: c.secondarySystemGroupedBackground }]}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <ActorAvatar actor={message.author} size={24} />
        <Text dynamicTypeRamp="subheadline" style={{ flexShrink: 1, fontSize: 15, fontWeight: "600", color: c.label }}>
          {message.author.displayName}
        </Text>
        {message.author.kind === "agent" ? (
          <AgentBadge />
        ) : message.role === "human" ? (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
            <Trans>Human reply</Trans>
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
                accessibilityLabel={helpful ? t`Helpful` : t`Not helpful`}
                accessibilityState={{ selected: on, disabled: rate.pending }}
                disabled={rate.pending}
                onPress={() => rate.set(message, helpful)}
                style={({ pressed }) => ({ width: 44, height: 44, alignItems: "center", justifyContent: "center", opacity: pressed ? PRESSED_OPACITY : 1 })}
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

/** Ask AI on iOS: answers on grouped blocks, my questions as bubbles, an iMessage-style bar above the keyboard. */
export default function Assistant() {
  const { t } = useLingui();
  const c = useColors();
  const nav = useNavColors();
  const headerHeight = useHeaderHeight();
  const { info, history, conversation, showHistory, setShowHistory, text, setText, pending, ask, lastAgent, error, handOff, newConversation, openConversation } = useAssistant();
  const scroller = useRef<ScrollViewInstance>(null);
  const agent = info.data?.agent;
  const canAsk = !!text.trim() && !pending && !info.isError;
  const submit = () => {
    if (!canAsk) return;
    haptics.light();
    ask(text.trim());
  };
  const items = history.data?.items ?? [];
  const takenOver = conversation?.takenOverBy?.displayName;
  const owner = info.data?.owner?.displayName;
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <Stack.Screen options={{ headerShown: true, title: t`Ask AI`, headerStyle: { backgroundColor: nav.groupedBackground } }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="clock.arrow.circlepath" accessibilityLabel={t`History`} selected={showHistory} tintColor={c.label} onPress={() => { haptics.selection(); setShowHistory((v) => !v); }} />
        <Stack.Toolbar.Button icon="square.and.pencil" accessibilityLabel={t`New chat`} tintColor={c.label} onPress={() => { haptics.selection(); newConversation(); }} />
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
            <View className="items-center justify-center border-input bg-muted" style={{ width: 44, height: 44, borderRadius: RADIUS.container, borderCurve: "continuous", borderWidth: 1.5 }}>
              <Symbol name="sparkles" size={22} color={c.secondaryLabel} />
            </View>
          )}
          <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, lineHeight: 20, color: c.secondaryLabel }}>
            {info.data?.bio ?? info.data?.description ?? t`Any question about the community`}
          </Text>
        </View>
        {conversation && conversation.status !== "ai" && (
          <View style={[group, { flexDirection: "row", gap: 10, padding: 12, backgroundColor: c.secondarySystemGroupedBackground }]}>
            <Symbol name="person.fill" size={18} color={c.systemOrange} />
            <Text dynamicTypeRamp="subheadline" style={{ flex: 1, fontSize: 15, color: c.label }}>
              <Text style={{ fontWeight: "600" }}>{ASSISTANT_STATUS[conversation.status]}</Text>
              <Text style={{ color: c.secondaryLabel }}>
                {" · "}
                {conversation.status === "human"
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
          <Text dynamicTypeRamp="subheadline" style={{ marginHorizontal: 16, fontSize: 15, color: c.secondaryLabel }}>
            {t`This community hasn't set up its AI assistant yet.`}
          </Text>
        )}
        {showHistory ? (
          <View>
            <SectionHeader>{t`Past chats`}</SectionHeader>
            {items.length === 0 ? (
              <Text dynamicTypeRamp="subheadline" style={{ paddingVertical: 24, textAlign: "center", fontSize: 15, color: c.secondaryLabel }}>
                <Trans>No chats yet.</Trans>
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
                <Symbol name="person.crop.circle" size={17} color={c.secondaryLabel} />
                <Text dynamicTypeRamp="subheadline" style={{ flexShrink: 1, fontSize: 15, fontWeight: "600", color: c.label }}>
                  {owner ? t`Not helpful? Hand off to ${owner}` : t`Not helpful? Hand off to the person in charge`}
                </Text>
              </Pressable>
            )}
          </>
        ) : (
          !pending &&
          info.data &&
          info.data.suggestedQuestions.length > 0 && (
            <View>
              <SectionHeader>{t`Try asking`}</SectionHeader>
              <View style={group}>
                {info.data.suggestedQuestions.map((sq, i, all) => (
                  <ListRow key={sq} label={sq} icon="sparkles" iconColor={c.systemIndigo} separator={i < all.length - 1} onPress={() => { haptics.selection(); ask(sq); }} />
                ))}
              </View>
            </View>
          )
        )}
        {pending && (
          <View accessible accessibilityLabel={t`The AI assistant is looking…`} style={[group, { gap: 8, padding: 14, backgroundColor: c.secondarySystemGroupedBackground }]}>
            {(["40%", "100%", "70%"] as const).map((width) => (
              <View key={width} style={{ width, height: 14, borderRadius: RADIUS.label, backgroundColor: c.tertiarySystemFill }} />
            ))}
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
        accessibilityLabel={t`Question`}
        placeholder={conversation && conversation.status !== "ai" ? t`Leave a message for the person in charge…` : t`For example: where can I download the template from lesson 3?`}
        below={
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 }}>
            <Symbol name="checkmark.shield" size={12} color={c.secondaryLabel} />
            <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel }}>
              {ONLY_VISIBLE}
            </Text>
          </View>
        }
      />
    </KeyboardAvoidingView>
  );
}
