import { settingsFor } from "@terminus/core";
import type { Db } from "@terminus/db";

/**
 * The LiveKit server this deployment uses, from the settings center (`live.*`; each has an environment variable that
 * wins: LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_MAX_PARTICIPANTS,
 * LIVEKIT_MAX_GUESTS). The secret is stored encrypted and never leaves the API. Null until the URL, key and secret are
 * all set: live rooms then stay on the core's peer-to-peer mesh.
 */
export type LiveKitConfig = {
  /** Where the API calls the server's room service (http/https). */
  apiUrl: string;
  /** What browsers and phones connect to (ws/wss). */
  clientUrl: string;
  apiKey: string;
  apiSecret: string;
  maxParticipants: number;
  maxGuests: number;
};

const toHttp = (url: string) => url.replace(/^ws(s?):\/\//, "http$1://").replace(/\/+$/, "");
const toWs = (url: string) => url.replace(/^http(s?):\/\//, "ws$1://").replace(/\/+$/, "");
const int = (value: string | undefined, fallback: number) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export async function liveKitConfig(db: Db): Promise<LiveKitConfig | null> {
  const settings = settingsFor(db);
  const [url, publicUrl, apiKey, apiSecret, maxParticipants, maxGuests] = await Promise.all([
    settings.get("live.livekitUrl"),
    settings.get("live.livekitPublicUrl"),
    settings.get("live.livekitApiKey"),
    settings.get("live.livekitApiSecret"),
    settings.get("live.maxParticipants"),
    settings.get("live.maxGuests"),
  ]);
  if (!url || !apiKey || !apiSecret) return null;
  return {
    apiUrl: toHttp(url),
    clientUrl: toWs(publicUrl || url),
    apiKey,
    apiSecret,
    maxParticipants: int(maxParticipants, 100),
    maxGuests: int(maxGuests, 3),
  };
}

/** LiveKit room name of a core live room. */
export const roomName = (roomId: string) => `terminus-${roomId}`;

const NAME = /^terminus-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The core room id behind a LiveKit room name; null for rooms this deployment did not create. */
export const roomIdOf = (name: string | undefined) => (name && NAME.exec(name)?.[1]) || null;
