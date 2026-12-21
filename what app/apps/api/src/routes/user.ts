import { Router } from "express";
import { prisma } from "../db.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { subscribeScannerAllocation } from "../services/scanner-allocation-events.js";

export function createUserRouter() {
  const router = Router();
  router.use(requireAuth, requireRole("USER"));

  router.get("/templates", async (request, response) => {
    const user = await prisma.user.findUnique({
      where: { id: request.auth!.user.id },
      select: { adminId: true }
    });
    const templates = user?.adminId
      ? await prisma.quickReplyTemplate.findMany({
          where: {
            adminId: user.adminId,
            admin: { is: { role: "ADMIN", isActive: true } }
          },
          orderBy: { updatedAt: "desc" },
          select: { id: true, name: true, body: true, updatedAt: true }
        })
      : [];
    response.json({ templates });
  });

  router.get("/dashboard", async (request, response) => {
    const userId = request.auth!.user.id;
    const [user, totalAccounts, usedScanners, connectedAccounts, totalChats, messagesSent, messagesReceived] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId }, select: { scannerLimit: true } }),
      prisma.whatsAppAccount.count({ where: { ownerUserId: userId } }),
      prisma.whatsAppAccount.count({
        where: {
          ownerUserId: userId,
          status: { in: ["CONNECTING", "CONNECTED", "SESSION_EXPIRED", "ERROR"] }
        }
      }),
      prisma.whatsAppAccount.count({ where: { ownerUserId: userId, status: "CONNECTED" } }),
      prisma.conversation.count({ where: { whatsappAccount: { ownerUserId: userId } } }),
      prisma.message.count({ where: { direction: "OUTBOUND", whatsappAccount: { ownerUserId: userId } } }),
      prisma.message.count({ where: { direction: "INBOUND", whatsappAccount: { ownerUserId: userId } } })
    ]);
    response.json({
      scannerLimit: user?.scannerLimit ?? 0,
      totalAccounts,
      usedScanners,
      connectedAccounts,
      disconnectedAccounts: totalAccounts - connectedAccounts,
      totalChats,
      messagesSent,
      messagesReceived,
      availableScanners: Math.max(0, (user?.scannerLimit ?? 0) - usedScanners)
    });
  });

  router.get("/scanner-events", (request, response) => {
    const userId = request.auth!.user.id;
    response.status(200).set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    response.flushHeaders();
    response.write("retry: 3000\n\n");

    const unsubscribe = subscribeScannerAllocation(userId, response);
    const heartbeat = setInterval(() => {
      if (!response.writableEnded) response.write(": heartbeat\n\n");
    }, 25_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  return router;
}
