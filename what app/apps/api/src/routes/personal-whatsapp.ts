import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { requireCsrf, requireTrustedOrigin, requireUser } from "../middleware/auth.js";
import { prisma } from "../db.js";
import type { AppConfig } from "../types.js";
import { PersonalWhatsAppManager } from "../services/personal-whatsapp-manager.js";
import { publishScannerAllocation } from "../services/scanner-allocation-events.js";
import { releaseUserScannerSlot, ScannerLimitError } from "../services/scanner-capacity.js";

const consentSchema = z.object({
  consentGranted: z.literal(true),
  messageHistoryConsentGranted: z.literal(true)
});
const accountIdSchema = z.string().uuid();

export function createPersonalWhatsAppRouter(config: AppConfig, manager: PersonalWhatsAppManager) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  const attemptLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 3,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many QR attempts. Try again later." } }
  });

  router.post("/attempt", requireUser, trustedOrigin, requireCsrf, attemptLimit, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!config.enableUnofficialWhatsApp) {
      response.status(404).json({ error: { code: "FEATURE_DISABLED", message: "Experimental personal linking is disabled." } });
      return;
    }
    if (!config.tokenEncryptionKey) {
      response.status(503).json({
        error: { code: "SESSION_ENCRYPTION_NOT_CONFIGURED", message: "Secure linked-device storage is not configured." }
      });
      return;
    }
    const parsed = consentSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: { code: "CONSENT_REQUIRED", message: "Confirm the experimental connection and available chat-history sync notices to continue." }
      });
      return;
    }

    try {
      const accountId = await manager.start(user.id);
      response.status(201).json({ accountId });
    } catch (error) {
      if (error instanceof ScannerLimitError) {
        response.status(409).json({
          error: { code: "SCANNER_LIMIT_REACHED", message: "No scanner slot is currently assigned to you. You are queued for the next available slot; contact your Admin if this is unexpected." }
        });
        return;
      }
      throw error;
    }
  });

  router.get("/:accountId/events", requireUser, async (request, response) => {
    const userId = request.auth?.user.id;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    if (!userId || !accountId.success) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connection was not found." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: accountId.data,
        ownerUserId: userId,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL"
      },
      select: { id: true, status: true }
    });
    if (!account || !manager.getState(account.id)) {
      response.status(404).json({ error: { code: "CONNECTION_NOT_FOUND", message: "The QR connection is no longer active." } });
      return;
    }

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();
    const unsubscribe = manager.subscribe(account.id, (state) => {
      response.write(`data: ${JSON.stringify(state)}\n\n`);
    });
    const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), 20_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  router.delete("/:accountId/attempt", requireUser, trustedOrigin, requireCsrf, async (request, response) => {
    const userId = request.auth?.user.id;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    if (!userId || !accountId.success) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connection was not found." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: accountId.data,
        ownerUserId: userId,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: { not: "CONNECTED" }
      },
      select: { id: true, status: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "CONNECTION_NOT_FOUND", message: "The pending QR connection was not found." } });
      return;
    }

    await manager.cancel(account.id);
    if (["CONNECTING", "CONNECTED", "SESSION_EXPIRED", "ERROR"].includes(account.status)) {
      const allocation = await prisma.$transaction((transaction) =>
        releaseUserScannerSlot(transaction, userId, userId, "account_disconnected", account.id)
      );
      if (allocation.released) {
        publishScannerAllocation(userId, {
          action: "released",
          scannerLimit: allocation.scannerLimit,
          message: "Your cancelled WhatsApp connection released one scanner slot."
        });
      }
      for (const reassignedUserId of allocation.reassignedUserIds) {
        publishScannerAllocation(reassignedUserId, {
          action: "assigned",
          scannerLimit: 1,
          message: "A scanner slot is now available in your workspace."
        });
      }
    }
    response.json({ status: "DISCONNECTED" });
  });

  return router;
}
