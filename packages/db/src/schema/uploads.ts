import { bigint, boolean, index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "./_shared";
import { actors, communities } from "./community";

/** What a file is for: sets its size limit, allowed types, and who may fetch it (see `UPLOAD_PURPOSES` in core). */
export const uploadPurpose = pgEnum("upload_purpose", [
  "avatar",
  "community_logo",
  "post_cover",
  "post_image",
  "post_attachment",
  "chat_attachment",
  "assignment_submission",
  /** Course and event covers: shown on catalog cards, lock screens and public event pages, so anyone may fetch them. */
  "cover",
  /** Images in the rules, the About text and lessons: shown to visitors too, so anyone may fetch them. */
  "page_image",
]);
/** pending: a signed upload URL was handed out; ready: the file arrived and was checked. */
export const uploadStatus = pgEnum("upload_status", ["pending", "ready"]);

/**
 * Uploaded files (images and attachments) kept in the storage adapter (S3-compatible or local disk) under `key`.
 * A file belongs to the context it was uploaded for, and fetching it follows that context's access, wherever its
 * URL is pasted: a space (posts), a chat room, or an assignment submission. Avatars and community logos are public.
 */
export const uploads = pgTable(
  "uploads",
  {
    id: id(),
    communityId: uuid()
      .notNull()
      .references(() => communities.id, { onDelete: "cascade" }),
    ownerId: uuid()
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    /** Storage key, e.g. `<communityId>/<uploadId>.png`; served at `/files/<key>`. */
    key: text().notNull().unique(),
    purpose: uploadPurpose().notNull(),
    contentType: text().notNull(),
    /** Bytes, as declared when the upload started and checked when it completes. */
    size: bigint({ mode: "number" }).notNull(),
    filename: text().notNull(),
    status: uploadStatus().notNull().default("pending"),
    /** Anyone with the link may fetch it (avatars, logos); otherwise the context below decides. */
    public: boolean().notNull().default(false),
    spaceId: uuid(),
    roomId: uuid(),
    submissionId: uuid(),
    createdAt: createdAt(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.ownerId, t.createdAt), index().on(t.status, t.createdAt)],
);
