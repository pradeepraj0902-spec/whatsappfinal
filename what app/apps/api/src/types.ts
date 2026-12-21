export interface AppConfig {
  nodeEnv: "development" | "test" | "production";
  apiPort: number;
  authLoginAttemptLimit: number;
  webOrigin: string;
  databaseUrl: string;
  redisUrl: string;
  enableUnofficialWhatsApp: boolean;
  tokenEncryptionKey?: string;
  metaAppId?: string;
  metaAppSecret?: string;
  metaEmbeddedSignupConfigId?: string;
  metaGraphApiVersion: string;
  metaWebhookVerifyToken?: string;
}
