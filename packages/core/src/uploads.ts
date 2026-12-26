import { and, count, eq, gt, lt, or, sql } from "drizzle-orm";
import { EXTENSIONS, uploadProblem, uploadProblemReason, type UploadPurpose } from "@terminus/contract/uploads";
import { schema, type Db } from "@terminus/db";
import { DomainError, type Ctx, type Viewer } from "./context";
import { assertScope, findSpace, isStaff, loadSpaceAccess } from "./permissions";
import { loadRoom, loadWritableRoom } from "./chat";
import { loadSubmission, submissionForUpload } from "./course-ops";
import { loadCourse } from "./courses";
import { audit } from "./audit";
import { assertImporter } from "./imports";
import { resolveStorage, UPLOAD_URL_TTL, type FileStorage } from "./storage";

export { IMAGE_MAX_BYTES, isImageType, UPLOAD_LIMITS, type UploadPurpose } from "@terminus/contract/uploads";

const { uploads } = schema;
type UploadRow = typeof uploads.$inferSelect;

/**
 * Uploads: a client asks for a signed upload URL (purpose, type, size, and the space, chat or assignment it is for), PUTs
 * the bytes straight to storage, then completes the upload, which checks what arrived. The file's URL (`/files/<key>` on
 * the API; see `fileUrl`) can then go into a profile, a post, a message or a submission. Fetching it follows the context it was
 * uploaded for: the space's readers, the chat's participants, the people who may see the submission. Avatars and
 * community logos are public.
 */

type Context = "none" | "admin" | "space" | "room" | "submission" | "page";
/** Per purpose: the context it must name, and whether anyone may fetch it (limits and types: `UPLOAD_LIMITS`). */
export const UPLOAD_PURPOSES: Record<UploadPurpose, { context: Context; public: boolean }> = {
  avatar: { context: "none", public: true },
  community_logo: { context: "admin", public: true },
  post_cover: { context: "space", public: false },
  post_image: { context: "space", public: false },
  post_attachment: { context: "space", public: false },
  chat_attachment: { context: "room", public: false },
  assignment_submission: { context: "submission", public: false },
  // Course and event covers show on catalog cards, lock screens and public event pages: public, like avatars.
  cover: { context: "space", public: true },
  // Images in the rules and About text (admins; no space) and in lessons (the course's space): visitors see them too.
  page_image: { context: "page", public: true },
};

/** Uploads a member may start per hour. */
const HOURLY_UPLOADS = 120;

export type FilesDeps = { storage: FileStorage; /** Public URL of the API, which serves the files at `/files/<key>` (S3 uploads' URLs start with it). */ baseUrl: string };

function filesOf(ctx: Ctx): FilesDeps {
  if (!ctx.files) throw new DomainError("BAD_REQUEST", "File uploads are not configured", "FILE_UPLOADS_NOT_CONFIGURED");
  return ctx.files;
}

/**
 * The address an uploaded file is stored and shared under. Files on this server's disk get the same-origin path
 * (`/files/<key>`), so posts, profiles and messages keep working when the API's host changes (a restarted tunnel, a
 * new domain); clients off that origin resolve it against the API (`absoluteSrc`). With S3 storage the address is
 * absolute (`<baseUrl>/files/<key>`). Either way `/files/<key>` on the API checks access and serves or redirects.
 */
export const fileUrl = (deps: FilesDeps, key: string) => (deps.storage.name === "local" ? `/files/${key}` : `${deps.baseUrl}/files/${key}`);

/** Agents need the scope by name (`uploads.create` or `uploads.*`): a catch-all key does not let them upload files. */
function assertUploadScope(ctx: Ctx, spaceId?: string) {
  const actions = ctx.viewer.scopes?.actions ?? [];
  if (ctx.viewer.kind === "agent" && !actions.includes("uploads.create") && !actions.includes("uploads.*")) {
    throw new DomainError("FORBIDDEN", 'Agents need the "uploads.create" scope to upload files', "AGENT_KEY_NEEDS_SCOPE", { action: "uploads.create" });
  }
  assertScope(ctx, "uploads.create", spaceId);
}

export function presentUpload(deps: FilesDeps, row: UploadRow) {
  return {
    id: row.id,
    purpose: row.purpose,
    url: fileUrl(deps, row.key),
    contentType: row.contentType,
    size: row.size,
    filename: row.filename,
    status: row.status,
    createdAt: row.createdAt,
  };
}

/** Checks type and size for a purpose; the message says what is allowed. */
export function checkUploadFile(purpose: UploadPurpose, file: { contentType: string; size: number }) {
  const problem = uploadProblem(purpose, file);
  const why = uploadProblemReason(purpose, file);
  if (problem) throw new DomainError("BAD_REQUEST", problem, why?.reason, why?.params);
  return file.contentType.toLowerCase();
}

/** Starts an upload: checks the purpose's rules and the context, records it, and returns where to PUT the bytes. */
export async function createUpload(
  ctx: Ctx,
  input: { purpose: UploadPurpose; contentType: string; size: number; filename: string; spaceId?: string; roomId?: string; lessonId?: string; blockId?: string },
) {
  const deps = filesOf(ctx);
  const rule = UPLOAD_PURPOSES[input.purpose];
  const contentType = checkUploadFile(input.purpose, input);
  const where: { spaceId?: string; roomId?: string; submissionId?: string } = {};
  if (rule.context === "admin") {
    assertUploadScope(ctx);
    if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can change the community logo", "ADMINS_CHANGE_COMMUNITY_LOGO");
  } else if (rule.context === "page" && !input.spaceId) {
    assertUploadScope(ctx);
    if (ctx.viewer.role !== "admin") throw new DomainError("FORBIDDEN", "Only admins can edit the rules and the About page", "ADMINS_EDIT_COMMUNITY_PAGES");
  } else if (rule.context === "space" || rule.context === "page") {
    if (!input.spaceId) throw new DomainError("BAD_REQUEST", "spaceId is required for this upload", "SPACEID_REQUIRED_UPLOAD");
    assertUploadScope(ctx, input.spaceId);
    const access = await loadSpaceAccess(ctx, input.spaceId);
    if (!access.canWrite) throw new DomainError("FORBIDDEN", "Join the space to upload files to it", "JOIN_SPACE_UPLOAD_FILES");
    where.spaceId = access.space.id;
  } else if (rule.context === "room") {
    if (!input.roomId) throw new DomainError("BAD_REQUEST", "roomId is required for this upload", "ROOMID_REQUIRED_UPLOAD");
    const access = await loadWritableRoom(ctx, input.roomId);
    assertUploadScope(ctx, access.room.spaceId ?? undefined);
    where.roomId = access.room.id;
  } else if (rule.context === "submission") {
    if (!input.lessonId || !input.blockId) throw new DomainError("BAD_REQUEST", "lessonId and blockId are required for this upload", "LESSONID_BLOCKID_REQUIRED_UPLOAD");
    assertUploadScope(ctx);
    where.submissionId = await submissionForUpload(ctx, { lessonId: input.lessonId, blockId: input.blockId });
  } else assertUploadScope(ctx);

  const [recent] = await ctx.db
    .select({ n: count() })
    .from(uploads)
    .where(and(eq(uploads.ownerId, ctx.viewer.id), gt(uploads.createdAt, new Date(Date.now() - 3_600_000))));
  if ((recent?.n ?? 0) >= HOURLY_UPLOADS) throw new DomainError("TOO_MANY_REQUESTS", "Too many uploads; try again later", "TOO_MANY_UPLOADS_TRY_AGAIN_LATER");

  const id = Bun.randomUUIDv7();
  const key = `${rule.public ? "public" : "private"}/${ctx.viewer.communityId}/${id}${EXTENSIONS[contentType] ?? ""}`;
  const filename = input.filename.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 200) || `file${EXTENSIONS[contentType] ?? ""}`;
  const [row] = await ctx.db
    .insert(uploads)
    .values({ id, communityId: ctx.viewer.communityId, ownerId: ctx.viewer.id, key, purpose: input.purpose, contentType, size: input.size, filename, public: rule.public, ...where })
    .returning();
  const put = await deps.storage.presignPut(key, { contentType, size: input.size }, UPLOAD_URL_TTL);
  return { upload: presentUpload(deps, row!), uploadUrl: put.url, method: "PUT" as const, headers: put.headers, expiresAt: new Date(Date.now() + UPLOAD_URL_TTL * 1000) };
}

/**
 * Stores a file an importer copied from another platform (the bytes in hand) as a ready upload, checked like any
 * upload for its purpose and owned by its author there. Its URL then goes into the imported profile or content.
 */
export async function importFile(
  ctx: Ctx,
  input: { purpose: UploadPurpose; contentType: string; filename: string; data: Uint8Array; ownerId?: string; spaceId?: string },
) {
  assertImporter(ctx);
  const deps = filesOf(ctx);
  const rule = UPLOAD_PURPOSES[input.purpose];
  const size = input.data.byteLength;
  const contentType = checkUploadFile(input.purpose, { contentType: input.contentType, size });
  let spaceId: string | null = null;
  if (input.spaceId) {
    const space = await findSpace(ctx, input.spaceId);
    if (!space) throw new DomainError("NOT_FOUND", "Space not found", "SPACE_NOT_FOUND");
    spaceId = space.id;
  } else if (rule.context === "space") throw new DomainError("BAD_REQUEST", "spaceId is required for this upload", "SPACEID_REQUIRED_UPLOAD");
  const id = Bun.randomUUIDv7();
  const key = `${rule.public ? "public" : "private"}/${ctx.viewer.communityId}/${id}${EXTENSIONS[contentType] ?? ""}`;
  // The adapter the settings currently select (local disk or S3), which stores server-side bytes directly.
  const storage = await resolveStorage(deps.storage);
  if (storage.put) await storage.put(key, input.data.buffer.slice(input.data.byteOffset, input.data.byteOffset + size) as ArrayBuffer, contentType);
  else {
    const put = await storage.presignPut(key, { contentType, size }, UPLOAD_URL_TTL);
    const res = await fetch(put.url, { method: "PUT", headers: put.headers, body: input.data });
    if (!res.ok) throw new Error(`Storing ${key} failed: ${res.status}`);
  }
  const filename = input.filename.replace(/[\\/\u0000-\u001f]/g, "_").trim().slice(0, 200) || `file${EXTENSIONS[contentType] ?? ""}`;
  const row = await ctx.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(uploads)
      .values({ id, communityId: ctx.viewer.communityId, ownerId: input.ownerId ?? ctx.viewer.id, key, purpose: input.purpose, contentType, size, filename, public: rule.public, spaceId, status: "ready", completedAt: new Date() })
      .returning();
    await audit(ctx, tx, "upload.imported", "upload", id, { purpose: input.purpose, size });
    return created!;
  });
  return presentUpload(deps, row);
}

/** Finishes an upload once the bytes are in storage: the size (and type, where the store keeps it) must match. */
export async function completeUpload(ctx: Ctx, uploadId: string) {
  const deps = filesOf(ctx);
  const [row] = await ctx.db.select().from(uploads).where(and(eq(uploads.id, uploadId), eq(uploads.ownerId, ctx.viewer.id)));
  if (!row) throw new DomainError("NOT_FOUND", "Upload not found", "UPLOAD_NOT_FOUND");
  if (row.status === "ready") return presentUpload(deps, row);
  const stored = await deps.storage.stat(row.key);
  if (!stored) throw new DomainError("BAD_REQUEST", "The file has not been uploaded yet", "FILE_HAS_NOT_BEEN_UPLOADED_YET");
  if (stored.size !== row.size || (stored.contentType && stored.contentType.split(";")[0]!.trim().toLowerCase() !== row.contentType)) {
    await deps.storage.delete(row.key);
    await ctx.db.delete(uploads).where(eq(uploads.id, row.id));
    throw new DomainError("BAD_REQUEST", "The uploaded file does not match its declared type and size", "UPLOADED_FILE_DOES_NOT_MATCH_DECLARED");
  }
  const [ready] = await ctx.db.transaction(async (tx) => {
    const updated = await tx.update(uploads).set({ status: "ready", completedAt: new Date() }).where(eq(uploads.id, row.id)).returning();
    await audit(ctx, tx, "uploads.create", "upload", row.id, { purpose: row.purpose, contentType: row.contentType, size: row.size, spaceId: row.spaceId, roomId: row.roomId });
    return updated;
  });
  return presentUpload(deps, ready!);
}

/**
 * The upload behind `/files/<key>` when the viewer (null: not signed in) may fetch it; NOT_FOUND otherwise, so
 * outsiders cannot tell a private file from a missing one.
 */
export async function fileForViewer(db: Db, viewer: Viewer | null, key: string) {
  const [row] = await db.select().from(uploads).where(and(eq(uploads.key, key), eq(uploads.status, "ready")));
  const missing = new DomainError("NOT_FOUND", "File not found", "FILE_NOT_FOUND");
  if (!row) throw missing;
  if (row.public) return row;
  if (!viewer || viewer.communityId !== row.communityId || viewer.status === "pending") throw missing;
  if (row.ownerId === viewer.id) return row;
  const ctx: Ctx = { db, viewer };
  try {
    if (row.spaceId) {
      await loadSpaceAccess(ctx, row.spaceId);
      assertScope(ctx, "posts.read", row.spaceId);
      // Files of a course (lesson attachments) are for those who may take it: paid courses buyers and grantees,
      // private ones those granted, level and time ones those who qualify, and those who teach. A file a free preview
      // lesson shows is for everyone who can see the course, like the preview itself.
      const [course] = await db.select({ access: schema.courses.access }).from(schema.courses).where(eq(schema.courses.spaceId, row.spaceId));
      if (course && !(await loadCourse(ctx, row.spaceId)).granted && !(await inOpenPreview(db, row.spaceId, row.key))) throw missing;
    } else if (row.roomId) await loadRoom(ctx, row.roomId);
    else if (row.submissionId) await loadSubmission(ctx, row.submissionId);
    else if (!isStaff(ctx)) throw missing;
  } catch (error) {
    if (error instanceof DomainError) throw missing;
    throw error;
  }
  return row;
}

/** Whether a published free preview lesson of the course shows the file (in its blocks or resources). */
async function inOpenPreview(db: Db, courseId: string, key: string) {
  const pattern = `%/files/${key.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [hit] = await db
    .select({ id: schema.courseLessons.id })
    .from(schema.courseLessons)
    .where(
      and(
        eq(schema.courseLessons.courseId, courseId),
        eq(schema.courseLessons.isPreview, true),
        eq(schema.courseLessons.status, "published"),
        or(sql`${schema.courseLessons.blocks}::text like ${pattern}`, sql`${schema.courseLessons.resources}::text like ${pattern}`),
      ),
    )
    .limit(1);
  return !!hit;
}

/** Uploads started but never completed are removed after a day (run by the worker). */
export async function purgeAbandonedUploads(db: Db, storage: FileStorage, now = new Date()) {
  const stale = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.status, "pending"), lt(uploads.createdAt, new Date(now.getTime() - 86_400_000))))
    .limit(500);
  for (const row of stale) {
    await storage.delete(row.key);
    await db.delete(uploads).where(eq(uploads.id, row.id));
  }
  return stale.length;
}
