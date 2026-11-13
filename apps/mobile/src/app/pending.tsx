import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

const date = (d: Date) => d.toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric" });

/** Before someone is a member: join questions, "等待审批", a rejection with the admin's note, or a ban. */
export default function Pending() {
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
    body = <Notice icon="nosign" title="你已无法访问这个社区" text="管理员已将你移出社区，无法再次申请加入。" />;
  } else if (status.error) {
    body = ios ? <EmptyState icon="exclamationmark.triangle" title="没能加载出来" description={status.error.message} /> : <Text className="text-destructive">{status.error.message}</Text>;
  } else if (status.data) {
    const { policy, questions, request } = status.data;
    const canReapply = request?.status === "rejected" && request.reapplyAfter !== null && request.reapplyAfter <= new Date();
    if (request?.status === "pending") {
      body = <Notice icon="hourglass" title="等待审批" text={`你的入群申请已于 ${date(request.createdAt)} 提交，管理员审核后会通知你。`} />;
    } else if (request?.status === "rejected" && !canReapply) {
      body = (
        <Notice
          icon="xmark.circle"
          title="申请未通过"
          text={[request.reviewNote && `管理员备注：${request.reviewNote}`, request.reapplyAfter ? `你可以在 ${date(request.reapplyAfter)} 之后重新申请。` : "这个社区不再接受你的申请。"]
            .filter(Boolean)
            .join("\n")}
        />
      );
    } else if (policy === "invite") {
      body = <Notice icon="envelope" title="仅限邀请加入" text="这个社区只接受受邀成员。请向管理员索取邀请链接。" />;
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
          {switchable && <Button small variant="secondary" label="切换社区" onPress={() => router.push("/communities")} />}
          <Button small variant="ghost" label="退出登录" onPress={signOut} />
        </View>
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="flex-grow justify-center gap-6 p-6">
      {body}
      {switchable && <Button variant="outline" label="切换社区" onPress={() => router.push("/communities")} />}
      <Pressable onPress={signOut}>
        <Text className="text-center text-sm text-muted-foreground">退出登录</Text>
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
  const queryClient = useQueryClient();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const apply = useMutation(orpc.join.apply.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const set = (id: string, value: string) => setAnswers({ ...answers, [id]: value });
  const input = "rounded-md border border-input bg-background px-3 py-2 text-body text-foreground";
  const c = useColors();
  const submit = () => apply.mutate({ answers: questions.map((q) => ({ questionId: q.id, answer: answers[q.id] ?? "" })) });
  if (ios) {
    return (
      <View style={{ gap: 24 }}>
        <View style={{ gap: 6, paddingHorizontal: 20 }}>
          <Text accessibilityRole="header" dynamicTypeRamp="largeTitle" style={{ fontSize: 34, fontWeight: "700", color: c.label }}>
            申请加入社区
          </Text>
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            这个社区需要管理员审批。{questions.length > 0 && "请先回答几个问题。"}
          </Text>
        </View>
        {questions.map((q) => (
          <InsetGroup key={q.id} header={`${q.prompt}${q.required ? "" : "（选填）"}`}>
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
                placeholder={q.kind === "email" ? "邮箱" : "你的回答"}
                placeholderTextColor={c.placeholderText}
                multiline={q.kind === "text"}
                autoCapitalize={q.kind === "email" ? "none" : "sentences"}
                keyboardType={q.kind === "email" ? "email-address" : "default"}
                maxLength={2000}
                value={answers[q.id] ?? ""}
                onChangeText={(t) => set(q.id, t)}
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
          <Button label="提交申请" disabled={apply.isPending} onPress={submit} />
        </View>
      </View>
    );
  }
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Heading className="text-title-sm">申请加入社区</Heading>
        <Text className="text-muted-foreground">这个社区需要管理员审批。{questions.length > 0 && "请先回答几个问题。"}</Text>
      </View>
      {questions.map((q) => (
        <View key={q.id} className="gap-1.5">
          <Text className="font-medium text-foreground">
            {q.prompt}
            {!q.required && <Text className="font-normal text-muted-foreground">（选填）</Text>}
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
              onChangeText={(t) => set(q.id, t)}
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
        <Text className="font-medium text-primary-foreground">提交申请</Text>
      </Pressable>
    </View>
  );
}
