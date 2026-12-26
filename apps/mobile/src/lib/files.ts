/**
 * Where a file or picture lives and what to call it. Pure: no React Native, so the rules that decide whether the
 * session cookie goes with a request are tested.
 */

const trimSlash = (url: string) => url.replace(/\/+$/, "");

/** Whether an absolute address is on the API's own origin (a longer host that starts the same is not). */
export function isOwnOrigin(url: string, baseUrl: string) {
  return url.startsWith(`${trimSlash(baseUrl)}/`);
}

/** The `/files/…` path of an upload, given as a path or as an address on the API; null for anything else. */
export function ownFilePath(url: string, baseUrl: string): string | null {
  const path = url.startsWith("/") ? url : isOwnOrigin(url, baseUrl) ? url.slice(trimSlash(baseUrl).length) : null;
  return path?.startsWith("/files/") && !path.split(/[?#]/)[0]!.split("/").includes("..") ? path : null;
}

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  pdf: "application/pdf",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  zip: "application/zip",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const extension = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1]?.toLowerCase() ?? "";

export function mimeType(name: string) {
  return MIME[extension(name)] ?? "application/octet-stream";
}

export function isPictureName(name: string) {
  return mimeType(name.split(/[?#]/)[0]!).startsWith("image/");
}

/**
 * The name a downloaded file gets: the one the author gave it, else the address's last part; never a path, and with
 * the address's extension when the given name has none (so the system knows what opens it).
 */
export function fileName(url: string, preferred?: string | null) {
  const tail = url.split(/[?#]/)[0]!.split("/").pop() ?? "";
  let last = tail;
  try {
    last = decodeURIComponent(tail);
  } catch {
    // A stray "%" in an imported name: keep it as written.
  }
  const clean = (value: string) => value.replace(/[/\\:*?"<>|\u0000-\u001f]+/g, "_").replace(/^\.+/, "").trim().slice(-120);
  const name = clean(preferred ?? "") || clean(last) || "file";
  const ext = extension(clean(last));
  return extension(name) || !ext ? name : `${name}.${ext}`;
}

export type Picture = { src: string; alt?: string };
type Node = { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

/** Every picture of a rich text document, in reading order: what the picture screen pages through. */
export function docPictures(doc: { content?: unknown[] } | null | undefined, safe: (src: unknown) => string | null): Picture[] {
  const found: Picture[] = [];
  const walk = (n: Node) => {
    if (n.type === "image") {
      const src = safe(n.attrs?.src);
      if (src) found.push({ src, alt: typeof n.attrs?.alt === "string" && n.attrs.alt ? n.attrs.alt : undefined });
    }
    (n.content as Node[] | undefined)?.forEach(walk);
  };
  (doc?.content as Node[] | undefined)?.forEach(walk);
  return found;
}

/** The picture screen's route: addresses only (paths or public links), never a cookie or a token. */
export function pictureHref(pictures: Picture[], src?: string) {
  const index = Math.max(0, pictures.findIndex((p) => p.src === src));
  return { pathname: "/picture" as const, params: { pictures: JSON.stringify(pictures), index: String(index) } };
}

/** The picture screen's params back as a list; anything malformed is no picture. */
export function parsePictures(value: string | undefined): Picture[] {
  try {
    const list: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(list) ? list.filter((p): p is Picture => typeof (p as Picture)?.src === "string") : [];
  } catch {
    return [];
  }
}
