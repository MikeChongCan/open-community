import { Host } from "@expo/ui";
import { AlertDialog, FlowRow, Text, TextButton } from "@expo/ui/jetpack-compose";
import { useSyncExternalStore } from "react";
import { dialogs } from "@/lib/dialogs";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";

/**
 * The Material 3 dialog (Jetpack Compose AlertDialog) behind confirmAction and notice: headline, supporting text,
 * text buttons with the destructive one in the error color. Mounted once in the root layout.
 */
export function DialogHost() {
  const request = useSyncExternalStore(dialogs.subscribe, dialogs.get, dialogs.get);
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  if (!request) return null;
  const confirm = () => {
    dialogs.close();
    if (request.destructive) haptics.warning();
    request.onConfirm?.();
  };
  return (
    <Host matchContents seedColor={seed} colorScheme={scheme} style={{ position: "absolute" }}>
      <AlertDialog onDismissRequest={() => dialogs.close()} colors={{ containerColor: m.surfaceContainerHigh, titleContentColor: m.onSurface, textContentColor: m.onSurfaceVariant }}>
        <AlertDialog.Title>
          <Text style={{ typography: request.message ? "headlineSmall" : "titleLarge" }}>{request.title}</Text>
        </AlertDialog.Title>
        {request.message ? (
          <AlertDialog.Text>
            <Text style={{ typography: "bodyMedium" }}>{request.message}</Text>
          </AlertDialog.Text>
        ) : null}
        <AlertDialog.ConfirmButton>
          <FlowRow horizontalArrangement="end">
            {request.neutral ? (
              <TextButton
                onClick={() => {
                  dialogs.close();
                  request.neutral?.onPress?.();
                }}
              >
                <Text color={request.neutral.destructive ? m.error : m.primary} style={{ typography: "labelLarge" }}>
                  {request.neutral.label}
                </Text>
              </TextButton>
            ) : null}
            <TextButton onClick={confirm}>
              <Text color={request.destructive ? m.error : m.primary} style={{ typography: "labelLarge" }}>
                {request.confirm}
              </Text>
            </TextButton>
          </FlowRow>
        </AlertDialog.ConfirmButton>
        {request.cancel ? (
          <AlertDialog.DismissButton>
            <TextButton onClick={() => dialogs.close()}>
              <Text color={m.primary} style={{ typography: "labelLarge" }}>
                {request.cancel}
              </Text>
            </TextButton>
          </AlertDialog.DismissButton>
        ) : null}
      </AlertDialog>
    </Host>
  );
}
