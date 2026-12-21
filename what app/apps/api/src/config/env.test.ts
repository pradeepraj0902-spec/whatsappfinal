import assert from "node:assert/strict";
import test from "node:test";
import { loadEnv } from "./env.js";

test("rejects an invalid Meta Graph API version", () => {
  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: "test",
        API_PORT: "3000",
        WEB_ORIGIN: "http://localhost:5173",
        DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
        REDIS_URL: "redis://localhost:6379",
        META_GRAPH_API_VERSION: "latest"
      }),
    /META_GRAPH_API_VERSION/
  );
});

test("accepts valid local configuration without Meta credentials", () => {
  const config = loadEnv({
    NODE_ENV: "test",
    API_PORT: "3000",
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
    REDIS_URL: "redis://localhost:6379",
    META_APP_ID: "",
    META_APP_SECRET: "",
    META_EMBEDDED_SIGNUP_CONFIG_ID: "",
    META_WEBHOOK_VERIFY_TOKEN: ""
  });
  assert.equal(config.NODE_ENV, "test");
  assert.equal(config.META_APP_ID, undefined);
  assert.equal(config.META_APP_SECRET, undefined);
  assert.equal(config.META_EMBEDDED_SIGNUP_CONFIG_ID, undefined);
  assert.equal(config.META_WEBHOOK_VERIFY_TOKEN, undefined);
  assert.equal(config.ENABLE_UNOFFICIAL_WHATSAPP, false);
  assert.equal(config.AUTH_LOGIN_ATTEMPT_LIMIT, 100);
});

test("keeps a stricter production login limit and allows a validated override", () => {
  const production = loadEnv({
    NODE_ENV: "production",
    WEB_ORIGIN: "https://relay.example.com",
    DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
    REDIS_URL: "redis://localhost:6379"
  });
  assert.equal(production.AUTH_LOGIN_ATTEMPT_LIMIT, 10);

  const configured = loadEnv({
    NODE_ENV: "development",
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
    REDIS_URL: "redis://localhost:6379",
    AUTH_LOGIN_ATTEMPT_LIMIT: "250"
  });
  assert.equal(configured.AUTH_LOGIN_ATTEMPT_LIMIT, 250);
  assert.throws(
    () => loadEnv({
      NODE_ENV: "development",
      WEB_ORIGIN: "http://localhost:5173",
      DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
      REDIS_URL: "redis://localhost:6379",
      AUTH_LOGIN_ATTEMPT_LIMIT: "0"
    }),
    /AUTH_LOGIN_ATTEMPT_LIMIT/
  );
});

test("requires Super Admin bootstrap credentials as a pair", () => {
  assert.throws(
    () => loadEnv({
      NODE_ENV: "test",
      WEB_ORIGIN: "http://localhost:5173",
      DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
      REDIS_URL: "redis://localhost:6379",
      SUPER_ADMIN_EMAIL: "root@example.com"
    }),
    /SUPER_ADMIN_EMAIL/
  );
  const config = loadEnv({
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
    REDIS_URL: "redis://localhost:6379",
    SUPER_ADMIN_EMAIL: "root@example.com",
    SUPER_ADMIN_PASSWORD: "correct horse battery"
  });
  assert.equal(config.SUPER_ADMIN_EMAIL, "root@example.com");
});

test("enables unofficial personal linking only with an explicit true flag", () => {
  const config = loadEnv({
    NODE_ENV: "test",
    WEB_ORIGIN: "http://localhost:5173",
    DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
    REDIS_URL: "redis://localhost:6379",
    ENABLE_UNOFFICIAL_WHATSAPP: "true"
  });
  assert.equal(config.ENABLE_UNOFFICIAL_WHATSAPP, true);
});

test("rejects malformed token encryption keys", () => {
  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: "test",
        API_PORT: "3000",
        WEB_ORIGIN: "http://localhost:5173",
        DATABASE_URL: "postgresql://relay:relay-local@localhost:5432/relay",
        TOKEN_ENCRYPTION_KEY: "not-a-32-byte-key"
      }),
    /TOKEN_ENCRYPTION_KEY/
  );
});
