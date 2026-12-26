import { router } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";
import { ScrollView, Text, View } from "react-native";
import { sheetPortal } from "@/lib/sheet-portal";
import { useColors } from "@/lib/colors";
import { SheetBar } from "@/components/ui";
import { FORMAT_BAR_HEIGHT } from "@/components/rich-editor";

const ios = process.env.EXPO_OS === "ios";

/**
 * The native sheet a FormSheet with text fields draws in on iOS (see lib/sheet-portal): the system sheet header
 * (Cancel, the title, the action), then the form, in system colors and type. The page variant scrolls long forms above the keyboard.
 */
export function SheetRoute({ page }: { page?: boolean }) {
  const c = useColors();
  const sheet = useSyncExternalStore(sheetPortal.subscribe, sheetPortal.get);
  useEffect(() => {
    if (!sheetPortal.get()) router.back();
    // Swiped down: tell the screen that opened it.
    return () => sheetPortal.take()?.onClose();
  }, []);
  if (!sheet) return null;
  if (page) {
    return (
      <View style={{ flex: 1, backgroundColor: c.systemBackground }}>
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <SheetBar title={sheet.title} submit={sheet.submit} onClose={sheet.onClose} />
        </View>
        <ScrollView style={{ flex: 1 }} contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets contentInset={{ bottom: FORMAT_BAR_HEIGHT }} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 24 }}>
          {sheet.description && <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>{sheet.description}</Text>}
          {sheet.children}
        </ScrollView>
      </View>
    );
  }
  return (
    <View className={ios ? undefined : "gap-3 p-5 pt-4"} style={ios ? { gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, backgroundColor: c.systemBackground } : undefined}>
      <SheetBar title={sheet.title} submit={sheet.submit} onClose={sheet.onClose} />
      {sheet.description &&
        (ios ? (
          <Text dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
            {sheet.description}
          </Text>
        ) : (
          <Text className="text-sm text-muted-foreground">{sheet.description}</Text>
        ))}
      {sheet.children}
    </View>
  );
}
