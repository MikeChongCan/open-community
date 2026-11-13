import { useState } from "react";
import { Pressable } from "react-native";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { ActionSheet, type SheetAction } from "@/components/ui";

/**
 * The "more" (ellipsis) button with a post's, comment's or page's actions. iOS shows the system pull-down menu
 * (more-menu.ios.tsx); Android and the web open the action sheet.
 */
export function MoreMenu({ actions, label = "更多", large, systemImage = "ellipsis" }: { actions: SheetAction[]; label?: string; large?: boolean; systemImage?: string }) {
  const [open, setOpen] = useState(false);
  const c = useColors();
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={8} onPress={() => setOpen(true)} className={`${large ? "size-11" : "size-9"} items-center justify-center rounded-md`}>
        <Symbol name={systemImage} size={large ? 20 : 18} color={c.secondaryLabel} />
      </Pressable>
      <ActionSheet open={open} actions={actions} onClose={() => setOpen(false)} />
    </>
  );
}
