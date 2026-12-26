import { Host } from "@expo/ui";
import { Column, DropdownMenu, DropdownMenuItem, RNHostView, Row, SelectableDropdownMenuItem, Text as ComposeText } from "@expo/ui/jetpack-compose";
import { useState, type ReactElement } from "react";
import { Pressable } from "react-native";
import { Symbol } from "@/components/symbol";
import type { SheetAction } from "@/components/ui";
import { useColors } from "@/lib/colors";
import { haptics } from "@/lib/haptics";
import { useHostColorScheme, useM3, useSeedColor } from "@/lib/theme";
import { useLingui } from "@lingui/react/macro";
/**
 * The overflow (⋮) icon button with a post's, comment's or page's actions in a Material 3 menu (Jetpack Compose
 * DropdownMenu) anchored to it; always 48×48 dp touch target.
 */
export function MoreMenu({
  actions,
  label: labelProp,
  large,
  circular,
  systemImage = "ellipsis",
  trigger,
  fit,
}: {
  actions: SheetAction[];
  label?: string;
  large?: boolean;
  circular?: boolean;
  systemImage?: string;
  /** Drawn in place of the glyph; with `fit` it keeps its own size. */
  trigger?: ReactElement;
  fit?: boolean;
}) {
  const { t } = useLingui();
  const label = labelProp ?? t`More`;
  const [open, setOpen] = useState(false);
  const c = useColors();
  const m = useM3()!;
  const scheme = useHostColorScheme();
  const seed = useSeedColor();
  const shown = actions.filter((a) => !a.hidden);
  const isHeader = !!(large || circular);
  const glyphColor = isHeader ? m.onSurface : m.onSurfaceVariant;
  return (
    <Host matchContents seedColor={seed} colorScheme={scheme}>
      <DropdownMenu expanded={open} onDismissRequest={() => setOpen(false)} color={c.sheetBg as string} properties={{ clippingEnabled: false }}>
        <DropdownMenu.Trigger>
          <RNHostView matchContents>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => {
                haptics.light();
                setOpen(true);
              }}
              android_ripple={{ color: `${m.onSurface}1F`, borderless: !fit, radius: fit ? undefined : 22 }}
              style={fit ? { minHeight: 48, justifyContent: "center" } : { width: 48, height: 48, alignItems: "center", justifyContent: "center" }}
            >
              {trigger ?? <Symbol name={systemImage} size={isHeader ? 24 : 20} color={glyphColor} />}
            </Pressable>
          </RNHostView>
        </DropdownMenu.Trigger>
        <DropdownMenu.Items>
          {shown.map((a) => {
            const run = () => {
              setOpen(false);
              a.onPress();
            };
            const text = (
              <Row>
                <Column>
                  <ComposeText color={a.danger ? m.error : m.onSurface} style={{ typography: "bodyLarge" }}>
                    {a.label}
                  </ComposeText>
                  {a.hint ? (
                    <ComposeText color={m.onSurfaceVariant} style={{ typography: "bodySmall" }}>
                      {a.hint}
                    </ComposeText>
                  ) : null}
                </Column>
              </Row>
            );
            // A choice says it is selected through the system's own item, not a check mark in its name.
            return a.selected === undefined ? (
              <DropdownMenuItem key={a.label} onClick={run}>
                <DropdownMenuItem.Text>{text}</DropdownMenuItem.Text>
              </DropdownMenuItem>
            ) : (
              <SelectableDropdownMenuItem key={a.label} colors={{ selectedContainerColor: c.selectedBg }} selected={a.selected} onClick={run}>
                <SelectableDropdownMenuItem.Text>{text}</SelectableDropdownMenuItem.Text>
                <SelectableDropdownMenuItem.SelectedLeadingIcon>
                  <RNHostView matchContents>
                    <Symbol name="checkmark" size={20} color={m.onSurface} />
                  </RNHostView>
                </SelectableDropdownMenuItem.SelectedLeadingIcon>
              </SelectableDropdownMenuItem>
            );
          })}
        </DropdownMenu.Items>
      </DropdownMenu>
    </Host>
  );
}
