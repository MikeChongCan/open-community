import { ComposeScreen } from "@/components/compose-screen";

/**
 * 发帖 (the phone's composer), presented as a page sheet: pick one of the spaces you may post in, an optional title,
 * plain text, photos uploaded right away, topics and a poll (components/compose-hooks). iOS draws a native writing
 * page (compose-screen.ios.tsx); the web and Android keep their form (compose-screen.tsx).
 */
export default function Compose() {
  return <ComposeScreen />;
}
