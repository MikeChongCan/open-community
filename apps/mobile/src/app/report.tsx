import { useLingui } from "@lingui/react/macro";
import { useMutation } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { closeScreen } from "@/lib/close-screen";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { REPORT_REASONS, type ReportReason } from "@terminus/client";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { RADIUS } from "@/lib/style";
import type { ReportSubject } from "@/components/report";
import { Symbol } from "@/components/symbol";
import { Button, Field, Heading, SheetBar } from "@/components/ui";
import { useSafeAreaInsets } from "react-native-safe-area-context";

const ios = process.env.EXPO_OS === "ios";
const reasons = Object.keys(REPORT_REASONS) as ReportReason[];

/**
 * Report (design: the report dialog), a native sheet sized to its content: a reason and an optional note;
 * admins and moderators handle it. Opened with `openReport` from components/report. iOS: the system sheet header and
 * the reasons as one inset group with a check mark, as in Settings.
 */
export default function Report() {
  const insets = useSafeAreaInsets();
  const { t } = useLingui();
  const c = useColors();
  const subject = useLocalSearchParams<ReportSubject>();
  const [reason, setReason] = useState<ReportReason>("harassment");
  const [note, setNote] = useState("");
  const label = subject.label;
  const title = t`Report: ${label}`;
  const report = useMutation(orpc.reports.create.mutationOptions({ onSuccess: () => haptics.success() }));
  const pick = (r: ReportReason) => {
    haptics.selection();
    setReason(r);
  };
  if (report.isSuccess) {
    return (
      <View className={ios ? undefined : "gap-3 p-5 pt-7"} style={ios ? { gap: 12, paddingHorizontal: 20, paddingTop: 28, paddingBottom: 16, alignItems: "center" } : { paddingBottom: insets.bottom + 20 }}>
        {ios && <Symbol name="checkmark.circle.fill" size={44} color={c.systemGreen} />}
        <Heading className="text-title-sm" style={ios ? { fontSize: 22, textAlign: "center" } : undefined}>
          {t`Reported`}
        </Heading>
        <Text className="text-sm text-muted-foreground" style={ios ? { fontSize: 15, color: c.secondaryLabel, textAlign: "center" } : undefined}>
          {t`Admins and moderators will review it. They won't know it was you.`}
        </Text>
        <Button label={t`OK`} className={ios ? "self-stretch" : undefined} onPress={() => closeScreen()} />
      </View>
    );
  }
  const submit = { label: t`Submit`, danger: true, disabled: report.isPending, onPress: () => report.mutate({ subjectType: subject.type, subjectId: subject.id, reason, note: note || null }) };
  if (ios) {
    return (
      <View style={{ gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}>
        <SheetBar title={title} submit={submit} onClose={() => closeScreen()} />
        <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel, paddingHorizontal: 4 }}>
          {t`Reports go to the admins and moderators.`}
        </Text>
        <View accessibilityRole="radiogroup" style={{ borderRadius: RADIUS.container, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemBackground }}>
          {reasons.map((r, i) => (
            <Pressable
              key={r}
              accessibilityRole="radio"
              accessibilityState={{ checked: reason === r }}
              onPress={() => pick(r)}
              style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 14, backgroundColor: pressed ? c.systemFill : undefined })}
            >
              <View style={{ flex: 1, paddingVertical: 11, gap: 2 }}>
                <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: c.label }}>
                  {REPORT_REASONS[r]}
                </Text>
                {r === "guidelines" && (
                  <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.tint }} onPress={() => router.replace("/rules")}>
                    {t`View community rules`}
                  </Text>
                )}
              </View>
              {reason === r && <Symbol name="checkmark" size={17} weight="semibold" color={c.tint} />}
              {i < reasons.length - 1 && <View style={{ position: "absolute", left: 16, right: 0, bottom: 0, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />}
            </Pressable>
          ))}
        </View>
        <Field multiline maxLength={1000} placeholder={t`Add details (optional)`} value={note} onChangeText={setNote} error={report.error?.message} />
      </View>
    );
  }
  return (
    <View className="gap-3 p-5 pt-4" style={{ paddingBottom: insets.bottom + 20 }}>
      <SheetBar title={title} submit={submit} onClose={() => closeScreen()} />
      <Text className="text-sm text-muted-foreground">{t`Reports go to the admins and moderators.`}</Text>
      <View accessibilityRole="radiogroup" className="gap-2">
        {reasons.map((r) => (
          <Pressable
            key={r}
            accessibilityRole="radio"
            accessibilityState={{ checked: reason === r }}
            onPress={() => pick(r)}
            className={`min-h-11 flex-row items-center gap-3 rounded-lg border px-3 ${reason === r ? "border-accent-foreground/40 bg-accent" : "border-border"}`}
          >
            <Symbol name={reason === r ? "checkmark.circle.fill" : "circle"} size={18} color={reason === r ? c.tint : c.secondaryLabel} />
            <Text className="flex-1 text-body text-foreground">{REPORT_REASONS[r]}</Text>
            {r === "guidelines" && (
              <Text className="text-xs text-accent-foreground" onPress={() => router.replace("/rules")}>
                {t`View community rules`}
              </Text>
            )}
          </Pressable>
        ))}
      </View>
      <Field multiline maxLength={1000} placeholder={t`Add details (optional)`} value={note} onChangeText={setNote} />
      {report.error && <Text className="text-sm text-destructive">{report.error.message}</Text>}
    </View>
  );
}
