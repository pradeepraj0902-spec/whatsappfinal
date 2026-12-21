import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const NONCE_LENGTH = 12;

function decodeKey(encodedKey: string): Buffer {
  const key = Buffer.from(encodedKey, "base64");
  if (key.length !== 32 || key.toString("base64") !== encodedKey) {
    throw new Error("TOKEN_ENCRYPTION_KEY must be a canonical base64-encoded 32-byte key.");
  }
  return key;
}

export function encryptToken(token: string, encodedKey: string, accountId: string) {
  return encryptSecret(token, encodedKey, accountId);
}

export function decryptToken(
  encryptedToken: Uint8Array,
  nonce: Uint8Array,
  authTag: Uint8Array,
  encodedKey: string,
  accountId: string
): string {
  return decryptSecret(encryptedToken, nonce, authTag, encodedKey, accountId);
}

export function encryptSecret(value: string, encodedKey: string, context: string) {
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", decodeKey(encodedKey), nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { ciphertext, nonce, authTag: cipher.getAuthTag() };
}

export function decryptSecret(
  ciphertext: Uint8Array,
  nonce: Uint8Array,
  authTag: Uint8Array,
  encodedKey: string,
  context: string
): string {
  if (nonce.length !== NONCE_LENGTH || authTag.length !== 16) {
    throw new Error("Encrypted WhatsApp session data is invalid.");
  }
  const decipher = createDecipheriv("aes-256-gcm", decodeKey(encodedKey), nonce);
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
