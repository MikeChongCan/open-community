import { usePreventRemove } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { chooseAction, confirmAction } from "./confirm";
import { t } from "@lingui/core/macro";

/**
 * Holds a sheet open while `dirty`: `ask` gets `proceed`, which lets the blocked navigation go ahead. `leave` runs
 * any navigation without asking. The router only takes a blocked action again through its own `repeat`, with the
 * guard off; dispatching the action itself is blocked (and asks) again, so both wait for the render without the guard.
 */
function useRemovalGuard(dirty: boolean, ask: (proceed: () => void) => void) {
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => setLeaving(() => go);
  usePreventRemove(dirty && !leaving, ({ repeat }) => ask(() => leave(repeat)));
  useEffect(() => leaving?.(), [leaving]);
  return leave;
}

/**
 * A sheet whose writing is kept as a draft: closing it asks whether to keep or delete the draft (`discard` is false
 * when it can no longer be deleted: the sheet stays and shows why). Returns `leave` as below.
 */
export function useKeepDraft(dirty: boolean, { keep, discard }: { keep: () => Promise<void> | void; discard: () => boolean }) {
  return useRemovalGuard(dirty, (proceed) =>
    chooseAction(t`Keep this draft?`, t`A kept draft is here the next time you write a post.`, [
      { label: t`Keep draft`, onPress: () => void Promise.resolve(keep()).then(proceed) },
      { label: t`Delete draft`, destructive: true, onPress: () => discard() && proceed() },
      { label: t`Keep editing`, cancel: true },
    ]),
  );
}

/**
 * Ask before a sheet with unsaved writing closes (Cancel, swiping the sheet down, the back gesture). Returns `leave`:
 * after a save, navigate with `leave(() => router...)` so the finished draft does not ask.
 */
export function useConfirmDiscard(dirty: boolean, title: string) {
  return useRemovalGuard(dirty, (proceed) => confirmAction(title, t`What you wrote won't be saved.`, t`Discard`, proceed, t`Keep editing`));
}
