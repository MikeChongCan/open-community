import { uploadFile, type UploadTarget } from "@terminus/client";
import * as ImagePicker from "expo-image-picker";
import { client } from "./api";

/**
 * Pick a photo from the library and upload it for `target` (a post, an avatar, a submission). Resolves to the
 * upload (its `url` goes into the document or profile), or null when the member cancelled. Errors carry Chinese text
 * (too large, wrong type, refused).
 */
export async function pickAndUploadImage(target: UploadTarget) {
  // No library permission: the system photo picker (iOS 14+, Android's photo picker) hands over only the chosen
  // photo. Asking for full access first was a needless prompt, and after a 不允许 photos could never be added.
  // `Compatible` hands over iPhone photos (HEIC) as JPEG, a type the server accepts.
  const picked = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 0.85,
    allowsMultipleSelection: false,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
  });
  if (picked.canceled || !picked.assets[0]) return null;
  const asset = picked.assets[0];
  // The browser hands over the File itself; native builds read the picked file from its local URI.
  const raw = asset.file ?? (await (await fetch(asset.uri)).blob());
  const contentType = asset.mimeType || raw.type || "image/jpeg";
  // React Native sends a Blob's own type as Content-Type (dropping the header we pass); a blob read from a file URI
  // has none, and the upload is refused unless it matches the declared type.
  const body = raw.type === contentType ? raw : new Blob([raw], { type: contentType });
  const ext = contentType.split("/")[1]?.replace("jpeg", "jpg") ?? "jpg";
  // The size of the bytes actually sent: with `quality` the picker re-encodes, so `fileSize` (the original's) differs
  // and the server refuses the upload.
  return uploadFile(client, { body, contentType, size: (body as Blob).size ?? asset.fileSize, name: asset.fileName ?? `photo.${ext}` }, target);
}
