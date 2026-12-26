import { expoClient } from "@better-auth/expo/client";
import { onlineManager } from "@tanstack/react-query";
import { absoluteSrc, createClient } from "@terminus/client";
import { emailOTPClient, magicLinkClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { t } from "@lingui/core/macro";
import { isOwnOrigin } from "./files";

export const baseUrl = process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000";
/** The web app (links people share, certificate pages): the API serves it on its own origin unless set apart. */
export const webUrl = process.env.EXPO_PUBLIC_WEB_URL ?? baseUrl;

export const authClient = createAuthClient({
  baseURL: baseUrl,
  plugins: [
    // Native: the session cookie lives in SecureStore and is sent as a header. Web: the browser keeps it.
    ...(Platform.OS === "web" ? [] : [expoClient({ scheme: "terminus", storagePrefix: "terminus", storage: SecureStore })]),
    magicLinkClient(),
    emailOTPClient(),
  ],
});

/** The session cookie as last sent: every API call refreshes it, and images read it synchronously (fileSource). */
let sessionCookie = "";
const headers = async (): Promise<Record<string, string>> => {
  // No connection at all: fail the call now with a clear message (queries wait for the network instead; see onlineManager).
  if (!onlineManager.isOnline()) throw Object.assign(new Error(t`No internet connection. Connect and try again.`), { code: "OFFLINE" });
  if (Platform.OS === "web") return {};
  sessionCookie = await authClient.getCookie();
  return { cookie: sessionCookie };
};

/**
 * A file's address to load or open: uploads (on the API's own disk) and imported copies are stored as same-origin
 * paths (`/files/…`, no host), which the app resolves against the API it talks to. Absolute URLs are returned as they are.
 */
export function fileUrl(uri: string): string {
  return uri.startsWith("/") ? (absoluteSrc(uri, baseUrl) ?? uri) : uri;
}

/**
 * An Image source for a URL or a `/files/…` path. Files on this server may be private (post images in members-only
 * spaces, chat photos): the browser sends its cookie, but React Native's Image does not, so native builds add the
 * session cookie.
 */
export function fileSource(src: string) {
  const uri = fileUrl(src);
  if (Platform.OS === "web" || !isOwnOrigin(uri, baseUrl)) return { uri };
  return { uri, headers: { cookie: sessionCookie } };
}

export const { client, orpc } = createClient({ baseUrl, headers });

/**
 * Live chat events (server-sent events through the oRPC client). React Native's fetch cannot read a response as it
 * streams, so native builds use Expo's fetch, which can; the browser's fetch already does.
 */
export const { client: streamClient } =
  Platform.OS === "web"
    ? { client }
    : createClient({
        baseUrl,
        headers,
        fetch: async (request, init) => {
          const h: Record<string, string> = {};
          request.headers.forEach((value, key) => (h[key] = value));
          // oRPC carries the abort signal on the Request, not in init: without it, aborting never closed the connection.
          const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
          return expoFetch(request.url, { method: request.method, headers: h, body, signal: init.signal ?? request.signal }) as unknown as Response;
        },
      });
