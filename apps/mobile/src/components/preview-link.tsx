import { Link, type LinkProps } from "expo-router";
import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { AccessibilityInfo } from "react-native";

function useScreenReader() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", setEnabled);
    void AccessibilityInfo.isScreenReaderEnabled().then(setEnabled);
    return () => subscription.remove();
  }, []);
  return enabled;
}

type PreviewLinkProps = Omit<LinkProps, "asChild" | "children"> & {
  /** The pressable row or card; it keeps its own accessibility label and actions. */
  children: ReactElement;
  /** `Link.MenuAction`s for the long-press menu. */
  menu?: ReactNode;
  preview?: boolean;
};

/**
 * A link with the iOS long-press menu and preview. Link.Trigger's native host hides the
 * trigger's accessibility label and actions from VoiceOver (expo-router 57), so with VoiceOver
 * on this is a plain link; whatever the menu offers must also be reachable elsewhere.
 */
export function PreviewLink({ children, menu, preview = false, ...link }: PreviewLinkProps) {
  const screenReader = useScreenReader();
  if (screenReader) {
    return <Link {...link} asChild>{children}</Link>;
  }
  return (
    <Link {...link} asChild>
      <Link.Trigger>{children}</Link.Trigger>
      {preview && <Link.Preview />}
      {menu && <Link.Menu>{menu}</Link.Menu>}
    </Link>
  );
}
