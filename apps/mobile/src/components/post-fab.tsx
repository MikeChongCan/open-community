import { useLingui } from "@lingui/react/macro";
import { router } from "expo-router";
import { Fab } from "@/components/fab";
import { useCanPost } from "@/components/posting-hooks";

/** Android's main action on Home and in a space: New post, only for someone who may post; the word goes on scroll. */
export function PostFab({ compact, spaceId }: { compact: boolean; spaceId?: string }) {
  const { t } = useLingui();
  const canPost = useCanPost();
  if (process.env.EXPO_OS !== "android" || (!spaceId && !canPost)) return null;
  return (
    <Fab
      // Home is a tab screen; a space is pushed over the tabs.
      inTabs={!spaceId}
      icon="square.and.pencil"
      label={compact ? undefined : t`New post`}
      accessibilityLabel={t`New post`}
      onPress={() => router.push(spaceId ? { pathname: "/compose", params: { spaceId } } : "/compose")}
    />
  );
}
