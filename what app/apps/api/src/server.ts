import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { createServer } from "node:http";
import "./config/load-env.js";
import { loadEnv } from "./config/env.js";
import { prisma } from "./db.js";
import { createMetaWebhookRouter } from "./webhooks/meta.js";
import { createAccountsRouter } from "./routes/accounts.js";
import { createAdminRouter } from "./routes/admin.js";
import { createAuthRouter } from "./routes/auth.js";
import { healthRouter } from "./routes/health.js";
import { createIntegrationRouter } from "./routes/integration.js";
import { createPersonalWhatsAppRouter } from "./routes/personal-whatsapp.js";
import { createSuperAdminRouter } from "./routes/super-admin.js";
import { createUserRouter } from "./routes/user.js";
import { createWhatsAppRouter } from "./routes/whatsapp.js";
import { PersonalWhatsAppManager } from "./services/personal-whatsapp-manager.js";
import type { AppConfig } from "./types.js";

function createConfig(): AppConfig {
  const env = loadEnv();
  return {
    nodeEnv: env.NODE_ENV,
    apiPort: env.API_PORT,
    authLoginAttemptLimit: env.AUTH_LOGIN_ATTEMPT_LIMIT,
    webOrigin: env.WEB_ORIGIN,
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    enableUnofficialWhatsApp: env.ENABLE_UNOFFICIAL_WHATSAPP,
    tokenEncryptionKey: env.TOKEN_ENCRYPTION_KEY,
    metaAppId: env.META_APP_ID,
    metaAppSecret: env.META_APP_SECRET,
    metaEmbeddedSignupConfigId: env.META_EMBEDDED_SIGNUP_CONFIG_ID,
    metaGraphApiVersion: env.META_GRAPH_API_VERSION,
    metaWebhookVerifyToken: env.META_WEBHOOK_VERIFY_TOKEN
  };
}

const config = createConfig();
const app = express();
const metaWebhook = createMetaWebhookRouter(config);
const personalWhatsApp = new PersonalWhatsAppManager(config);

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: config.webOrigin, credentials: true }));
app.use((_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  next();
});
app.use("/webhooks/meta", express.raw({ type: "application/json", limit: "5mb" }), metaWebhook.router);
app.use(express.json({ limit: "256kb" }));
app.use(
  rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: "draft-8",
    legacyHeaders: false
  })
);

app.use("/health", healthRouter);
app.use("/api/auth", createAuthRouter(config));
app.use("/api/super-admin", createSuperAdminRouter(config));
app.use("/api/admin", createAdminRouter(config));
app.use("/api/user", createUserRouter());
app.use("/api/accounts", createAccountsRouter(config, personalWhatsApp));
app.use("/api/whatsapp", createWhatsAppRouter(config, metaWebhook.isReady));
app.use("/api/whatsapp/personal", createPersonalWhatsAppRouter(config, personalWhatsApp));
app.use("/api/integration", createIntegrationRouter(config));

app.use((_request, response) => {
  response.status(404).json({
    error: { code: "NOT_FOUND", message: "The requested endpoint does not exist." }
  });
});

app.use((error: unknown, request: express.Request, response: express.Response, _next: express.NextFunction) => {
  const errorType = error instanceof Error ? error.name : "UnknownError";
  console.error("API request failed", { method: request.method, path: request.path, errorType });
  const status =
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 500
      ? error.status
      : 500;
  response.status(status).json({
    error: status === 400
      ? { code: "INVALID_JSON", message: "The request body is not valid JSON." }
      : status === 413
        ? { code: "PAYLOAD_TOO_LARGE", message: "The request body is too large." }
        : { code: "INTERNAL_ERROR", message: "The request could not be completed." }
  });
});

const server = createServer(app);

async function startServer() {
  try {
    await personalWhatsApp.restoreConnectedAccounts();
  } catch (error) {
    console.error("Could not restore personal WhatsApp sessions", {
      errorType: error instanceof Error ? error.name : "UnknownError"
    });
  }
  server.listen(config.apiPort, () => {
    console.log(`Relay API listening on port ${config.apiPort}`);
  });
}

void startServer();

async function shutdown() {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  await personalWhatsApp.stopAll();
  await metaWebhook.close();
  await prisma.$disconnect();
}

process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });
