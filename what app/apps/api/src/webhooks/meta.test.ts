import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { isValidSignature } from "./meta.js";

test("accepts only a valid SHA-256 signature for the exact webhook body", () => {
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
  const secret = "local-test-secret";
  const validSignature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  assert.equal(isValidSignature(body, validSignature, secret), true);
  assert.equal(isValidSignature(Buffer.from(`${body.toString()} `), validSignature, secret), false);
  assert.equal(isValidSignature(body, "sha256=invalid", secret), false);
  assert.equal(isValidSignature(body, undefined, secret), false);
});
