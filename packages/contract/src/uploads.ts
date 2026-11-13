/**
 * Upload limits shared by the API (enforced) and the apps (checked before uploading, with the same messages in Chinese).
 */

export type UploadPurpose = "avatar" | "community_logo" | "post_cover" | "post_image" | "post_attachment" | "chat_attachment" | "assignment_submission" | "cover" | "page_image";

const MB = 1024 * 1024;
/** Images are never larger than this, whatever the purpose allows for other files. */
export const IMAGE_MAX_BYTES = 10 * MB;
/** No SVG: it can carry scripts. */
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const FILE_TYPES = [
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/zip",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "audio/mpeg",
  "audio/mp4",
  "video/mp4",
];
export const EXTENSIONS: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".csv",
  "application/zip": ".zip",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "video/mp4": ".mp4",
};

/** Largest file and allowed types per purpose. */
export const UPLOAD_LIMITS: Record<UploadPurpose, { maxBytes: number; types: string[] }> = {
  avatar: { maxBytes: 5 * MB, types: IMAGE_TYPES },
  community_logo: { maxBytes: 2 * MB, types: IMAGE_TYPES },
  post_cover: { maxBytes: IMAGE_MAX_BYTES, types: IMAGE_TYPES },
  post_image: { maxBytes: IMAGE_MAX_BYTES, types: IMAGE_TYPES },
  post_attachment: { maxBytes: 25 * MB, types: [...IMAGE_TYPES, ...FILE_TYPES] },
  chat_attachment: { maxBytes: 25 * MB, types: [...IMAGE_TYPES, ...FILE_TYPES] },
  assignment_submission: { maxBytes: 50 * MB, types: [...IMAGE_TYPES, ...FILE_TYPES] },
  cover: { maxBytes: IMAGE_MAX_BYTES, types: IMAGE_TYPES },
  page_image: { maxBytes: IMAGE_MAX_BYTES, types: IMAGE_TYPES },
};

export const isImageType = (contentType: string) => IMAGE_TYPES.includes(contentType.toLowerCase());

/** The `accept` attribute of a file input for a purpose. */
export const acceptFor = (purpose: UploadPurpose) => UPLOAD_LIMITS[purpose].types.join(",");

/** Largest size for this file's type under a purpose (images are capped lower). */
export const maxBytesFor = (purpose: UploadPurpose, contentType: string) =>
  isImageType(contentType) ? Math.min(UPLOAD_LIMITS[purpose].maxBytes, IMAGE_MAX_BYTES) : UPLOAD_LIMITS[purpose].maxBytes;

/** Why a file cannot be uploaded for a purpose (null: it can). `zh` gives the apps' wording. */
export function uploadProblem(purpose: UploadPurpose, file: { contentType: string; size: number }, lang: "en" | "zh" = "en") {
  const contentType = file.contentType.toLowerCase();
  const limit = UPLOAD_LIMITS[purpose];
  if (!limit.types.includes(contentType)) {
    if (limit.types === IMAGE_TYPES) return lang === "zh" ? "只能上传 JPEG、PNG、WebP 或 GIF 图片" : "Only JPEG, PNG, WebP or GIF images can be uploaded here";
    return lang === "zh" ? "不支持这种文件类型" : `Files of type ${contentType || "unknown"} cannot be uploaded`;
  }
  if (file.size < 1) return lang === "zh" ? "文件是空的" : "The file is empty";
  const max = maxBytesFor(purpose, contentType);
  if (file.size > max) return lang === "zh" ? `文件太大了，最大 ${Math.round(max / MB)} MB` : `The file is too large (at most ${Math.round(max / MB)} MB)`;
  return null;
}

/** The reason (see ./errors) behind `uploadProblem`, for the API's error. */
export function uploadProblemReason(purpose: UploadPurpose, file: { contentType: string; size: number }) {
  const contentType = file.contentType.toLowerCase();
  const limit = UPLOAD_LIMITS[purpose];
  if (!limit.types.includes(contentType)) return { reason: limit.types === IMAGE_TYPES ? ("UPLOAD_IMAGES_ONLY" as const) : ("UPLOAD_TYPE_NOT_ALLOWED" as const) };
  if (file.size < 1) return { reason: "UPLOAD_EMPTY" as const };
  const max = maxBytesFor(purpose, contentType);
  if (file.size > max) return { reason: "UPLOAD_TOO_LARGE" as const, params: { max: Math.round(max / MB) } };
  return null;
}

/** "1.2 MB" */
export const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < MB ? `${Math.round(n / 1024)} KB` : `${(n / MB).toFixed(1)} MB`);
