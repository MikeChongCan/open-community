import { Directory, File, Paths } from "expo-file-system";
import { Image, Platform } from "react-native";
import { fileSource } from "@/lib/api";

/**
 * Local copies of a post's photos for the rich-text editor. The native editor loads an <img> by itself, without the
 * session cookie, so private uploads would not show: each photo is downloaded once (with the cookie) into the cache and
 * the editor is given that file. The editor keeps the document's own address for it (see rich-html.ts).
 */

const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};

const size = (uri: string) => new Promise<{ width: number; height: number }>((resolve, reject) => Image.getSize(uri, (width, height) => resolve({ width, height }), reject));

/** How big a photo is drawn in the editor: the text's width at most, and not taller than it is wide (a little more for portraits). */
export function fitPhoto(natural: { width: number; height: number }, maxWidth: number) {
  if (!(natural.width > 0 && natural.height > 0)) return { width: maxWidth, height: Math.round(maxWidth * 0.75) };
  let width = Math.min(maxWidth, natural.width);
  let height = (width * natural.height) / natural.width;
  const maxHeight = maxWidth * 1.25;
  if (height > maxHeight) {
    width = (width * maxHeight) / height;
    height = maxHeight;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

/** A photo's local file and its size in the editor, or null when it cannot be fetched. */
export async function localPhoto(src: string, maxWidth: number): Promise<{ uri: string; width: number; height: number } | null> {
  try {
    const source = fileSource(src);
    let uri = source.uri;
    if (Platform.OS !== "web") {
      const dir = new Directory(Paths.cache, "editor-photos");
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      const ext = /\.(jpe?g|png|gif|webp|heic)(?:$|\?)/i.exec(source.uri)?.[1] ?? "jpg";
      const file = new File(dir, `${hash(source.uri)}.${ext.toLowerCase()}`);
      if (!file.exists || file.size === 0) await File.downloadFileAsync(source.uri, file, { headers: source.headers ?? {}, idempotent: true });
      uri = file.uri;
    }
    return { uri, ...fitPhoto(await size(uri), maxWidth) };
  } catch {
    return null;
  }
}

/** Local copies of `sources` (those that could be fetched), by source. */
export async function localPhotos(sources: string[], maxWidth: number) {
  const found = await Promise.all(sources.map(async (src) => [src, await localPhoto(src, maxWidth)] as const));
  return Object.fromEntries(found.filter((f): f is readonly [string, NonNullable<(typeof f)[1]>] => !!f[1]));
}
