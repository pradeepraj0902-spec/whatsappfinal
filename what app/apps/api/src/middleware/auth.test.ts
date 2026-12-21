import assert from "node:assert/strict";
import test from "node:test";
import { isTrustedOrigin } from "./auth.js";

test("trusts the configured web origin exactly", () => {
  assert.equal(isTrustedOrigin("http://localhost:5173", "http://localhost:5173"), true);
});

test("allows equivalent loopback hosts in non-production mode", () => {
  assert.equal(isTrustedOrigin("http://127.0.0.1:5173", "http://localhost:5173", true), true);
  assert.equal(isTrustedOrigin("http://[::1]:5173", "http://localhost:5173", true), true);
});

test("keeps loopback aliases disabled by default and rejects unrelated origins", () => {
  assert.equal(isTrustedOrigin("http://127.0.0.1:5173", "http://localhost:5173"), false);
  assert.equal(isTrustedOrigin("http://evil.example:5173", "http://localhost:5173", true), false);
  assert.equal(isTrustedOrigin("http://127.0.0.1:4173", "http://localhost:5173", true), false);
  assert.equal(isTrustedOrigin("https://127.0.0.1:5173", "http://localhost:5173", true), false);
});
