import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { decryptSecret, decryptToken, encryptSecret, encryptToken } from "./token-encryption.js";

test("encrypted provider credentials can be restored only with their key", () => {
  const key = randomBytes(32).toString("base64");
  const token = "provider-secret-token";
  const accountId = "whatsapp-account-1";
  const encrypted = encryptToken(token, key, accountId);

  assert.notEqual(encrypted.ciphertext.toString("utf8"), token);
  assert.equal(decryptToken(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, key, accountId), token);
  assert.throws(() => decryptToken(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, key, "another-account"));
  assert.throws(() => decryptToken(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, randomBytes(32).toString("base64"), accountId));
});

test("encrypted session data is bound to its account and purpose", () => {
  const key = randomBytes(32).toString("base64");
  const payload = JSON.stringify({ secret: "private-signal-key" });
  const context = "account-1:signal:session:device-1";
  const encrypted = encryptSecret(payload, key, context);

  assert.equal(decryptSecret(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, key, context), payload);
  assert.throws(() => decryptSecret(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, key, "account-2:signal:session:device-1"));
  assert.throws(() => decryptSecret(encrypted.ciphertext, encrypted.nonce, encrypted.authTag, key, "account-1:creds"));
});
