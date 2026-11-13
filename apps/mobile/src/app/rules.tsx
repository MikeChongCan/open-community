import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { isEmptyDoc } from "@terminus/client";
import { orpc } from "@/lib/api";
import { RichText } from "@/components/rich-text";
import { InsetGroup } from "@/components/inset-grouped";
import { EmptyState, ListState } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

/** The community rules: everyone reads them here; admins edit them on the web. */
export default function Rules() {
  const rules = useQuery(orpc.community.rules.queryOptions());
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const empty = me.data?.role === "admin" ? "还没有写社区规则。请在网页版的「社区规则」页编辑。" : "管理员还没有写社区规则。";
  if (ios) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ headerShown: true, title: "社区规则", headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
        <ListState query={rules}>
          {!isEmptyDoc(rules.data?.rules) ? (
            <InsetGroup footer={rules.data?.updatedAt ? `更新于 ${rules.data.updatedAt.toLocaleDateString("zh-CN")}` : undefined}>
              <View style={{ padding: 16 }}>
                <RichText doc={rules.data?.rules} />
              </View>
            </InsetGroup>
          ) : (
            <EmptyState icon="list.bullet" title={empty} />
          )}
        </ListState>
      </ScrollView>
    );
  }
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-4 p-4 pb-12">
      <Stack.Screen options={{ headerShown: true, title: "社区规则" }} />
      <ListState query={rules}>
        {rules.data?.updatedAt && <Text className="text-meta text-muted-foreground">更新于 {rules.data.updatedAt.toLocaleDateString("zh-CN")}</Text>}
        {!isEmptyDoc(rules.data?.rules) ? (
          <View className="rounded-2xl border border-border p-5">
            <RichText doc={rules.data?.rules} />
          </View>
        ) : (
          <Text className="rounded-2xl border border-border p-6 text-center text-sm text-muted-foreground">
            {empty}
          </Text>
        )}
      </ListState>
    </ScrollView>
  );
}
