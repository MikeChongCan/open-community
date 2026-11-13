import { useLocalSearchParams } from "expo-router";
import { LiveRoomScreen } from "@/components/live-room";

export default function LiveScreen() {
  const { eventId } = useLocalSearchParams<{ eventId: string }>();
  return <LiveRoomScreen eventId={eventId} />;
}
