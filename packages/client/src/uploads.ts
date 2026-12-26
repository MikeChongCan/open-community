import { i18n, type MessageDescriptor } from "@lingui/core";
import { errorDescriptor } from "@terminus/contract/errors";
import { uploadProblemReason, type UploadPurpose } from "@terminus/contract/uploads";
import type { Client } from "./index";

export type UploadTarget = { purpose: UploadPurpose; spaceId?: string; roomId?: string; lessonId?: string; blockId?: string };
type UploadBody = Blob | ArrayBuffer | Uint8Array;

export const UPLOAD_FAILED: MessageDescriptor = /* i18n */ { id: "Upload failed. Please try again." };
export const UPLOAD_FAILED_NETWORK: MessageDescriptor = /* i18n */ { id: "Upload failed. Check your network and try again." };

/** Why a file cannot be uploaded for a purpose, in the active language (null: it can). */
export function uploadProblem(purpose: UploadPurpose, file: { contentType: string; size: number }): string | null {
  const why = uploadProblemReason(purpose, file);
  return why ? i18n._(errorDescriptor(why.reason, "params" in why ? why.params : {})) : null;
}

/**
 * Uploads a file: checks the purpose's limits (message in the active language), asks the API for a signed URL, PUTs
 * the bytes there (storage or the API itself), then completes the upload. Returns the upload, whose `url` goes into
 * the profile, post, message or submission.
 */
export async function uploadFile(client: Client, file: { body: UploadBody; contentType: string; size: number; name: string }, target: UploadTarget) {
  const problem = uploadProblem(target.purpose, file);
  if (problem) throw new Error(problem);
  const ticket = await client.uploads.create({ ...target, contentType: file.contentType, size: file.size, filename: file.name });
  const res = await fetch(ticket.uploadUrl, { method: ticket.method, headers: ticket.headers, body: file.body as BodyInit });
  if (!res.ok) throw new Error(i18n._(UPLOAD_FAILED));
  return client.uploads.complete({ uploadId: ticket.upload.id });
}
