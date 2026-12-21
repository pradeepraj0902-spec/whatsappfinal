import { Router } from "express";
import { z } from "zod";
import { hashPassword } from "../auth/password.js";
import { prisma } from "../db.js";
import { requireAuth, requireCsrf, requireRole, requireTrustedOrigin } from "../middleware/auth.js";
import { publishScannerAllocation } from "../services/scanner-allocation-events.js";
import { allocatePendingUserScannerSlots, canReserveScannerSlots } from "../services/scanner-capacity.js";
import type { AppConfig } from "../types.js";

const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const createAdminSchema = z.object({
  email: emailSchema,
  password: z.string().min(12).max(128),
  scannerLimit: z.number().int().min(0).max(100_000)
});
const updateAdminSchema = z.object({
  scannerLimit: z.number().int().min(0).max(100_000).optional(),
  isActive: z.boolean().optional()
}).refine((value) => value.scannerLimit !== undefined || value.isActive !== undefined);
const scannerLimitSchema = z.object({ scannerLimit: z.number().int().min(0).max(100_000) });
const scannerCapacitySchema = z.object({ scannerCapacity: z.number().int().min(0).max(1_000_000) });
const scannerCapacityRequestReviewSchema = z.object({ action: z.enum(["APPROVE", "REJECT"]) });
const resetPasswordSchema = z.object({ password: z.string().min(12).max(128) });
const accountListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().trim().min(1).max(128).optional(),
  adminId: z.string().trim().min(1).max(128).optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional()
});

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export function createSuperAdminRouter(config: AppConfig) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  router.use(requireAuth, requireRole("SUPER_ADMIN"));

  router.get("/dashboard", async (_request, response) => {
    const [admins, users, totalAccounts, connectedAccounts, messagesSent, messagesReceived, systemCapacity, assignedCapacity] =
      await Promise.all([
        prisma.user.count({ where: { role: "ADMIN" } }),
        prisma.user.count({ where: { role: "USER" } }),
        prisma.whatsAppAccount.count(),
        prisma.whatsAppAccount.count({ where: { status: "CONNECTED" } }),
        prisma.message.count({ where: { direction: "OUTBOUND" } }),
        prisma.message.count({ where: { direction: "INBOUND" } }),
        prisma.systemScannerCapacity.findUnique({ where: { id: "global" }, select: { totalSlots: true } }),
        prisma.user.aggregate({ where: { role: "ADMIN" }, _sum: { scannerLimit: true } })
      ]);
    const nonActiveAccounts = totalAccounts - connectedAccounts;
    const allocatedScanners = assignedCapacity._sum.scannerLimit ?? 0;
    const scannerCapacity = systemCapacity?.totalSlots ?? 0;
    response.json({
      admins,
      users,
      totalAccounts,
      connectedAccounts,
      activeAccounts: connectedAccounts,
      nonActiveAccounts,
      disconnectedAccounts: nonActiveAccounts,
      messagesSent,
      messagesReceived,
      scannerCapacity,
      allocatedScanners,
      availableScanners: Math.max(0, scannerCapacity - allocatedScanners)
    });
  });

  router.patch("/scanner-capacity", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = scannerCapacitySchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_SCANNER_CAPACITY", message: "Enter a valid system scanner capacity." } });
      return;
    }

    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "SystemScannerCapacity" WHERE "id" = 'global' FOR UPDATE`;
      const allocated = await transaction.user.aggregate({
        where: { role: "ADMIN" },
        _sum: { scannerLimit: true }
      });
      const allocatedScanners = allocated._sum.scannerLimit ?? 0;
      if (parsed.data.scannerCapacity < allocatedScanners) {
        return { error: "CAPACITY_BELOW_ALLOCATION" as const, allocatedScanners };
      }

      const updated = await transaction.systemScannerCapacity.update({
        where: { id: "global" },
        data: { totalSlots: parsed.data.scannerCapacity }
      });
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: "system.scanner_capacity_changed",
          targetType: "SystemScannerCapacity",
          targetId: "global",
          metadata: { totalSlots: updated.totalSlots }
        }
      });
      return { capacity: updated.totalSlots, allocatedScanners };
    });

    if ("error" in result) {
      response.status(409).json({
        error: {
          code: result.error,
          message: "System capacity cannot be lower than the scanner limits already assigned to Admins."
        }
      });
      return;
    }
    response.json({
      scannerCapacity: result.capacity,
      allocatedScanners: result.allocatedScanners,
      availableScanners: result.capacity - result.allocatedScanners
    });
  });

  router.get("/scanner-capacity-requests", async (_request, response) => {
    const requests = await prisma.scannerCapacityRequest.findMany({
      where: { status: "PENDING" },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        requestedCapacity: true,
        createdAt: true,
        admin: { select: { id: true, email: true, scannerLimit: true, scannerCapacity: true } }
      }
    });
    response.json({ requests });
  });

  router.patch("/scanner-capacity-requests/:requestId", trustedOrigin, requireCsrf, async (request, response) => {
    const requestId = z.string().trim().min(1).max(128).safeParse(request.params.requestId);
    const parsed = scannerCapacityRequestReviewSchema.safeParse(request.body);
    if (!requestId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_CAPACITY_REQUEST_REVIEW", message: "Choose whether to approve or reject this scanner capacity request." } });
      return;
    }

    const reviewerId = request.auth!.user.id;
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "SystemScannerCapacity" WHERE "id" = 'global' FOR UPDATE`;
      const capacityRequest = await transaction.scannerCapacityRequest.findUnique({
        where: { id: requestId.data },
        select: { id: true, adminId: true, requestedCapacity: true, status: true }
      });
      if (!capacityRequest || capacityRequest.status !== "PENDING") return { error: "REQUEST_NOT_PENDING" as const };

      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${capacityRequest.adminId} FOR UPDATE`;
      await transaction.$queryRaw`SELECT "id" FROM "ScannerCapacityRequest" WHERE "id" = ${requestId.data} FOR UPDATE`;
      const currentRequest = await transaction.scannerCapacityRequest.findUnique({
        where: { id: requestId.data },
        select: { id: true, adminId: true, requestedCapacity: true, status: true }
      });
      if (!currentRequest || currentRequest.status !== "PENDING") return { error: "REQUEST_NOT_PENDING" as const };
      const admin = await transaction.user.findFirst({
        where: { id: currentRequest.adminId, role: "ADMIN" },
        select: { id: true, scannerLimit: true }
      });
      if (!admin) return { error: "ADMIN_NOT_FOUND" as const };

      let assignedUserIds: string[] = [];
      if (parsed.data.action === "APPROVE") {
        const [systemCapacity, userAllocation, allAdminAllocation] = await Promise.all([
          transaction.systemScannerCapacity.findUnique({
            where: { id: "global" },
            select: { totalSlots: true }
          }),
          transaction.user.aggregate({
            where: { adminId: admin.id, role: "USER" },
            _sum: { scannerLimit: true }
          }),
          transaction.user.aggregate({
            where: { role: "ADMIN" },
            _sum: { scannerLimit: true }
          })
        ]);
        const allocatedToUsers = userAllocation._sum.scannerLimit ?? 0;
        if (currentRequest.requestedCapacity < allocatedToUsers) {
          return { error: "REQUEST_BELOW_USER_ALLOCATIONS" as const };
        }
        const totalAssigned = allAdminAllocation._sum.scannerLimit ?? 0;
        const otherAdminScanners = totalAssigned - admin.scannerLimit;
        const systemCapacitySlots = systemCapacity?.totalSlots ?? 0;
        const availableForRequest = systemCapacitySlots - otherAdminScanners;
        if (!canReserveScannerSlots(systemCapacitySlots, otherAdminScanners, currentRequest.requestedCapacity)) {
          return {
            error: "SYSTEM_CAPACITY_INSUFFICIENT" as const,
            additionalSystemSlotsRequired: currentRequest.requestedCapacity - availableForRequest
          };
        }

        await transaction.user.update({
          where: { id: admin.id },
          data: {
            scannerLimit: currentRequest.requestedCapacity,
            scannerCapacity: currentRequest.requestedCapacity
          }
        });
        assignedUserIds = await allocatePendingUserScannerSlots(transaction, admin.id, reviewerId, "capacity_increased");
      }

      const reviewed = await transaction.scannerCapacityRequest.update({
        where: { id: currentRequest.id },
        data: {
          status: parsed.data.action === "APPROVE" ? "APPROVED" : "REJECTED",
          reviewedById: reviewerId,
          reviewedAt: new Date()
        }
      });
      await transaction.auditLog.create({
        data: {
          userId: reviewerId,
          action: parsed.data.action === "APPROVE"
            ? "admin.scanner_capacity_request_approved"
            : "admin.scanner_capacity_request_rejected",
          targetType: "ScannerCapacityRequest",
          targetId: reviewed.id,
          metadata: {
            adminId: admin.id,
            requestedCapacity: currentRequest.requestedCapacity
          }
        }
      });
      return { request: reviewed, adminId: admin.id, assignedUserIds };
    });

    if ("error" in result) {
      const status = result.error === "REQUEST_NOT_PENDING" || result.error === "ADMIN_NOT_FOUND" ? 404 : 409;
      const message = result.error === "REQUEST_NOT_PENDING"
        ? "This scanner capacity request is no longer pending."
        : result.error === "ADMIN_NOT_FOUND"
          ? "The Admin account for this request was not found."
          : result.error === "SYSTEM_CAPACITY_INSUFFICIENT"
          ? `Increase system scanner capacity by at least ${result.additionalSystemSlotsRequired} slots, then approve this request.`
            : "The requested capacity cannot be lower than the scanner slots already assigned to this Admin's Users.";
      response.status(status).json({ error: { code: result.error, message } });
      return;
    }

    for (const assignedUserId of result.assignedUserIds) {
      publishScannerAllocation(assignedUserId, {
        action: "assigned",
        scannerLimit: 1,
        message: "A scanner slot is now available in your workspace."
      });
    }
    response.json({ request: result.request, adminId: result.adminId });
  });

  router.get("/companies", async (_request, response) => {
    const admins = await prisma.user.findMany({
      where: { role: "ADMIN" },
      orderBy: { createdAt: "desc" },
      select: { id: true, email: true, isActive: true, scannerLimit: true, scannerCapacity: true, createdAt: true }
    });
    const adminIds = admins.map((admin) => admin.id);
    const users = adminIds.length
      ? await prisma.user.findMany({
          where: { role: "USER", adminId: { in: adminIds } },
          select: { id: true, adminId: true, scannerLimit: true }
        })
      : [];
    const usersById = new Map(users.map((user) => [user.id, user]));
    const companyTotals = new Map(adminIds.map((adminId) => [
      adminId,
      { totalUsers: 0, allocatedScanners: 0, totalAccounts: 0, activeAccounts: 0 }
    ]));

    for (const user of users) {
      if (!user.adminId) continue;
      const totals = companyTotals.get(user.adminId);
      if (!totals) continue;
      totals.totalUsers += 1;
      totals.allocatedScanners += user.scannerLimit;
    }

    if (users.length) {
      const accountGroups = await prisma.whatsAppAccount.groupBy({
        by: ["ownerUserId", "status"],
        where: { ownerUserId: { in: users.map((user) => user.id) } },
        _count: { _all: true }
      });
      for (const group of accountGroups) {
        const owner = usersById.get(group.ownerUserId);
        const totals = owner?.adminId ? companyTotals.get(owner.adminId) : undefined;
        if (!totals) continue;
        totals.totalAccounts += group._count._all;
        if (group.status === "CONNECTED") totals.activeAccounts += group._count._all;
      }
    }

    response.json({
      companies: admins.map((admin) => {
        const totals = companyTotals.get(admin.id)!;
        return {
          ...admin,
          ...totals,
          nonActiveAccounts: totals.totalAccounts - totals.activeAccounts
        };
      })
    });
  });

  router.get("/accounts", async (request, response) => {
    const parsed = accountListSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_ACCOUNT_FILTER", message: "Enter a valid account filter." } });
      return;
    }

    const search = parsed.data.q || undefined;
    const accounts = await prisma.whatsAppAccount.findMany({
      where: {
        ...(parsed.data.status === "ACTIVE" ? { status: "CONNECTED" as const } : {}),
        ...(parsed.data.status === "INACTIVE" ? { status: { not: "CONNECTED" as const } } : {}),
        ...(search ? {
          OR: [
            { phoneNumber: { contains: search, mode: "insensitive" as const } },
            { profileName: { contains: search, mode: "insensitive" as const } },
            { owner: { is: { email: { contains: search, mode: "insensitive" as const } } } },
            { owner: { is: { admin: { is: { email: { contains: search, mode: "insensitive" as const } } } } } }
          ]
        } : {}),
        owner: {
          is: {
            role: "USER",
            ...(parsed.data.adminId ? { adminId: parsed.data.adminId } : {})
          }
        }
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: parsed.data.limit + 1,
      ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        accountType: true,
        status: true,
        phoneNumber: true,
        profileName: true,
        createdAt: true,
        connectedAt: true,
        disconnectedAt: true,
        owner: {
          select: {
            id: true,
            email: true,
            admin: { select: { id: true, email: true } }
          }
        }
      }
    });
    const hasMore = accounts.length > parsed.data.limit;
    const page = hasMore ? accounts.slice(0, parsed.data.limit) : accounts;
    response.json({
      accounts: page,
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null
    });
  });

  router.get("/admins", async (_request, response) => {
    const admins = await prisma.user.findMany({
      where: { role: "ADMIN" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        isActive: true,
        scannerLimit: true,
        createdAt: true
      }
    });
    const result = await Promise.all(admins.map(async (admin) => {
      const allocatedScanners = await prisma.user.aggregate({
        where: { adminId: admin.id, role: "USER" },
        _sum: { scannerLimit: true }
      });
      return {
        ...admin,
        allocatedScanners: allocatedScanners._sum.scannerLimit ?? 0
      };
    }));
    response.json({ admins: result });
  });

  router.post("/admins", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = createAdminSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_ADMIN", message: "Enter a valid email, password, and scanner limit." } });
      return;
    }

    try {
      const admin = await prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT "id" FROM "SystemScannerCapacity" WHERE "id" = 'global' FOR UPDATE`;
        const capacity = await transaction.systemScannerCapacity.findUnique({
          where: { id: "global" },
          select: { totalSlots: true }
        });
        const assigned = await transaction.user.aggregate({
          where: { role: "ADMIN" },
          _sum: { scannerLimit: true }
        });
        const available = Math.max(0, (capacity?.totalSlots ?? 0) - (assigned._sum.scannerLimit ?? 0));
        if (parsed.data.scannerLimit > available) return { error: "SYSTEM_CAPACITY_EXCEEDED" as const };

        const created = await transaction.user.create({
          data: {
            email: parsed.data.email,
            passwordHash: await hashPassword(parsed.data.password),
            role: "ADMIN",
            scannerLimit: parsed.data.scannerLimit
          },
          select: { id: true, email: true, role: true, isActive: true, scannerLimit: true, createdAt: true }
        });
        await transaction.auditLog.create({
          data: {
            userId: request.auth!.user.id,
            action: "admin.created",
            targetType: "User",
            targetId: created.id,
            metadata: { scannerLimit: created.scannerLimit }
          }
        });
        return { admin: created };
      });
      if ("error" in admin) {
        response.status(409).json({
          error: {
            code: admin.error,
            message: "The Admin scanner limit exceeds the system capacity currently available."
          }
        });
        return;
      }
      response.status(201).json(admin);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "EMAIL_IN_USE", message: "An account with that email already exists." } });
        return;
      }
      throw error;
    }
  });

  router.put("/admins/:adminId/scanner-limit", trustedOrigin, requireCsrf, async (request, response) => {
    const adminId = z.string().trim().min(1).max(128).safeParse(request.params.adminId);
    const parsed = scannerLimitSchema.safeParse(request.body);
    if (!adminId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_SCANNER_LIMIT", message: "Enter a valid scanner limit." } });
      return;
    }

    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "SystemScannerCapacity" WHERE "id" = 'global' FOR UPDATE`;
      const systemCapacity = await transaction.systemScannerCapacity.findUnique({
        where: { id: "global" },
        select: { totalSlots: true }
      });
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId.data} FOR UPDATE`;
      const admin = await transaction.user.findFirst({
        where: { id: adminId.data, role: "ADMIN" },
        select: { id: true, scannerCapacity: true, scannerLimit: true }
      });
      if (!admin) return { error: "NOT_FOUND" as const };
      const allocated = await transaction.user.aggregate({
        where: { adminId: admin.id, role: "USER" },
        _sum: { scannerLimit: true }
      });
      const allocatedScanners = allocated._sum.scannerLimit ?? 0;
      if (parsed.data.scannerLimit < allocatedScanners) return { error: "LIMIT_BELOW_ALLOCATION" as const };
      const allAdmins = await transaction.user.aggregate({
        where: { role: "ADMIN" },
        _sum: { scannerLimit: true }
      });
      const totalAssigned = allAdmins._sum.scannerLimit ?? 0;
      if (totalAssigned - admin.scannerLimit + parsed.data.scannerLimit > (systemCapacity?.totalSlots ?? 0)) {
        return { error: "SYSTEM_CAPACITY_EXCEEDED" as const };
      }

      const updated = await transaction.user.update({
        where: { id: admin.id },
        data: {
          scannerLimit: parsed.data.scannerLimit,
          scannerCapacity: Math.min(admin.scannerCapacity, parsed.data.scannerLimit)
        },
        select: { id: true, email: true, scannerLimit: true }
      });
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: "admin.scanner_limit_changed",
          targetType: "User",
          targetId: admin.id,
          metadata: { scannerLimit: parsed.data.scannerLimit }
        }
      });
      return { admin: updated, allocatedScanners };
    });

    if ("error" in result) {
      if (result.error === "NOT_FOUND") {
        response.status(404).json({ error: { code: "ADMIN_NOT_FOUND", message: "The Admin account was not found." } });
        return;
      }
      const code = result.error;
      response.status(409).json({
        error: {
          code,
          message: code === "SYSTEM_CAPACITY_EXCEEDED"
            ? "The Admin scanner limit exceeds the system capacity currently available."
            : "The scanner limit cannot be lower than the slots already assigned to Users."
        }
      });
      return;
    }
    response.json(result);
  });

  router.patch("/admins/:adminId", trustedOrigin, requireCsrf, async (request, response) => {
    const adminId = z.string().trim().min(1).max(128).safeParse(request.params.adminId);
    const parsed = updateAdminSchema.safeParse(request.body);
    if (!adminId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_ADMIN_UPDATE", message: "Enter a valid Admin update." } });
      return;
    }

    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "SystemScannerCapacity" WHERE "id" = 'global' FOR UPDATE`;
      const systemCapacity = await transaction.systemScannerCapacity.findUnique({
        where: { id: "global" },
        select: { totalSlots: true }
      });
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId.data} FOR UPDATE`;
      const admin = await transaction.user.findFirst({
        where: { id: adminId.data, role: "ADMIN" },
        select: { id: true, scannerCapacity: true, scannerLimit: true }
      });
      if (!admin) return { error: "NOT_FOUND" as const };

      if (parsed.data.scannerLimit !== undefined) {
        const allocated = await transaction.user.aggregate({
          where: { adminId: admin.id, role: "USER" },
          _sum: { scannerLimit: true }
        });
        if (parsed.data.scannerLimit < (allocated._sum.scannerLimit ?? 0)) {
          return { error: "LIMIT_BELOW_ALLOCATION" as const };
        }
        const allAdmins = await transaction.user.aggregate({
          where: { role: "ADMIN" },
          _sum: { scannerLimit: true }
        });
        if ((allAdmins._sum.scannerLimit ?? 0) - admin.scannerLimit + parsed.data.scannerLimit > (systemCapacity?.totalSlots ?? 0)) {
          return { error: "SYSTEM_CAPACITY_EXCEEDED" as const };
        }
      }

      const updated = await transaction.user.update({
        where: { id: admin.id },
        data: {
          ...parsed.data,
          ...(parsed.data.scannerLimit !== undefined
            ? { scannerCapacity: Math.min(admin.scannerCapacity, parsed.data.scannerLimit) }
            : {})
        },
        select: { id: true, email: true, isActive: true, scannerLimit: true }
      });
      if (parsed.data.isActive === false) {
        await transaction.applicationSession.deleteMany({ where: { userId: admin.id } });
      }
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: parsed.data.isActive === undefined ? "admin.scanner_limit_changed" : "admin.status_changed",
          targetType: "User",
          targetId: admin.id,
          metadata: parsed.data
        }
      });
      return { admin: updated };
    });

    if ("error" in result) {
      const notFound = result.error === "NOT_FOUND";
      const exceedsSystemCapacity = result.error === "SYSTEM_CAPACITY_EXCEEDED";
      response.status(notFound ? 404 : 409).json({
        error: {
          code: notFound ? "ADMIN_NOT_FOUND" : result.error,
          message: notFound
            ? "The Admin account was not found."
            : exceedsSystemCapacity
              ? "The Admin scanner limit exceeds the system capacity currently available."
              : "The scanner limit cannot be lower than the slots already assigned to Users."
        }
      });
      return;
    }
    response.json(result);
  });

  router.post("/admins/:adminId/reset-password", trustedOrigin, requireCsrf, async (request, response) => {
    const adminId = z.string().trim().min(1).max(128).safeParse(request.params.adminId);
    const parsed = resetPasswordSchema.safeParse(request.body);
    if (!adminId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PASSWORD_RESET", message: "Enter a new password with 12–128 characters." } });
      return;
    }

    const reset = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId.data} FOR UPDATE`;
      const target = await transaction.user.findFirst({
        where: { id: adminId.data, role: "ADMIN" },
        select: { id: true }
      });
      if (!target) return false;

      await transaction.user.update({
        where: { id: target.id },
        data: { passwordHash: await hashPassword(parsed.data.password) }
      });
      await transaction.applicationSession.deleteMany({ where: { userId: target.id } });
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: "admin.password_reset",
          targetType: "User",
          targetId: target.id
        }
      });
      return true;
    });

    if (!reset) {
      response.status(404).json({ error: { code: "ADMIN_NOT_FOUND", message: "The Admin account was not found." } });
      return;
    }
    response.status(204).end();
  });

  return router;
}
