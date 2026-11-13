import { uploadProblem, type UploadPurpose } from "@terminus/contract/uploads";
import type { Client } from "./index";

export type UploadTarget = { purpose: UploadPurpose; spaceId?: string; roomId?: string; lessonId?: string; blockId?: string };
type UploadBody = Blob | ArrayBuffer | Uint8Array;

/**
 * Uploads a file: checks the purpose's limits (Chinese message), asks the API for a signed URL, PUTs the bytes there
 * (storage or the API itself), then completes the upload. Returns the upload, whose `url` goes into the profile, post,
 * message or submission.
 */
export async function uploadFile(client: Client, file: { body: UploadBody; contentType: string; size: number; name: string }, target: UploadTarget) {
  const problem = uploadProblem(target.purpose, file, "zh");
  if (problem) throw new Error(problem);
  const ticket = await client.uploads.create({ ...target, contentType: file.contentType, size: file.size, filename: file.name });
  const res = await fetch(ticket.uploadUrl, { method: ticket.method, headers: ticket.headers, body: file.body as BodyInit });
  if (!res.ok) throw new Error("上传失败，请重试");
  return client.uploads.complete({ uploadId: ticket.upload.id });
}
