import { Router } from "express";
import { z } from "zod";
import { hashPassword } from "../auth/password.js";
import { prisma } from "../db.js";
import { requireAuth, requireCsrf, requireRole, requireTrustedOrigin } from "../middleware/auth.js";
import { publishScannerAllocation } from "../services/scanner-allocation-events.js";
import {
  allocatePendingUserScannerSlots,
  canReserveScannerSlots,
  getAvailableScannerSlots,
  releaseUserScannerSlot,
  reserveInitialUserScannerSlot
} from "../services/scanner-capacity.js";
import {
  createHtmlTemplateSchema,
  listHtmlTemplatesSchema,
  sanitizeHtmlTemplate,
  updateHtmlTemplateSchema
} from "../services/html-templates.js";
import type { AppConfig } from "../types.js";

const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const optionalPhoneSchema = z.preprocess(
  (value) => value === "" || value === null ? undefined : value,
  z.string().trim().regex(/^\+?[1-9]\d{6,14}$/).optional()
);
const createUserSchema = z.object({
  displayName: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: z.string().min(12).max(128),
  phoneNumber: optionalPhoneSchema
});
const scannerCapacitySchema = z.object({
  scannerCapacity: z.number().int().min(0).max(100_000)
});
const resetPasswordSchema = z.object({ password: z.string().min(12).max(128) });
const updateUserSchema = z.object({ isActive: z.boolean() });
const accountListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().trim().min(1).max(128).optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional()
});
const createTemplateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  body: z.string().trim().min(1).max(4096)
});
const updateTemplateSchema = createTemplateSchema.partial().refine((value) => value.name !== undefined || value.body !== undefined);

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export function createAdminRouter(config: AppConfig) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  router.use(requireAuth, requireRole("ADMIN"));

  router.get("/dashboard", async (request, response) => {
    const adminId = request.auth!.user.id;
    const [admin, users, scannerCapacityRequest] = await Promise.all([
      prisma.user.findUnique({
        where: { id: adminId },
        select: { scannerLimit: true, scannerCapacity: true }
      }),
      prisma.user.findMany({
        where: { adminId, role: "USER" },
        select: { id: true, scannerLimit: true }
      }),
      prisma.scannerCapacityRequest.findFirst({
        where: { adminId },
        orderBy: { createdAt: "desc" },
        select: { requestedCapacity: true, status: true, createdAt: true, reviewedAt: true }
      })
    ]);
    const userIds = users.map((user) => user.id);
    const accountScope = { ownerUserId: { in: userIds } };
    const [totalAccounts, connectedAccounts, messagesSent, messagesReceived, pendingUsers] = await Promise.all([
      userIds.length ? prisma.whatsAppAccount.count({ where: accountScope }) : 0,
      userIds.length ? prisma.whatsAppAccount.count({ where: { ...accountScope, status: "CONNECTED" } }) : 0,
      userIds.length ? prisma.message.count({
        where: { direction: "OUTBOUND", whatsappAccount: { ownerUserId: { in: userIds } } }
      }) : 0,
      userIds.length ? prisma.message.count({
        where: { direction: "INBOUND", whatsappAccount: { ownerUserId: { in: userIds } } }
      }) : 0,
      prisma.user.count({ where: { adminId, role: "USER", isActive: true, scannerLimit: 0 } })
    ]);
    const nonActiveAccounts = totalAccounts - connectedAccounts;
    const assignedScanners = users.reduce((total, user) => total + user.scannerLimit, 0);
    response.json({
      totalUsers: users.length,
      pendingUsers,
      scannerLimit: admin?.scannerLimit ?? 0,
      scannerCapacity: admin?.scannerCapacity ?? 0,
      scannerCapacityRequest,
      assignedScanners,
      availableScanners: getAvailableScannerSlots(admin?.scannerCapacity ?? 0, assignedScanners),
      totalAccounts,
      connectedAccounts,
      activeAccounts: connectedAccounts,
      nonActiveAccounts,
      disconnectedAccounts: nonActiveAccounts,
      messagesSent,
      messagesReceived
    });
  });

  router.post("/scanner-capacity-requests", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = scannerCapacitySchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_SCANNER_CAPACITY", message: "Enter a valid scanner capacity." } });
      return;
    }

    const adminId = request.auth!.user.id;
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
      const admin = await transaction.user.findFirst({
        where: { id: adminId, role: "ADMIN", isActive: true },
        select: { id: true, scannerLimit: true }
      });
      if (!admin) return { error: "ADMIN_NOT_FOUND" as const };
      if (parsed.data.scannerCapacity <= admin.scannerLimit) return { error: "REQUEST_NOT_NEEDED" as const };

      const pendingRequest = await transaction.scannerCapacityRequest.findFirst({
        where: { adminId, status: "PENDING" },
        orderBy: { createdAt: "desc" },
        select: { id: true }
      });
      const capacityRequest = pendingRequest
        ? await transaction.scannerCapacityRequest.update({
            where: { id: pendingRequest.id },
            data: { requestedCapacity: parsed.data.scannerCapacity }
          })
        : await transaction.scannerCapacityRequest.create({
            data: { adminId, requestedCapacity: parsed.data.scannerCapacity }
          });
      await transaction.auditLog.create({
        data: {
          userId: adminId,
          action: pendingRequest ? "admin.scanner_capacity_request_updated" : "admin.scanner_capacity_requested",
          targetType: "ScannerCapacityRequest",
          targetId: capacityRequest.id,
          metadata: { requestedCapacity: capacityRequest.requestedCapacity }
        }
      });
      return { capacityRequest };
    });

    if ("error" in result) {
      const isMissingAdmin = result.error === "ADMIN_NOT_FOUND";
      response.status(isMissingAdmin ? 404 : 409).json({
        error: {
          code: result.error,
          message: isMissingAdmin
            ? "The Admin account was not found."
            : "Your requested capacity must be greater than your current Super Admin limit."
        }
      });
      return;
    }
    response.status(201).json({ request: result.capacityRequest });
  });

  router.patch("/scanner-capacity", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = scannerCapacitySchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_SCANNER_CAPACITY", message: "Enter a valid scanner capacity." } });
      return;
    }

    const adminId = request.auth!.user.id;
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
      const admin = await transaction.user.findFirst({
        where: { id: adminId, role: "ADMIN", isActive: true },
        select: { id: true, scannerLimit: true, scannerCapacity: true }
      });
      if (!admin) return { error: "ADMIN_NOT_FOUND" as const };
      if (parsed.data.scannerCapacity > admin.scannerLimit) return { error: "CAPACITY_EXCEEDS_ASSIGNED_LIMIT" as const };

      const allocated = await transaction.user.aggregate({
        where: { adminId, role: "USER" },
        _sum: { scannerLimit: true }
      });
      const allocatedScanners = allocated._sum.scannerLimit ?? 0;
      if (!canReserveScannerSlots(parsed.data.scannerCapacity, allocatedScanners, 0)) {
        return { error: "CAPACITY_BELOW_ALLOCATION" as const };
      }

      const updated = await transaction.user.update({
        where: { id: admin.id },
        data: { scannerCapacity: parsed.data.scannerCapacity },
        select: { id: true, scannerCapacity: true, scannerLimit: true }
      });
      await transaction.auditLog.create({
        data: {
          userId: adminId,
          action: "admin.scanner_capacity_changed",
          targetType: "User",
          targetId: admin.id,
          metadata: { scannerCapacity: parsed.data.scannerCapacity }
        }
      });
      const assignedUserIds = parsed.data.scannerCapacity > admin.scannerCapacity
        ? await allocatePendingUserScannerSlots(transaction, adminId, adminId, "capacity_increased")
        : [];
      return { admin: updated, allocatedScanners, assignedUserIds };
    });

    if ("error" in result) {
      const isMissingAdmin = result.error === "ADMIN_NOT_FOUND";
      const code = result.error;
      const message = isMissingAdmin
        ? "The Admin account was not found."
        : code === "CAPACITY_EXCEEDS_ASSIGNED_LIMIT"
          ? "Scanner capacity cannot exceed the maximum assigned by Super Admin."
          : "Scanner capacity cannot be lower than the amount already assigned to Users.";
      response.status(isMissingAdmin ? 404 : 409).json({ error: { code, message } });
      return;
    }
    for (const assignedUserId of result.assignedUserIds) {
      publishScannerAllocation(assignedUserId, {
        action: "assigned",
        scannerLimit: 1,
        message: "A scanner slot is now available in your workspace."
      });
    }
    response.json(result);
  });

  router.get("/users", async (request, response) => {
    const users = await prisma.user.findMany({
      where: { adminId: request.auth!.user.id, role: "USER" },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        displayName: true,
        phoneNumber: true,
        isActive: true,
        scannerLimit: true,
        createdAt: true,
        _count: { select: { whatsappAccounts: true } }
      }
    });
    response.json({
      users: users.map(({ _count, ...user }) => ({ ...user, assignedScanners: _count.whatsappAccounts }))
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
            { owner: { is: { displayName: { contains: search, mode: "insensitive" as const } } } }
          ]
        } : {}),
        owner: { is: { adminId: request.auth!.user.id, role: "USER" } }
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
            displayName: true,
            phoneNumber: true,
            isActive: true
          }
        }
      }
    });
    const hasMore = accounts.length > parsed.data.limit;
    const page = hasMore ? accounts.slice(0, parsed.data.limit) : accounts;
    response.json({ accounts: page, nextCursor: hasMore ? page.at(-1)?.id ?? null : null });
  });

  router.get("/audit-logs", async (request, response) => {
    const parsedLimit = z.coerce.number().int().min(1).max(100).default(50).safeParse(request.query.limit);
    if (!parsedLimit.success) {
      response.status(400).json({ error: { code: "INVALID_LOG_LIMIT", message: "Enter a valid log limit." } });
      return;
    }

    const companyUsers = await prisma.user.findMany({
      where: { adminId: request.auth!.user.id, role: "USER" },
      select: { id: true }
    });
    const logs = await prisma.auditLog.findMany({
      where: { userId: { in: [request.auth!.user.id, ...companyUsers.map((companyUser) => companyUser.id)] } },
      orderBy: { createdAt: "desc" },
      take: parsedLimit.data,
      select: {
        id: true,
        action: true,
        targetType: true,
        targetId: true,
        metadata: true,
        createdAt: true,
        user: { select: { email: true } }
      }
    });
    response.json({ logs });
  });

  router.get("/templates", async (request, response) => {
    const templates = await prisma.quickReplyTemplate.findMany({
      where: { adminId: request.auth!.user.id },
      orderBy: { updatedAt: "desc" },
      select: { id: true, name: true, body: true, createdAt: true, updatedAt: true }
    });
    response.json({ templates });
  });

  router.get("/html-templates", async (request, response) => {
    const parsed = listHtmlTemplatesSchema.safeParse(request.query);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_HTML_TEMPLATE_FILTER", message: "Enter a valid search, category, or status filter." } });
      return;
    }

    const { q, category, status } = parsed.data;
    const templates = await prisma.htmlTemplate.findMany({
      where: {
        adminId: request.auth!.user.id,
        ...(status === "ALL" ? {} : { status }),
        ...(category && category !== "ALL" ? { category } : {}),
        ...(q ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { description: { contains: q, mode: "insensitive" } },
            { tags: { has: q } }
          ]
        } : {})
      },
      orderBy: { updatedAt: "desc" },
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        tags: true,
        sourceFileName: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { id: true, email: true, displayName: true } }
      }
    });
    response.json({ templates });
  });

  router.post("/html-templates", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = createHtmlTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: {
          code: "INVALID_HTML_TEMPLATE",
          message: parsed.error.issues[0]?.message ?? "Enter valid HTML template details."
        }
      });
      return;
    }

    const htmlContent = sanitizeHtmlTemplate(parsed.data.htmlContent);
    if (!htmlContent.trim()) {
      response.status(400).json({
        error: { code: "UNSAFE_HTML_TEMPLATE", message: "No safe HTML remains after removing scripts, embeds, and unsupported markup." }
      });
      return;
    }

    try {
      const template = await prisma.$transaction(async (transaction) => {
        const created = await transaction.htmlTemplate.create({
          data: {
            ...parsed.data,
            htmlContent,
            description: parsed.data.description || null,
            sourceFileName: parsed.data.sourceFileName || null,
            adminId: request.auth!.user.id,
            createdById: request.auth!.user.id
          },
          select: {
            id: true,
            name: true,
            description: true,
            category: true,
            tags: true,
            htmlContent: true,
            sourceFileName: true,
            status: true,
            createdAt: true,
            updatedAt: true,
            createdBy: { select: { id: true, email: true, displayName: true } }
          }
        });
        await transaction.auditLog.create({
          data: {
            userId: request.auth!.user.id,
            action: "html_template.created",
            targetType: "HtmlTemplate",
            targetId: created.id
          }
        });
        return created;
      });
      response.status(201).json({ template });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "HTML_TEMPLATE_NAME_IN_USE", message: "An HTML template with that name already exists in this company." } });
        return;
      }
      throw error;
    }
  });

  router.get("/html-templates/:templateId/preview", async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    if (!templateId.success) {
      response.status(400).json({ error: { code: "INVALID_HTML_TEMPLATE_ID", message: "Enter a valid HTML template ID." } });
      return;
    }

    const template = await prisma.htmlTemplate.findFirst({
      where: { id: templateId.data, adminId: request.auth!.user.id },
      select: { htmlContent: true }
    });
    if (!template) {
      response.status(404).json({ error: { code: "HTML_TEMPLATE_NOT_FOUND", message: "The HTML template was not found in your company." } });
      return;
    }

    response.setHeader("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.type("html").send(sanitizeHtmlTemplate(template.htmlContent, true));
  });

  router.get("/html-templates/:templateId", async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    if (!templateId.success) {
      response.status(400).json({ error: { code: "INVALID_HTML_TEMPLATE_ID", message: "Enter a valid HTML template ID." } });
      return;
    }

    const template = await prisma.htmlTemplate.findFirst({
      where: { id: templateId.data, adminId: request.auth!.user.id },
      select: {
        id: true,
        name: true,
        description: true,
        category: true,
        tags: true,
        htmlContent: true,
        sourceFileName: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { id: true, email: true, displayName: true } }
      }
    });
    if (!template) {
      response.status(404).json({ error: { code: "HTML_TEMPLATE_NOT_FOUND", message: "The HTML template was not found in your company." } });
      return;
    }
    response.json({ template });
  });

  router.patch("/html-templates/:templateId", trustedOrigin, requireCsrf, async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    const parsed = updateHtmlTemplateSchema.safeParse(request.body);
    if (!templateId.success || !parsed.success) {
      response.status(400).json({
        error: {
          code: "INVALID_HTML_TEMPLATE_UPDATE",
          message: parsed.success ? "Enter a valid HTML template ID." : parsed.error.issues[0]?.message ?? "Enter a valid HTML template update."
        }
      });
      return;
    }

    const updateData = {
      ...parsed.data,
      ...(parsed.data.htmlContent !== undefined ? { htmlContent: sanitizeHtmlTemplate(parsed.data.htmlContent) } : {})
    };
    if (updateData.htmlContent !== undefined && !updateData.htmlContent.trim()) {
      response.status(400).json({
        error: { code: "UNSAFE_HTML_TEMPLATE", message: "No safe HTML remains after removing scripts, embeds, and unsupported markup." }
      });
      return;
    }

    try {
      const result = await prisma.$transaction(async (transaction) => {
        const existing = await transaction.htmlTemplate.findFirst({
          where: { id: templateId.data, adminId: request.auth!.user.id },
          select: { id: true }
        });
        if (!existing) return null;
        const template = await transaction.htmlTemplate.update({
          where: { id: existing.id },
          data: updateData,
          select: {
            id: true,
            name: true,
            description: true,
            category: true,
            tags: true,
            htmlContent: true,
            sourceFileName: true,
            status: true,
            createdAt: true,
            updatedAt: true,
            createdBy: { select: { id: true, email: true, displayName: true } }
          }
        });
        await transaction.auditLog.create({
          data: {
            userId: request.auth!.user.id,
            action: "html_template.updated",
            targetType: "HtmlTemplate",
            targetId: template.id
          }
        });
        return template;
      });
      if (!result) {
        response.status(404).json({ error: { code: "HTML_TEMPLATE_NOT_FOUND", message: "The HTML template was not found in your company." } });
        return;
      }
      response.json({ template: result });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "HTML_TEMPLATE_NAME_IN_USE", message: "An HTML template with that name already exists in this company." } });
        return;
      }
      throw error;
    }
  });

  router.delete("/html-templates/:templateId", trustedOrigin, requireCsrf, async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    if (!templateId.success) {
      response.status(400).json({ error: { code: "INVALID_HTML_TEMPLATE_ID", message: "Enter a valid HTML template ID." } });
      return;
    }

    const deleted = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.htmlTemplate.findFirst({
        where: { id: templateId.data, adminId: request.auth!.user.id },
        select: { id: true }
      });
      if (!existing) return false;
      await transaction.htmlTemplate.delete({ where: { id: existing.id } });
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: "html_template.deleted",
          targetType: "HtmlTemplate",
          targetId: existing.id
        }
      });
      return true;
    });
    if (!deleted) {
      response.status(404).json({ error: { code: "HTML_TEMPLATE_NOT_FOUND", message: "The HTML template was not found in your company." } });
      return;
    }
    response.status(204).end();
  });

  router.post("/templates", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = createTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_TEMPLATE", message: "Enter a template name and message up to 4096 characters." } });
      return;
    }

    try {
      const template = await prisma.$transaction(async (transaction) => {
        const created = await transaction.quickReplyTemplate.create({
          data: { adminId: request.auth!.user.id, ...parsed.data },
          select: { id: true, name: true, body: true, createdAt: true, updatedAt: true }
        });
        await transaction.auditLog.create({
          data: {
            userId: request.auth!.user.id,
            action: "quick_reply_template.created",
            targetType: "QuickReplyTemplate",
            targetId: created.id
          }
        });
        return created;
      });
      response.status(201).json({ template });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "TEMPLATE_NAME_IN_USE", message: "A template with that name already exists in this company." } });
        return;
      }
      throw error;
    }
  });

  router.patch("/templates/:templateId", trustedOrigin, requireCsrf, async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    const parsed = updateTemplateSchema.safeParse(request.body);
    if (!templateId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_TEMPLATE_UPDATE", message: "Enter a valid template update." } });
      return;
    }

    try {
      const result = await prisma.$transaction(async (transaction) => {
        const existing = await transaction.quickReplyTemplate.findFirst({
          where: { id: templateId.data, adminId: request.auth!.user.id },
          select: { id: true }
        });
        if (!existing) return null;
        const template = await transaction.quickReplyTemplate.update({
          where: { id: existing.id },
          data: parsed.data,
          select: { id: true, name: true, body: true, createdAt: true, updatedAt: true }
        });
        await transaction.auditLog.create({
          data: {
            userId: request.auth!.user.id,
            action: "quick_reply_template.updated",
            targetType: "QuickReplyTemplate",
            targetId: template.id
          }
        });
        return template;
      });
      if (!result) {
        response.status(404).json({ error: { code: "TEMPLATE_NOT_FOUND", message: "The template was not found in your company." } });
        return;
      }
      response.json({ template: result });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "TEMPLATE_NAME_IN_USE", message: "A template with that name already exists in this company." } });
        return;
      }
      throw error;
    }
  });

  router.delete("/templates/:templateId", trustedOrigin, requireCsrf, async (request, response) => {
    const templateId = z.string().trim().min(1).max(128).safeParse(request.params.templateId);
    if (!templateId.success) {
      response.status(400).json({ error: { code: "INVALID_TEMPLATE_ID", message: "Enter a valid template ID." } });
      return;
    }

    const deleted = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.quickReplyTemplate.findFirst({
        where: { id: templateId.data, adminId: request.auth!.user.id },
        select: { id: true }
      });
      if (!existing) return false;
      await transaction.quickReplyTemplate.delete({ where: { id: existing.id } });
      await transaction.auditLog.create({
        data: {
          userId: request.auth!.user.id,
          action: "quick_reply_template.deleted",
          targetType: "QuickReplyTemplate",
          targetId: existing.id
        }
      });
      return true;
    });
    if (!deleted) {
      response.status(404).json({ error: { code: "TEMPLATE_NOT_FOUND", message: "The template was not found in your company." } });
      return;
    }
    response.status(204).end();
  });

  router.post("/users", trustedOrigin, requireCsrf, async (request, response) => {
    const parsed = createUserSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({ error: { code: "INVALID_USER", message: "Enter a valid name, email, password, and optional phone number." } });
      return;
    }

    const adminId = request.auth!.user.id;
    try {
      const user = await prisma.$transaction(async (transaction) => {
        await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
        const admin = await transaction.user.findFirst({
          where: { id: adminId, role: "ADMIN", isActive: true },
          select: { scannerCapacity: true }
        });
        if (!admin) return { error: "ADMIN_NOT_FOUND" as const };
        const previouslyAssignedUserIds = await allocatePendingUserScannerSlots(
          transaction,
          adminId,
          adminId,
          "user_created"
        );
        const scannerLimit = await reserveInitialUserScannerSlot(transaction, adminId);

        const created = await transaction.user.create({
          data: {
            displayName: parsed.data.displayName,
            email: parsed.data.email,
            phoneNumber: parsed.data.phoneNumber,
            passwordHash: await hashPassword(parsed.data.password),
            role: "USER",
            adminId,
            scannerLimit
          },
            select: {
              id: true,
              email: true,
              displayName: true,
              phoneNumber: true,
              role: true,
              isActive: true,
              scannerLimit: true,
              createdAt: true
            }
        });
        await transaction.auditLog.create({
          data: {
            userId: adminId,
            action: "user.created",
            targetType: "User",
            targetId: created.id,
            metadata: { scannerLimit: created.scannerLimit }
          }
        });
        return { user: created, previouslyAssignedUserIds };
      });

      if ("error" in user) {
        response.status(404).json({
          error: {
            code: "ADMIN_NOT_FOUND",
            message: "The Admin account was not found."
          }
        });
        return;
      }
      for (const assignedUserId of user.previouslyAssignedUserIds) {
        publishScannerAllocation(assignedUserId, {
          action: "assigned",
          scannerLimit: 1,
          message: "A scanner slot is now available in your workspace."
        });
      }
      response.status(201).json({ user: user.user });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        response.status(409).json({ error: { code: "EMAIL_IN_USE", message: "An account with that email already exists." } });
        return;
      }
      throw error;
    }
  });

  router.patch("/users/:userId", trustedOrigin, requireCsrf, async (request, response) => {
    const userId = z.string().trim().min(1).max(128).safeParse(request.params.userId);
    const parsed = updateUserSchema.safeParse(request.body);
    if (!userId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_USER_UPDATE", message: "Enter a valid User update." } });
      return;
    }

    const adminId = request.auth!.user.id;
    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${adminId} FOR UPDATE`;
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId.data} FOR UPDATE`;
      const admin = await transaction.user.findUnique({ where: { id: adminId }, select: { scannerCapacity: true } });
      const user = await transaction.user.findFirst({
        where: { id: userId.data, adminId, role: "USER" },
        select: { id: true }
      });
      if (!admin || !user) return { error: "NOT_FOUND" as const };

      const updated = await transaction.user.update({
        where: { id: user.id },
        data: parsed.data,
        select: { id: true, email: true, isActive: true, scannerLimit: true }
      });
      if (parsed.data.isActive === false) {
        await transaction.applicationSession.deleteMany({ where: { userId: user.id } });
      }
      await transaction.auditLog.create({
        data: {
          userId: adminId,
          action: "user.status_changed",
          targetType: "User",
          targetId: user.id,
          metadata: parsed.data
        }
      });
      const assignedUserIds = parsed.data.isActive === true
        ? await allocatePendingUserScannerSlots(transaction, adminId, adminId, "user_activated")
        : [];
      return { user: updated, assignedUserIds };
    });

    if ("error" in result) {
      response.status(404).json({ error: { code: result.error, message: "The User account was not found." } });
      return;
    }
    for (const assignedUserId of result.assignedUserIds) {
      publishScannerAllocation(assignedUserId, {
        action: "assigned",
        scannerLimit: 1,
        message: "A scanner slot is now available in your workspace."
      });
    }
    response.json(result);
  });

  router.post("/users/:userId/revoke-scanner-slot", trustedOrigin, requireCsrf, async (request, response) => {
    const userId = z.string().trim().min(1).max(128).safeParse(request.params.userId);
    if (!userId.success) {
      response.status(400).json({ error: { code: "INVALID_USER_ID", message: "Enter a valid User ID." } });
      return;
    }

    const adminId = request.auth!.user.id;
    const result = await prisma.$transaction(async (transaction) => {
      const target = await transaction.user.findFirst({
        where: { id: userId.data, adminId, role: "USER" },
        select: { id: true }
      });
      if (!target) return { error: "NOT_FOUND" as const };
      return releaseUserScannerSlot(transaction, target.id, adminId, "admin_revoked");
    });

    if ("error" in result) {
      response.status(404).json({ error: { code: "USER_NOT_FOUND", message: "The User account was not found." } });
      return;
    }
    if (result.activeAccountsPreventRelease) {
      response.status(409).json({
        error: {
          code: "SCANNER_SLOT_IN_USE",
          message: "Disconnect an active WhatsApp account before revoking this scanner slot."
        }
      });
      return;
    }
    if (result.released) {
      publishScannerAllocation(userId.data, {
        action: "released",
        scannerLimit: result.scannerLimit,
        message: "Your Admin released one of your scanner slots."
      });
    }
    for (const reassignedUserId of result.reassignedUserIds) {
      publishScannerAllocation(reassignedUserId, {
        action: "assigned",
        scannerLimit: 1,
        message: "A scanner slot is now available in your workspace."
      });
    }
    response.json(result);
  });

  router.post("/users/:userId/reset-password", trustedOrigin, requireCsrf, async (request, response) => {
    const userId = z.string().trim().min(1).max(128).safeParse(request.params.userId);
    const parsed = resetPasswordSchema.safeParse(request.body);
    if (!userId.success || !parsed.success) {
      response.status(400).json({ error: { code: "INVALID_PASSWORD_RESET", message: "Enter a new password with at least 12 characters." } });
      return;
    }

    const result = await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId.data} FOR UPDATE`;
      const target = await transaction.user.findFirst({
        where: { id: userId.data, adminId: request.auth!.user.id, role: "USER" },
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
          action: "user.password_reset",
          targetType: "User",
          targetId: target.id
        }
      });
      return true;
    });

    if (!result) {
      response.status(404).json({ error: { code: "USER_NOT_FOUND", message: "The User was not found in your company." } });
      return;
    }
    response.status(204).end();
  });

  return router;
}
