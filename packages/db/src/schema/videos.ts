import { sql } from "drizzle-orm";
import { bigint, check, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./_shared";
import { actors, communities, spaces } from "./community";

/**
 * Where a hosted video lives (VIDEO_PROVIDER): `stream` is Cloudflare Stream (transcoded to HLS, played with signed
 * tokens); `storage` is the deployment's file storage (S3-compatible such as R2, RustFS, SeaweedFS or MinIO, or the
 * API's own disk), played as the uploaded file through short-lived signed links.
 */
export const videoProvider = pgEnum("video_provider", ["stream", "storage"]);
/** uploading: an upload link was handed out; processing: the bytes arrived and the host is preparing them; ready: playable; error: the host gave up. */
export const videoStatus = pgEnum("video_status", ["uploading", "processing", "ready", "error"]);

/**
 * Hosted videos: lesson videos uploaded by those who teach, and videos copied in by importers. A video belongs to a
 * space (a course, or the space of the post it was imported for), and playing it follows that space's access: for a
 * course, the lesson that shows it must be open to the viewer (paid courses: bought or granted; free previews: anyone
 * who can see the course). Lesson video blocks point at it by `videoId`; the address to play is issued per request,
 * short-lived, and never stored in content.
 */
export const videos = pgTable(
  "videos",
  {
    id: id(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    spaceId: uuid()
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    ownerId: uuid().references(() => actors.id, { onDelete: "set null" }),
    provider: videoProvider().notNull(),
    /** Stream: the video's uid; storage: the object key. Empty until the host has given one. */
    providerRef: text().notNull().default(""),
    status: videoStatus().notNull().default("uploading"),
    filename: text().notNull().default(""),
    contentType: text().notNull().default("video/mp4"),
    size: bigint({ mode: "number" }),
    /** Length in seconds, from the host (Stream) or the uploader's browser (storage). */
    durationSeconds: integer(),
    /** Poster image: `/api/videos/<id>/thumbnail` (Stream, signed on each request) or an uploaded cover image (storage). */
    thumbnailUrl: text(),
    /** Why the host could not prepare it. */
    error: text(),
    /** Imported videos: the address it was copied from (a rerun copies only what is new). */
    sourceUrl: text(),
    readyAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.spaceId),
    index().on(t.status),
    uniqueIndex("videos_source_url_idx").on(t.communityId, t.spaceId, t.sourceUrl).where(sql`${t.sourceUrl} is not null`),
    check("videos_duration_seconds", sql`${t.durationSeconds} is null or ${t.durationSeconds} between 0 and 100000`),
  ],
);
