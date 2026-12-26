import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { validateApplePrivateKey } from "./social-sign-in";

const ecPem = (namedCurve: string) =>
  generateKeyPairSync("ec", { namedCurve }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();

test("validateApplePrivateKey accepts a P-256 EC key and rejects P-384", () => {
  const p256 = ecPem("prime256v1");
  const key = validateApplePrivateKey(p256);
  expect(key.asymmetricKeyType).toBe("ec");
  expect(key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");

  const p384 = ecPem("secp384r1");
  expect(() => validateApplePrivateKey(p384)).toThrow("Expected a P-256 EC private key (.p8)");
});
