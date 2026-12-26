import { View } from "react-native";
import { ActorAvatar } from "@/components/actor";
import { Symbol } from "@/components/symbol";
import { useColors } from "@/lib/colors";
import { useM3 } from "@/lib/theme";
import type { Notification } from "@/lib/types";
import { RADIUS } from "@/lib/style";
import { t } from "@lingui/core/macro";
import { previewText } from "@terminus/client";

const ios = process.env.EXPO_OS === "ios";

/** A notification's actor avatar; agents carry a small grey sparkle badge bottom-right (humans none), system ones a grey disc. */
export function NotificationAvatar({ actor, size, type }: { actor: Notification["actor"]; size: number; /** Android: the notification type, drawn as a small badge (@, heart, reply) on the avatar's corner. */ type?: string }) {
  const c = useColors();
  const m = useM3();
  const typeIcon = type ? typeBadgeIcon(type) : null;
  if (!actor) return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.systemFill }} />;
  const badge = Math.round(size * 0.42);
  return (
    <View style={{ width: size, height: size }}>
      <ActorAvatar actor={actor} size={size} />
      {actor.kind === "agent" && (
        <View
          accessible
          accessibilityLabel={t`Agent`}
          className="bg-muted"
          style={{
            position: "absolute",
            right: -3,
            bottom: -3,
            width: badge,
            height: badge,
            borderRadius: badge / 2,
            alignItems: "center",
            justifyContent: "center",
            borderWidth: 2,
            borderColor: c.systemBackground,
          }}
        >
          <Symbol name="sparkles" size={Math.round(badge * 0.55)} color={c.secondaryLabel} weight={ios ? "semibold" : undefined} />
        </View>
      )}
      {typeIcon && actor.kind !== "agent" && m && (
        <View
          style={{
            position: "absolute",
            right: -4,
            bottom: -4,
            width: 20,
            height: 20,
            borderRadius: RADIUS.field,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: m.primaryContainer,
            borderWidth: 2,
            borderColor: m.surface,
          }}
        >
          <Symbol name={typeIcon} size={11} color={m.onPrimaryContainer} />
        </View>
      )}
    </View>
  );
}

/** @ for mentions, a heart for reactions, a reply arrow for comments and replies; nothing for other types. */
export function typeBadgeIcon(type: string) {
  if (type.includes("mentioned")) return "at";
  if (type.includes("reacted") || type === "level.up") return "heart.fill";
  if (type.includes("commented") || type.includes("replied") || type.includes("feedback")) return "arrowshape.turn.up.left";
  return null;
}

/** The post title (semibold) and excerpt under a notification, when the API sent a preview. */
export function previewLines(n: Notification) {
  const p = n.preview;
  return { title: p?.postTitle?.trim() || null, excerpt: previewText(p?.excerpt ?? "") || null };
}
