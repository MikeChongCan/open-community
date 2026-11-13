import { timingSafeEqual } from "node:crypto";

const b64url = (s: string | Uint8Array) => Buffer.from(s).toString("base64url");
const sign = (secret: string, purpose: string, payload: string) => new Bun.CryptoHasher("sha256", secret).update(`${purpose}:${payload}`).digest();

/** Sign a purpose-bound payload for a public link. */
export function signedToken(secret: string, purpose: string, payload: string) {
  return `${b64url(payload)}.${b64url(sign(secret, purpose, payload))}`;
}

/** Verify and decode a purpose-bound payload. */
export function readSignedToken(secret: string, purpose: string, token: string) {
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const payload = Buffer.from(parts[0], "base64url").toString();
  const expected = sign(secret, purpose, payload);
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return payload;
}
