import { useLingui } from "@lingui/react/macro";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { formatDate } from "@terminus/client";
import { Redirect, router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { authClient, orpc } from "@/lib/api";
import { InsetGroup, RowSeparator } from "@/components/inset-grouped";
import { Symbol } from "@/components/symbol";
import { Button, EmptyState, Heading } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";

const ios = process.env.EXPO_OS === "ios";

/** Before someone is a member: join questions, "Waiting for approval", a rejection with the admin's note, or a ban. */
export default function Pending() {
  const { t } = useLingui();
  const session = authClient.useSession();
  const queryClient = useQueryClient();
  const status = useQuery({ ...orpc.join.status.queryOptions(), retry: false, refetchInterval: 60_000 });
  const mine = useQuery({ ...orpc.me.communities.queryOptions(), retry: false });
  const switchable = (mine.data?.items.length ?? 0) > 1;
  const signOut = async () => {
    await authClient.signOut();
    queryClient.clear();
  };

  // Approved (or let in by an invite): drop the cached "pending" profile before entering.
  const active = status.data?.memberStatus === "active";
  useEffect(() => {
    if (!active) return;
    queryClient.resetQueries().then(() => router.replace("/"));
  }, [active, queryClient]);

  const c = useColors();
  if (!session.isPending && !session.data) return <Redirect href="/login" />;

  let body: React.ReactNode = null;
  if ((status.error as { code?: string } | null)?.code === "BANNED") {
    body = <Notice icon="nosign" title={t`You no longer have access to this community`} text={t`An admin removed you from the community. You can't apply to join again.`} />;
  } else if (status.error) {
    body = ios ? <EmptyState icon="exclamationmark.triangle" title={t`Couldn't load this`} description={status.error.message} /> : <Text className="text-destructive">{status.error.message}</Text>;
  } else if (status.data) {
    const { policy, questions, request } = status.data;
    const canReapply = request?.status === "rejected" && request.reapplyAfter !== null && request.reapplyAfter <= new Date();
    if (request?.status === "pending") {
      const submitted = formatDate(request.createdAt);
      body = <Notice icon="hourglass" title={t`Waiting for approval`} text={t`You sent your join request on ${submitted}. We'll let you know once an admin has reviewed it.`} />;
    } else if (request?.status === "rejected" && !canReapply) {
      const note = request.reviewNote;
      const after = request.reapplyAfter ? formatDate(request.reapplyAfter) : null;
      body = (
        <Notice
          icon="xmark.circle"
          title={t`Request not approved`}
          text={[note && t`Note from the admin: ${note}`, after ? t`You can apply again after ${after}.` : t`This community no longer accepts applications from you.`]
            .filter(Boolean)
            .join("\n")}
        />
      );
    } else if (policy === "invite") {
      body = <Notice icon="envelope" title={t`Invite only`} text={t`This community only accepts invited members. Ask an admin for an invite link.`} />;
    } else {
      body = <ApplyForm questions={questions} />;
    }
  }

  if (ios) {
    return (
      <ScrollView
        style={{ flex: 1, backgroundColor: c.systemGroupedBackground }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center", gap: 24, paddingVertical: 40 }}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
      >
        {body}
        <View style={{ alignItems: "center" }}>
          {switchable && <Button small variant="secondary" label={t`Switch community`} onPress={() => router.push("/communities")} />}
          <Button small variant="ghost" label={t`Sign out`} onPress={signOut} />
        </View>
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="flex-grow justify-center gap-6 p-6">
      {body}
      {switchable && <Button variant="outline" label={t`Switch community`} onPress={() => router.push("/communities")} />}
      <Pressable onPress={signOut}>
        <Text className="text-center text-sm text-muted-foreground">{t`Sign out`}</Text>
      </Pressable>
    </ScrollView>
  );
}

function Notice({ title, text, icon }: { title: string; text: string; icon: string }) {
  // iOS: the system's "content unavailable" look, an SF Symbol over the title.
  if (ios) return <EmptyState icon={icon} title={title} description={text} />;
  return (
    <View className="gap-2 rounded-xl border border-border p-6">
      <Heading className="text-center text-title-sm">{title}</Heading>
      <Text className="text-center leading-6 text-muted-foreground">{text}</Text>
    </View>
  );
}

type Question = { id: string; kind: "text" | "choice" | "email"; prompt: string; options: string[]; required: boolean };

function ApplyForm({ questions }: { questions: Question[] }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const apply = useMutation(orpc.join.apply.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const set = (id: string, value: string) => setAnswers({ ...answers, [id]: value });
  const input = "rounded-md border border-input bg-background px-3 py-2 text-body text-foreground";
  const c = useColors();
  const submit = () => apply.mutate({ answers: questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })) });
  const intro = questions.length > 0 ? t`This community needs admin approval. Please answer a few questions first.` : t`This community needs admin approval.`;
  const optional = t`(optional)`;
  if (ios) {
    return (
      <View style={{ gap: 24 }}>
        <View style={{ gap: 6, paddingHorizontal: 20 }}>
          <Text accessibilityRole="header" dynamicTypeRamp="largeTitle" style={{ fontSize: 34, fontWeight: "700", color: c.label }}>
            {t`Ask to join the community`}
          </Text>
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            {intro}
          </Text>
        </View>
        {questions.map((q) => (
          <InsetGroup key={q.id} header={q.required ? q.prompt : `${q.prompt} ${optional}`}>
            {q.kind === "choice" ? (
              q.options.map((o, i) => (
                <Pressable
                  key={o}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: answers[q.id] === o }}
                  onPress={() => {
                    haptics.selection();
                    set(q.id, o);
                  }}
                  style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", paddingHorizontal: 16, backgroundColor: pressed ? c.systemFill : undefined })}
                >
                  <Text dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label, paddingVertical: 11 }}>
                    {o}
                  </Text>
                  {answers[q.id] === o && <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} />}
                  {i < q.options.length - 1 && <RowSeparator />}
                </Pressable>
              ))
            ) : (
              <TextInput
                accessibilityLabel={q.prompt}
                placeholder={q.kind === "email" ? t`Email` : t`Your answer`}
                placeholderTextColor={c.placeholderText}
                multiline={q.kind === "text"}
                autoCapitalize={q.kind === "email" ? "none" : "sentences"}
                keyboardType={q.kind === "email" ? "email-address" : "default"}
                maxLength={2000}
                value={answers[q.id] ?? ""}
                onChangeText={(text) => set(q.id, text)}
                style={{ minHeight: q.kind === "text" ? 88 : 44, paddingHorizontal: 16, paddingTop: q.kind === "text" ? 11 : 0, paddingBottom: q.kind === "text" ? 11 : 0, fontSize: 17, color: c.label, textAlignVertical: q.kind === "text" ? "top" : "center" }}
              />
            )}
          </InsetGroup>
        ))}
        {apply.error && (
          <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.systemRed, paddingHorizontal: 32 }}>
            {apply.error.message}
          </Text>
        )}
        <View style={{ paddingHorizontal: 16 }}>
          <Button label={t`Submit request`} disabled={apply.isPending} onPress={submit} />
        </View>
      </View>
    );
  }
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Heading className="text-title-sm">{t`Ask to join the community`}</Heading>
        <Text className="text-muted-foreground">{intro}</Text>
      </View>
      {questions.map((q) => (
        <View key={q.id} className="gap-1.5">
          <Text className="font-medium text-foreground">
            {q.prompt}
            {!q.required && <Text className="font-normal text-muted-foreground"> {optional}</Text>}
          </Text>
          {q.kind === "choice" ? (
            <View className="flex-row flex-wrap gap-2">
              {q.options.map((o) => (
                <Pressable key={o} onPress={() => set(q.id, o)} className={`rounded-full border px-3 py-1.5 ${answers[q.id] === o ? "border-primary bg-primary" : "border-border"}`}>
                  <Text className={answers[q.id] === o ? "text-primary-foreground" : "text-foreground"}>{o}</Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <TextInput
              className={input}
              multiline={q.kind === "text"}
              autoCapitalize={q.kind === "email" ? "none" : "sentences"}
              keyboardType={q.kind === "email" ? "email-address" : "default"}
              maxLength={2000}
              value={answers[q.id] ?? ""}
              onChangeText={(text) => set(q.id, text)}
            />
          )}
        </View>
      ))}
      {apply.error && <Text className="text-sm text-destructive">{apply.error.message}</Text>}
      <Pressable
        className="h-11 items-center justify-center rounded-md bg-primary disabled:opacity-50"
        disabled={apply.isPending}
        onPress={submit}
      >
        <Text className="font-medium text-primary-foreground">{t`Submit request`}</Text>
      </Pressable>
    </View>
  );
}
