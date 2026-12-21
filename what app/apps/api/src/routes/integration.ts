import { Router } from "express";
import type { AppConfig } from "../types.js";

export function createIntegrationRouter(config: AppConfig) {
  const router = Router();
  const metaConfigured = Boolean(
    config.metaAppId &&
      config.metaAppSecret &&
      config.metaEmbeddedSignupConfigId &&
    config.metaWebhookVerifyToken &&
    config.tokenEncryptionKey
  );

  router.get("/status", (_request, response) => {
    response.json({
      provider: "meta-whatsapp-business-platform",
      configuration: metaConfigured ? "configured" : "not_configured",
      onboarding: metaConfigured ? "business-app-coexistence" : "not_configured",
      embeddedSignupConfigured: metaConfigured,
      personalQrEnabled: config.enableUnofficialWhatsApp && Boolean(config.tokenEncryptionKey),
      accountTypes: ["eligible-whatsapp-business-app"],
      capabilityNotes: [
        "The official Meta API does not support personal WhatsApp Linked Devices QR pairing.",
        "Experimental personal-account QR linking, when enabled, uses an unofficial WhatsApp Web library and may be blocked.",
        "Business App Coexistence is limited to eligible accounts and requires Meta partner setup.",
        "Coexistence history is limited to the provider-synchronized one-to-one history and is not complete account history.",
        "Group chats and several WhatsApp Business App features are not available through Coexistence."
      ]
    });
  });

  return router;
}
