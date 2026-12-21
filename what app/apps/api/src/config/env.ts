import { z } from "zod";

const optionalNonEmpty = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().trim().min(1).optional()
);
const encryptionKey = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string()
    .refine(
      (value) => Buffer.from(value, "base64").length === 32 && Buffer.from(value, "base64").toString("base64") === value,
      "must be a canonical base64-encoded 32-byte key"
    )
    .optional()
);
const optionalPassword = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().min(12).max(128).optional()
);

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  AUTH_LOGIN_ATTEMPT_LIMIT: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.coerce.number().int().min(1).max(1000).optional()
  ),
  WEB_ORIGIN: z.string().url(),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  SUPER_ADMIN_EMAIL: z.preprocess(
    (value) => value === "" ? undefined : value,
    z.string().trim().email().optional()
  ),
  SUPER_ADMIN_PASSWORD: optionalPassword,
  ENABLE_UNOFFICIAL_WHATSAPP: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  TOKEN_ENCRYPTION_KEY: encryptionKey,
  META_APP_ID: optionalNonEmpty,
  META_APP_SECRET: optionalNonEmpty,
  META_EMBEDDED_SIGNUP_CONFIG_ID: optionalNonEmpty,
  META_GRAPH_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v27.0"),
  META_WEBHOOK_VERIFY_TOKEN: optionalNonEmpty
}).superRefine((value, context) => {
  if (Boolean(value.SUPER_ADMIN_EMAIL) !== Boolean(value.SUPER_ADMIN_PASSWORD)) {
    context.addIssue({
      code: "custom",
      path: ["SUPER_ADMIN_EMAIL"],
      message: "must be provided together with SUPER_ADMIN_PASSWORD for the bootstrap command"
    });
  }
});

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return {
    ...parsed.data,
    AUTH_LOGIN_ATTEMPT_LIMIT: parsed.data.AUTH_LOGIN_ATTEMPT_LIMIT
      ?? (parsed.data.NODE_ENV === "production" ? 10 : 100)
  };
}
