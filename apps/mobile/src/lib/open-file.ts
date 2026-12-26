import { t } from "@lingui/core/macro";
import { Directory, File, Paths } from "expo-file-system";
import { useRef, useState } from "react";
import { Linking, Platform, Share } from "react-native";
import { baseUrl, fileSource, fileUrl } from "@/lib/api";
import { notice } from "@/lib/confirm";
import { fileName, mimeType, ownFilePath } from "@/lib/files";

const downloads = () => new Directory(Paths.cache, "open-files");

/** A folder per address, so two files with the same name don't overwrite each other. */
function folderFor(url: string) {
  let hash = 5381;
  for (let i = 0; i < url.length; i++) hash = ((hash << 5) + hash + url.charCodeAt(i)) >>> 0;
  const folder = new Directory(downloads(), hash.toString(36));
  folder.create({ intermediates: true, idempotent: true });
  return folder;
}

/**
 * Hand an address to the person without it leaving the app unsigned: an upload is downloaded here with the session,
 * then offered through the system (iOS: the share sheet, with Quick Look and "Save to Files"; Android: opened in the
 * app that reads it, or saved to a folder they pick when there is none or with `save`). Another app only ever gets the
 * file, never the address or the session. Links that are not uploads open as links.
 */
export async function openFile(url: string, name?: string | null, onProgress?: (fraction: number) => void, save = false) {
  if (Platform.OS === "web" || !ownFilePath(url, baseUrl)) return void Linking.openURL(fileUrl(url));
  const title = fileName(url, name);
  let file: File;
  try {
    const source = fileSource(url);
    file = new File(folderFor(source.uri), title);
    await File.downloadFileAsync(source.uri, file, {
      headers: source.headers,
      idempotent: true,
      onProgress: ({ bytesWritten, totalBytes }) => totalBytes > 0 && onProgress?.(bytesWritten / totalBytes),
    });
  } catch {
    notice(t`Couldn't download the file. Check your connection and try again.`);
    return;
  }
  if (Platform.OS === "ios") return void (await Share.share({ url: file.uri }).catch(() => {}));
  if (!save) {
    try {
      return await file.preview({ mimeType: mimeType(title) });
    } catch {
      // No app on this phone reads it: keep a copy instead.
    }
  }
  let folder: Directory;
  try {
    folder = await Directory.pickDirectoryAsync();
  } catch {
    return; // Closed the folder picker.
  }
  let copy: File | null = null;
  try {
    copy = folder.createFile(title, mimeType(title));
    copy.write(await file.bytes());
    notice(t`Saved`);
  } catch {
    // Don't leave an empty file with the name of the one that failed.
    try {
      copy?.delete();
    } catch {
      // The folder refused the delete as well.
    }
    notice(t`Couldn't save the file there. Choose another folder.`);
  }
}

/** One file row: `progress` (0 to 1) while it downloads, null otherwise; a second tap while busy does nothing. */
export function useFileOpener({ save = false }: { save?: boolean } = {}) {
  const [progress, setProgress] = useState<number | null>(null);
  const busy = useRef(false);
  const open = async (url: string, name?: string | null) => {
    if (busy.current) return;
    busy.current = true;
    setProgress(0);
    try {
      await openFile(url, name, setProgress, save);
    } finally {
      busy.current = false;
      setProgress(null);
    }
  };
  return { progress, open };
}
