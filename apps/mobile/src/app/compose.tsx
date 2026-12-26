import { useQuery } from "@tanstack/react-query";
import { ComposeScreen } from "@/components/compose-screen";
import { SkeletonRows } from "@/components/ui";
import { orpc } from "@/lib/api";
import { useDraftActor } from "@/lib/draft-store";

/**
 * New post (the phone's composer), presented as a page sheet: pick one of the spaces you may post in, an optional title,
 * plain text, photos uploaded right away, topics and a poll (components/compose-hooks). iOS draws a native writing
 * page (compose-screen.ios.tsx); the web and Android keep their form (compose-screen.tsx). It opens on the member's own
 * draft, so it waits until they are known and starts again when they switch community.
 */
export default function Compose() {
  const actor = useDraftActor();
  const me = useQuery(orpc.me.get.queryOptions());
  return actor ? <ComposeScreen key={actor} /> : <SkeletonRows of={me} />;
}
