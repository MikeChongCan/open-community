import { Trans, useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { router, type Href } from "expo-router";
import { useState } from "react";
import { Linking, Pressable, ScrollView, Text, useWindowDimensions, View } from "react-native";
import { formatList } from "@terminus/client";
import { ProgressRing } from "@/components/progress-ring";
import { Symbol } from "@/components/symbol";
import { Button, FormSheet } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { stepHref, useGetStarted, useMissingProfileFields } from "@/lib/home-feed";
import { PRESSED_OPACITY, RADIUS, RIPPLE } from "@/lib/style";

const ios = process.env.EXPO_OS === "ios";

function Line({ done, title, description, onPress, children }: { done: boolean; title: string; description?: string | null; onPress?: () => void; children?: React.ReactNode }) {
  const c = useColors();
  return (
    <View style={{ paddingVertical: 4, gap: 4 }}>
      <Pressable android_ripple={RIPPLE}
        accessibilityRole={onPress ? "button" : undefined}
        accessibilityState={{ checked: done }}
        disabled={!onPress}
        onPress={onPress}
        style={({ pressed }) => ({ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 12, opacity: pressed ? PRESSED_OPACITY : 1 })}
      >
        <Symbol name={done ? "checkmark.circle.fill" : "circle"} size={22} color={done ? c.tint : c.tertiaryLabel} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: done ? c.secondaryLabel : c.label, textDecorationLine: done ? "line-through" : "none" }}>
            {title}
          </Text>
          {!done && description ? (
            <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
              {description}
            </Text>
          ) : null}
        </View>
        {onPress && !done && <Symbol name="chevron.right" size={14} color={c.tertiaryLabel} />}
      </Pressable>
      {children}
    </View>
  );
}

/** How far along the member is and what comes next; `next` is nothing once all is done. */
export function useFirstStepsNext() {
  const { t } = useLingui();
  const { checklist, update } = useGetStarted();
  const missing = useMissingProfileFields();
  const profile = useQuery(orpc.me.profile.queryOptions());
  const onboarding = useQuery(orpc.onboarding.get.queryOptions());
  const steps = checklist?.visible ? checklist.items : [];
  // The checklist's own profile step carries the missing fields; without one they are a line of their own.
  const extra = missing.length > 0 && !steps.some((step) => step.kind === "profile" && !step.done);
  const next = steps.find((step) => !step.done)?.title ?? (extra ? t`Complete your profile` : undefined);
  return { checklist, update, missing, steps, extra, next, loading: profile.isLoading || onboarding.isLoading };
}

/**
 * A new member's first steps as one row on Home: how far they are and what comes next. It opens the list; the
 * profile fields still missing are one of its lines.
 */
export function FirstSteps() {
  const c = useColors();
  const { t } = useLingui();
  const { height } = useWindowDimensions();
  const { checklist, update, missing, steps, extra, next } = useFirstStepsNext();
  const [open, setOpen] = useState(false);
  const fields = formatList(missing.map((field) => field.field.label));
  const stillMissing = missing.length ? t`Still missing: ${fields}` : "";
  const total = steps.length + (extra ? 1 : 0);
  const done = steps.filter((step) => step.done).length;
  if (!next) return null;
  const number = done + 1;
  const label = total > 1 ? t`${number} of ${total}: ${next}` : next;
  // The sheet goes first: a screen pushed while it is up would open behind it.
  const leave = (go: () => void) => {
    setOpen(false);
    setTimeout(go, 350);
  };
  const to = (href: Href) => () => leave(() => router.push(href));
  return (
    <>
      <Pressable android_ripple={RIPPLE}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          marginTop: 12,
          minHeight: 64,
          paddingVertical: 10,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          borderRadius: RADIUS.container,
          borderCurve: "continuous",
          backgroundColor: c.surfaceSecondary,
          opacity: pressed ? PRESSED_OPACITY : 1,
        })}
      >
        <ProgressRing progress={done / total} color={c.tint} track={c.systemFill} />
        <Text numberOfLines={2} dynamicTypeRamp="body" style={{ flex: 1, fontSize: 17, color: c.label }}>
          {label}
        </Text>
        <Symbol name="chevron.right" size={14} color={c.tertiaryLabel} />
      </Pressable>
      {open && (
        <FormSheet open title={t`Getting started`} onClose={() => setOpen(false)}>
          <ScrollView style={{ maxHeight: height * 0.6 }} contentContainerStyle={ios ? { paddingHorizontal: 4 } : undefined}>
            {steps.map((step) => {
              const href = stepHref(step);
              const profile = step.kind === "profile" && stillMissing;
              return (
                <Line key={step.id} done={step.done} title={step.title} description={profile || step.description} onPress={!step.done && href ? to(href) : undefined}>
                  {step.kind === "custom" ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 34 }}>
                      {step.url && !step.done && (
                        <Button small variant="secondary" label={t`Open`} onPress={() => leave(() => (step.url!.startsWith("/") ? router.push(step.url as Href) : void Linking.openURL(step.url!)))} />
                      )}
                      <Button
                        small
                        variant="ghost"
                        label={step.done ? t`Mark as not done` : t`Mark as done`}
                        disabled={update.isPending}
                        onPress={() => update.mutate({ item: { id: step.id, done: !step.done } }, { onSuccess: () => void (!step.done && haptics.success()) })}
                      />
                    </View>
                  ) : !step.done && !href ? (
                    <Text style={{ paddingLeft: 34, fontSize: 13, color: c.secondaryLabel }}>
                      <Trans>Comment on a post</Trans>
                    </Text>
                  ) : null}
                </Line>
              );
            })}
            {extra && <Line done={false} title={t`Complete your profile`} description={stillMissing} onPress={to("/settings/profile")} />}
          </ScrollView>
          {update.error && <Text style={{ fontSize: 15, color: c.destructive }}>{update.error.message}</Text>}
          {checklist?.visible && (
            <Button
              variant="ghost"
              label={t`Dismiss getting started`}
              disabled={update.isPending}
              onPress={() => update.mutate({ checklistDismissed: true }, { onSuccess: () => setOpen(false) })}
            />
          )}
        </FormSheet>
      )}
    </>
  );
}
