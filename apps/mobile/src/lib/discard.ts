import { useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { confirmAction } from "./confirm";

/**
 * Ask before a sheet with unsaved writing closes (取消, swiping the sheet down, the back gesture). Returns `leave`:
 * after a save, navigate with `leave(() => router...)` so the finished draft does not ask.
 */
export function useConfirmDiscard(dirty: boolean, title: string) {
  const navigation = useNavigation();
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  usePreventRemove(dirty && !leaving, ({ data }) => confirmAction(title, "写的内容不会保存。", "放弃", () => navigation.dispatch(data.action), "继续编辑"));
  // Navigate once the guard is off (the render after `leave`).
  useEffect(() => leaving?.(), [leaving]);
  return (go: () => void) => setLeaving(() => go);
}
