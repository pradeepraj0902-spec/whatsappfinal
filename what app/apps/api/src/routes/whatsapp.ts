import { Router } from "express";
import { randomUUID } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import {
  createOpaqueToken,
  hashToken
} from "../auth/session.js";
import { prisma } from "../db.js";
import { requireCsrf, requireTrustedOrigin, requireUser } from "../middleware/auth.js";
import { MetaApiError, MetaWhatsappService } from "../services/meta-whatsapp.js";
import { assertScannerCapacity, ScannerLimitError } from "../services/scanner-capacity.js";
import { encryptToken } from "../services/token-encryption.js";
import type { AppConfig } from "../types.js";

const signupSchema = z.object({
  attemptToken: z.string().min(32).max(128),
  code: z.string().min(1).max(4096),
  messagingAccountId: z.string().regex(/^\d{1,64}$/),
  phoneNumberId: z.string().regex(/^\d{1,64}$/),
  event: z.literal("FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING"),
  consentGranted: z.literal(true)
});

const providerErrorMessage: Record<string, string> = {
  META_NOT_CONFIGURED: "WhatsApp Business onboarding is not configured on this server.",
  META_REQUEST_TIMEOUT: "Meta did not respond in time. Start a new connection attempt.",
  META_UNAVAILABLE: "Meta is temporarily unavailable. Start a new connection attempt.",
  META_ACCOUNT_NOT_ELIGIBLE_FOR_COEXISTENCE: "This phone number is not eligible for Business App Coexistence.",
  META_ASSETS_DO_NOT_MATCH: "Meta did not confirm that this phone number belongs to the selected account.",
  META_INVALID_TOKEN_RESPONSE: "Meta returned an invalid authorization response.",
  META_INVALID_SYNC_RESPONSE: "Meta accepted the account but returned an invalid synchronization response.",
  META_INVALID_RESPONSE: "Meta returned an unexpected response. Try again or contact support.",
  META_REQUEST_REJECTED: "Meta could not complete onboarding. Check the Meta app configuration and permissions."
};

function isUniqueConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export function createWhatsAppRouter(config: AppConfig, isWebhookQueueReady: () => Promise<boolean>) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  const signupLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 6,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many onboarding attempts. Try again later." } }
  });
  const provider = new MetaWhatsappService(config);

  router.get("/embedded-signup/config", requireUser, (_request, response) => {
    if (
      !config.metaAppId ||
      !config.metaEmbeddedSignupConfigId ||
      !config.metaAppSecret ||
      !config.metaWebhookVerifyToken ||
      !config.tokenEncryptionKey
    ) {
      response.status(503).json({
        error: { code: "META_NOT_CONFIGURED", message: "WhatsApp Business onboarding is not configured." }
      });
      return;
    }

    response.json({
      appId: config.metaAppId,
      configId: config.metaEmbeddedSignupConfigId,
      graphApiVersion: config.metaGraphApiVersion
    });
  });

  router.post("/embedded-signup/attempt", requireUser, trustedOrigin, requireCsrf, signupLimit, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!config.metaAppId || !config.metaEmbeddedSignupConfigId || !config.tokenEncryptionKey) {
      response.status(503).json({
        error: { code: "META_NOT_CONFIGURED", message: "WhatsApp Business onboarding is not configured." }
      });
      return;
    }
    if (!(await isWebhookQueueReady())) {
      response.status(503).json({
        error: { code: "WEBHOOK_PROCESSING_UNAVAILABLE", message: "Webhook processing is unavailable. Try connecting again shortly." }
      });
      return;
    }

    const token = createOpaqueToken();
    await prisma.signupAttempt.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000)
      }
    });
    response.status(201).json({ attemptToken: token });
  });

  router.post(
    "/embedded-signup/complete",
    requireUser,
    trustedOrigin,
    requireCsrf,
    signupLimit,
    async (request, response) => {
      const user = request.auth?.user;
      if (!user) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }
      const parsed = signupSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: {
            code: "INVALID_SIGNUP_RESULT",
            message: "Complete the official WhatsApp Business App onboarding and consent to share supported data."
          }
        });
        return;
      }
      if (!config.tokenEncryptionKey) {
        response.status(503).json({ error: { code: "TOKEN_ENCRYPTION_NOT_CONFIGURED", message: "Secure account storage is not configured." } });
        return;
      }

      const attempt = await prisma.signupAttempt.findFirst({
        where: {
          tokenHash: hashToken(parsed.data.attemptToken),
          userId: user.id,
          completedAt: null,
          expiresAt: { gt: new Date() }
        }
      });
      if (!attempt) {
        response.status(409).json({
          error: { code: "SIGNUP_ATTEMPT_EXPIRED", message: "This connection attempt expired. Start again." }
        });
        return;
      }
      const consumed = await prisma.signupAttempt.updateMany({
        where: { id: attempt.id, completedAt: null, expiresAt: { gt: new Date() } },
        data: { completedAt: new Date() }
      });
      if (consumed.count !== 1) {
        response.status(409).json({
          error: { code: "SIGNUP_ATTEMPT_USED", message: "This connection attempt was already used. Start again." }
        });
        return;
      }

      const existing = await prisma.whatsAppAccount.findUnique({
        where: { providerPhoneNumberId: parsed.data.phoneNumberId },
        select: { id: true, ownerUserId: true, status: true }
      });
      if (existing && existing.ownerUserId !== user.id) {
        response.status(409).json({
          error: { code: "ACCOUNT_ALREADY_CONNECTED", message: "This WhatsApp number is already connected to another application account." }
        });
        return;
      }
      if (existing?.status === "CONNECTED") {
        response.status(409).json({
          error: { code: "ACCOUNT_ALREADY_CONNECTED", message: "This WhatsApp number is already connected." }
        });
        return;
      }

      let verified;
      try {
        verified = await provider.exchangeAndValidateCoexistence(
          parsed.data.code,
          parsed.data.messagingAccountId,
          parsed.data.phoneNumberId
        );
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        const status = error.httpStatus >= 400 && error.httpStatus < 500 ? error.httpStatus : 502;
        response.status(status).json({
          error: {
            code: error.code,
            message: providerErrorMessage[error.code] ?? "Meta could not complete onboarding. Start a new attempt."
          }
        });
        return;
      }

      const whatsappAccountId = existing?.id ?? randomUUID();
      const encrypted = encryptToken(verified.accessToken, config.tokenEncryptionKey, whatsappAccountId);
      let account;
      try {
        account = await prisma.$transaction(async (transaction) => {
          await assertScannerCapacity(transaction, user.id, existing?.id);
          const accountData = {
            accountType: "BUSINESS_APP_COEXISTENCE" as const,
            status: "CONNECTED" as const,
            providerAccountId: verified.providerAccountId,
            providerPhoneNumberId: verified.providerPhoneNumberId,
            phoneNumber: verified.phoneNumber,
            profileName: verified.profileName,
            historyIsPartial: true,
            consentGrantedAt: new Date(),
            connectedAt: new Date(),
            disconnectedAt: null
          };
          const created = existing
            ? await transaction.whatsAppAccount.update({
                where: { id: existing.id },
                data: accountData,
                select: {
                  id: true,
                  status: true,
                  accountType: true,
                  phoneNumber: true,
                  profileName: true,
                  historyIsPartial: true
                }
              })
            : await transaction.whatsAppAccount.create({
            data: {
              id: whatsappAccountId,
              ownerUserId: user.id,
              ...accountData
            },
            select: {
              id: true,
              status: true,
              accountType: true,
              phoneNumber: true,
              profileName: true,
              historyIsPartial: true
            }
          });
          await transaction.whatsAppSession.upsert({
            where: { whatsappAccountId: created.id },
            create: {
              whatsappAccountId: created.id,
              encryptedAccessToken: encrypted.ciphertext,
              tokenNonce: encrypted.nonce,
              tokenAuthTag: encrypted.authTag,
              tokenExpiresAt: verified.tokenExpiresAt,
              scopes: []
            },
            update: {
              encryptedAccessToken: encrypted.ciphertext,
              tokenNonce: encrypted.nonce,
              tokenAuthTag: encrypted.authTag,
              tokenExpiresAt: verified.tokenExpiresAt,
              scopes: []
            }
          });
          await transaction.auditLog.create({
            data: {
              userId: user.id,
              action: "whatsapp.account_connected",
              targetType: "WhatsAppAccount",
              targetId: created.id,
              metadata: { accountType: "BUSINESS_APP_COEXISTENCE" }
            }
          });
          return created;
        });
      } catch (error) {
        if (error instanceof ScannerLimitError) {
          response.status(409).json({
            error: { code: "SCANNER_LIMIT_REACHED", message: "No scanner slot is currently assigned to you. You are queued for the next available slot; contact your Admin if this is unexpected." }
          });
          return;
        }
        if (isUniqueConflict(error)) {
          response.status(409).json({
            error: { code: "ACCOUNT_ALREADY_CONNECTED", message: "This WhatsApp number is already connected." }
          });
          return;
        }
        throw error;
      }

      const syncResults: Array<{ kind: string; status: "RUNNING" | "FAILED" }> = [];
      for (const [kind, syncType] of [
        ["contacts", "smb_app_state_sync"],
        ["history", "history"]
      ] as const) {
        const log = await prisma.synchronizationLog.create({
          data: {
            whatsappAccountId: account.id,
            state: "QUEUED",
            kind,
            isPartial: true
          }
        });
        try {
          const requestId = await provider.requestHistorySync(
            verified.accessToken,
            verified.providerPhoneNumberId,
            syncType
          );
          await prisma.synchronizationLog.update({
            where: { id: log.id },
            data: { state: "RUNNING", providerRequestId: requestId }
          });
          syncResults.push({ kind, status: "RUNNING" });
        } catch (error) {
          if (!(error instanceof MetaApiError)) throw error;
          await prisma.synchronizationLog.update({
            where: { id: log.id },
            data: { state: "FAILED", errorCode: error.code, completedAt: new Date() }
          });
          syncResults.push({ kind, status: "FAILED" });
        }
      }

      response.status(201).json({
        account,
        synchronization: syncResults,
        historyNotice: "History is incomplete until Meta reports synchronization completion."
      });
    }
  );

  return router;
}
