import { i18n } from "@lingui/core";
import { ERROR_TEXT } from "@terminus/contract/errors";
import type { Client } from "./index";
import { translatedLabels } from "./labels";
import { UPLOAD_FAILED, UPLOAD_FAILED_NETWORK } from "./uploads";

/** Video files the API takes for lessons (it checks the size against its host's limit). */
export const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v"];
export const VIDEO_STATUS_LABELS = translatedLabels({
  uploading: /* i18n */ { id: "Uploading", comment: "Video status" },
  processing: /* i18n */ { id: "Processing", comment: "Video status" },
  ready: /* i18n */ { id: "Ready to play", comment: "Video status" },
  error: /* i18n */ { id: "Processing failed", comment: "Video status" },
});

type Ticket = Awaited<ReturnType<Client["videos"]["createUpload"]>>;

/** PUTs the whole file, with progress where XMLHttpRequest exists (browsers). */
function put(url: string, headers: Record<string, string>, body: Blob, onProgress?: (sent: number) => void): Promise<void> {
  if (typeof XMLHttpRequest === "undefined") {
    return fetch(url, { method: "PUT", headers, body }).then((res) => {
      if (!res.ok) throw new Error(i18n._(UPLOAD_FAILED));
    });
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => onProgress?.(e.loaded);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(i18n._(UPLOAD_FAILED))));
    xhr.onerror = () => reject(new Error(i18n._(UPLOAD_FAILED_NETWORK)));
    xhr.send(body);
  });
}

/**
 * tus 1.0 PATCH requests (Cloudflare Stream direct uploads): `chunkSize` bytes at a time from where the server says it
 * is, so a dropped chunk is retried from the right offset (three tries each).
 */
async function tus(url: string, headers: Record<string, string>, chunkSize: number, body: Blob, onProgress?: (sent: number) => void) {
  const head = await fetch(url, { method: "HEAD", headers }).catch(() => null);
  let offset = Number(head?.headers.get("upload-offset") ?? 0) || 0;
  let failures = 0;
  while (offset < body.size) {
    const chunk = body.slice(offset, Math.min(body.size, offset + chunkSize));
    const res = await fetch(url, {
      method: "PATCH",
      headers: { ...headers, "upload-offset": String(offset), "content-type": "application/offset+octet-stream" },
      body: chunk,
    }).catch(() => null);
    const next = Number(res?.headers.get("upload-offset"));
    if (!res?.ok || !Number.isFinite(next)) {
      if (++failures >= 3) throw new Error(i18n._(UPLOAD_FAILED_NETWORK));
      const again = await fetch(url, { method: "HEAD", headers }).catch(() => null);
      offset = Number(again?.headers.get("upload-offset") ?? offset) || offset;
      continue;
    }
    failures = 0;
    offset = next;
    onProgress?.(offset);
  }
}

/**
 * Uploads a lesson video: asks the API where to send it (a signed PUT to storage, or a tus upload on Cloudflare
 * Stream), sends the bytes with progress (0–1), then completes it with what the browser read from the file (length,
 * and a poster image already uploaded as a `cover`). Returns the video; Stream videos are `processing` until ready.
 */
export async function uploadVideo(
  client: Client,
  file: Blob & { name?: string },
  opts: { courseId: string; durationSeconds?: number | null; thumbnailUrl?: string | null; onProgress?: (fraction: number) => void },
) {
  const contentType = (file.type || "video/mp4").toLowerCase();
  if (!VIDEO_TYPES.includes(contentType)) throw new Error(i18n._(ERROR_TEXT.VIDEO_TYPE_NOT_ALLOWED));
  const ticket: Ticket = await client.videos.createUpload({ courseId: opts.courseId, filename: file.name || "video.mp4", contentType, size: file.size });
  const progress = (sent: number) => opts.onProgress?.(Math.min(1, sent / file.size));
  if (ticket.upload.protocol === "put") await put(ticket.upload.url, ticket.upload.headers, file, progress);
  else await tus(ticket.upload.url, ticket.upload.headers, ticket.upload.chunkSize, file, progress);
  return client.videos.complete({ videoId: ticket.video.id, durationSeconds: opts.durationSeconds ?? null, thumbnailUrl: opts.thumbnailUrl ?? null });
}
