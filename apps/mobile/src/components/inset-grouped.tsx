import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type ColorValue, type ViewStyle } from "react-native";
import { useColors } from "@/lib/colors";
import { Symbol } from "@/components/symbol";

/**
 * iOS inset-grouped lists drawn in React Native (docs/design/mobile-native.md): a rounded group of cells on
 * secondarySystemGroupedBackground, a footnote header above and a footnote footer below, hairline separators inset
 * past the leading view. Used by the iOS branches of the screens; the web keeps its own markup.
 */

export const GROUP_RADIUS = 12;

/** The section title above a group with room above it (Footnote, secondary label) and an optional trailing view. */
export function GroupHeader({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: 8, paddingHorizontal: 32, paddingTop: 20, paddingBottom: 7 }}>
      <Text accessibilityRole="header" dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
        {children}
      </Text>
      {right}
    </View>
  );
}

/** The grey note under a group. */
export function GroupFooter({ children }: { children: ReactNode }) {
  const c = useColors();
  return (
    <Text dynamicTypeRamp="footnote" style={{ fontSize: 13, lineHeight: 18, color: c.secondaryLabel, paddingHorizontal: 32, paddingTop: 7 }}>
      {children}
    </Text>
  );
}

/**
 * A rounded group of rows (or any content) on the secondary grouped background. `title` is a footnote line right
 * above the group (screens that space their groups with a gap); `header` is a GroupHeader with its own top spacing
 * (a string) or any node; `footer` the grey note under it.
 */
export function InsetGroup({ title, header, footer, children, style }: { title?: ReactNode; header?: ReactNode; footer?: ReactNode; children: ReactNode; style?: ViewStyle }) {
  const c = useColors();
  return (
    <View>
      {title != null && title !== "" && (
        <Text accessibilityRole="header" dynamicTypeRamp="footnote" style={{ fontSize: 13, color: c.secondaryLabel, paddingHorizontal: 32, paddingBottom: 7 }}>
          {title}
        </Text>
      )}
      {header != null && (typeof header === "string" ? <GroupHeader>{header}</GroupHeader> : header)}
      <View style={[{ marginHorizontal: 16, borderRadius: GROUP_RADIUS, borderCurve: "continuous", overflow: "hidden", backgroundColor: c.secondarySystemGroupedBackground }, style]}>{children}</View>
      {footer != null && footer !== "" && <GroupFooter>{footer}</GroupFooter>}
    </View>
  );
}

/** Style for row `index` of `count` when the rows of one group are separate list items (FlatList). */
export function useGroupedItemStyle() {
  const c = useColors();
  return (index: number, count: number): ViewStyle => ({
    marginHorizontal: 16,
    backgroundColor: c.secondarySystemGroupedBackground,
    borderCurve: "continuous",
    overflow: "hidden",
    borderTopLeftRadius: index === 0 ? GROUP_RADIUS : 0,
    borderTopRightRadius: index === 0 ? GROUP_RADIUS : 0,
    borderBottomLeftRadius: index === count - 1 ? GROUP_RADIUS : 0,
    borderBottomRightRadius: index === count - 1 ? GROUP_RADIUS : 0,
  });
}

/** The hairline under a row, inset from the leading edge (past the icon or avatar). */
export function RowSeparator({ inset = 16 }: { inset?: number }) {
  const c = useColors();
  return <View style={{ position: "absolute", right: 0, bottom: 0, left: inset, height: StyleSheet.hairlineWidth, backgroundColor: c.separator }} />;
}

/** A footnote line above a group with a trailing control ("Recent searches · Clear"). */
export function GroupLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  const c = useColors();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingLeft: 32, paddingRight: 24, minHeight: 28 }}>
      <Text accessibilityRole="header" dynamicTypeRamp="footnote" style={{ flexShrink: 1, fontSize: 13, color: c.secondaryLabel }}>
        {children}
      </Text>
      {right}
    </View>
  );
}

/**
 * A cell: something leading (avatar, tile, symbol, date), a title with a subtitle and a third line, something
 * trailing, and the chevron when it opens a page. `separator={false}` on a group's last cell; `inset` is where the
 * hairline starts (past the leading view).
 */
export function Cell({
  leading,
  title,
  subtitle,
  detail,
  trailing,
  onPress,
  onLongPress,
  chevron,
  muted,
  here,
  inset = 16,
  separator = true,
  accessibilityLabel,
}: {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  chevron?: boolean;
  muted?: boolean;
  /** You are here (the next lesson of an outline): the brand's tint with accent text. */
  here?: boolean;
  inset?: number;
  separator?: boolean;
  accessibilityLabel?: string;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={here ? { selected: true } : undefined}
      disabled={!onPress && !onLongPress}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => ({ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16, paddingRight: 14, backgroundColor: pressed ? c.systemFill : here ? c.hereBg : c.secondarySystemGroupedBackground })}
    >
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2, paddingVertical: 11 }}>
        {typeof title === "string" ? (
          <Text dynamicTypeRamp="body" style={{ fontSize: 17, color: here ? c.hereFg : muted ? c.secondaryLabel : c.label, fontWeight: here ? "600" : "400" }}>
            {title}
          </Text>
        ) : (
          title
        )}
        {subtitle != null && subtitle !== "" &&
          (typeof subtitle === "string" ? (
            <Text numberOfLines={2} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: c.secondaryLabel }}>
              {subtitle}
            </Text>
          ) : (
            subtitle
          ))}
        {detail}
      </View>
      {trailing}
      {chevron && <Symbol name="chevron.right" size={14} weight="semibold" color={c.tertiaryLabel} />}
      {separator && <RowSeparator inset={inset} />}
    </Pressable>
  );
}

/** An emoji from the data (a space's or course's) on a grey rounded tile, the size of the Settings icon tiles. */
export function EmojiTile({ emoji, size = 29 }: { emoji: string; size?: number }) {
  const c = useColors();
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.24, borderCurve: "continuous", alignItems: "center", justifyContent: "center", backgroundColor: c.tertiarySystemFill }}>
      <Text allowFontScaling={false} style={{ fontSize: Math.round(size * 0.6) }}>{emoji}</Text>
    </View>
  );
}

/** A 4 pt progress bar with brand fill on the muted track (course and lesson progress). */
export function ProgressBar({ percent, label, style }: { percent: number; label?: string; style?: ViewStyle }) {
  const c = useColors();
  const value = Math.max(0, Math.min(100, percent));
  return (
    <View accessibilityRole="progressbar" accessibilityLabel={label} accessibilityValue={{ min: 0, max: 100, now: value }} style={[{ height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: c.surfaceSecondary }, style]}>
      <View style={{ height: 4, width: `${value}%`, borderRadius: 2, backgroundColor: c.tint }} />
    </View>
  );
}

/** Secondary text in the system style, tabular figures (a status after a row, a count). */
export function Secondary({ children, color, lines }: { children: ReactNode; color?: ColorValue; lines?: number }) {
  const c = useColors();
  return (
    <Text numberOfLines={lines} dynamicTypeRamp="subheadline" style={{ fontSize: 15, color: color ?? c.secondaryLabel, fontVariant: ["tabular-nums"] }}>
      {children}
    </Text>
  );
}
