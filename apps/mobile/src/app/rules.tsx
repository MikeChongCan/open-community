import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { ScrollView, Text, View } from "react-native";
import { formatDate, isEmptyDoc } from "@terminus/client";
import { orpc } from "@/lib/api";
import { RichText } from "@/components/rich-text";
import { InsetGroup } from "@/components/inset-grouped";
import { EmptyState, ListState } from "@/components/ui";
import { useColors } from "@/lib/colors";

const ios = process.env.EXPO_OS === "ios";

/** The community rules: everyone reads them here; admins edit them on the web. */
export default function Rules() {
  const { t } = useLingui();
  const rules = useQuery(orpc.community.rules.queryOptions());
  const me = useQuery(orpc.me.get.queryOptions());
  const c = useColors();
  const empty = me.data?.role === "admin" ? t`No community rules yet. Edit them on the Community rules page on the web.` : t`The admins haven't written any community rules yet.`;
  const date = rules.data?.updatedAt ? formatDate(rules.data.updatedAt) : null;
  const updated = date ? t`Updated ${date}` : undefined;
  if (ios) {
    return (
      <ScrollView style={{ flex: 1, backgroundColor: c.systemGroupedBackground }} contentContainerStyle={{ paddingTop: 8, paddingBottom: 40 }} contentInsetAdjustmentBehavior="automatic">
        <Stack.Screen options={{ headerShown: true, title: t`Community rules`, headerTransparent: true, headerStyle: { backgroundColor: "transparent" } }} />
        <ListState query={rules}>
          {!isEmptyDoc(rules.data?.rules) ? (
            <InsetGroup footer={updated}>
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
      <Stack.Screen options={{ headerShown: true, title: t`Community rules` }} />
      <ListState query={rules}>
        {updated && <Text className="text-meta text-muted-foreground">{updated}</Text>}
        {!isEmptyDoc(rules.data?.rules) ? (
          <View className="rounded-xl border border-border p-5">
            <RichText doc={rules.data?.rules} />
          </View>
        ) : (
          <Text className="rounded-xl border border-border p-6 text-center text-sm text-muted-foreground">
            {empty}
          </Text>
        )}
      </ListState>
    </ScrollView>
  );
}
