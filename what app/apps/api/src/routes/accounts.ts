import { Router, raw } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../db.js";
import { requireCsrf, requireTrustedOrigin, requireUser } from "../middleware/auth.js";
import type { AppConfig } from "../types.js";
import {
  PERSONAL_CONTACTS_CONSENT_GRANTED,
  PERSONAL_CONTACTS_CONSENT_REVOKED,
  PersonalContactSyncError,
  PersonalMessageHistorySyncError,
  PersonalMessageMediaError,
  PersonalMessageSendError,
  PersonalWhatsAppManager
} from "../services/personal-whatsapp-manager.js";
import {
  getPersonalMediaMessageType,
  MAX_PERSONAL_MEDIA_BYTES,
  normalizeUploadedFileName
} from "../services/personal-whatsapp-messaging.js";
import { publishScannerAllocation } from "../services/scanner-allocation-events.js";
import { releaseUserScannerSlot } from "../services/scanner-capacity.js";

const SAFE_MEDIA_TYPES: Record<string, Set<string>> = {
  IMAGE: new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  STICKER: new Set(["image/webp", "image/png"]),
  VIDEO: new Set(["video/mp4", "video/3gpp", "video/webm"]),
  AUDIO: new Set(["audio/ogg", "audio/mpeg", "audio/mp4", "audio/aac", "audio/wav", "audio/webm", "audio/3gpp"])
};

const MEDIA_EXTENSIONS_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "video/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/webm": "webm",
  "application/pdf": "pdf",
  "text/plain": "txt"
};

const MESSAGE_REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;

function summarizeMessageReactions(reactions: Array<{ emoji: string; senderKey: string }>) {
  const grouped = new Map<string, { emoji: string; count: number; reactedByMe: boolean }>();
  for (const reaction of reactions) {
    const summary = grouped.get(reaction.emoji) ?? { emoji: reaction.emoji, count: 0, reactedByMe: false };
    summary.count += 1;
    summary.reactedByMe ||= reaction.senderKey === "self";
    grouped.set(reaction.emoji, summary);
  }
  return [...grouped.values()];
}

function mediaContentType(type: string, mimeType: string | null): string {
  if (type === "DOCUMENT") return "application/octet-stream";
  const allowedTypes = SAFE_MEDIA_TYPES[type];
  if (!allowedTypes) return "application/octet-stream";
  const normalizedMimeType = mimeType?.toLowerCase().split(";", 1)[0]?.trim();
  if (normalizedMimeType && allowedTypes.has(normalizedMimeType)) return normalizedMimeType;
  if (type === "IMAGE") return "image/jpeg";
  if (type === "STICKER") return "image/webp";
  if (type === "VIDEO") return "video/mp4";
  return "audio/ogg";
}

function mediaDownloadFileName(fileName: string | null, type: string, mimeType: string | null): string {
  const normalized = normalizeUploadedFileName(fileName ?? "") ?? "whatsapp-media";
  if (/\.[a-z0-9]{1,8}$/i.test(normalized)) return normalized;
  const normalizedMimeType = mimeType?.toLowerCase().split(";", 1)[0]?.trim();
  const extension = (normalizedMimeType ? MEDIA_EXTENSIONS_BY_MIME[normalizedMimeType] : undefined)
    ?? (type === "IMAGE" || type === "STICKER" ? "jpg" : type === "VIDEO" ? "mp4" : type === "AUDIO" ? "ogg" : "bin");
  return `${normalized}.${extension}`;
}

function mediaContentDisposition(fileName: string, disposition: "attachment" | "inline"): string {
  const fallbackName = fileName.replace(/[^\x20-\x7e]|["\\;]/g, "_");
  const encodedName = encodeURIComponent(fileName).replace(/['()*]/g, (character) => (
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  ));
  return `${disposition}; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`;
}

export function createAccountsRouter(config: AppConfig, personalWhatsApp: PersonalWhatsAppManager) {
  const router = Router();
  const trustedOrigin = requireTrustedOrigin(config.webOrigin, config.nodeEnv !== "production");
  const accountIdSchema = z.string().uuid();
  const messageSendLimit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many messages were requested. Wait a minute before sending again." } }
  });
  const messageReactionLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many reactions were requested. Wait a minute before trying again." } }
  });
  const historySyncLimit = rateLimit({
    windowMs: 60_000,
    limit: 1,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "A history sync was requested recently. Wait a minute before trying again." } }
  });
  const olderHistorySyncLimit = rateLimit({
    windowMs: 60_000,
    limit: 3,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many older-history requests. Wait a minute before trying again." } }
  });
  const mediaReadLimit = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many media requests. Wait a minute before trying again." } }
  });
  const mediaRetryLimit = rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: { code: "RATE_LIMITED", message: "Too many media retry requests. Wait a minute before trying again." } }
  });

  router.post(
    "/:accountId/history/sync",
    trustedOrigin,
    requireUser,
    requireCsrf,
    historySyncLimit,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      if (!user || !accountId.success) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected account was not found." } });
        return;
      }
      if (!z.object({ consentGranted: z.literal(true) }).safeParse(request.body).success) {
        response.status(400).json({ error: { code: "CONSENT_REQUIRED", message: "Confirm consent to request available message history." } });
        return;
      }
      const account = await prisma.whatsAppAccount.findFirst({
        where: {
          id: accountId.data,
          ownerUserId: user.id,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
          status: "CONNECTED"
        },
        select: { id: true }
      });
      if (!account) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
        return;
      }
      try {
        await personalWhatsApp.requestMessageHistorySync(account.id, user.id);
        response.json({ status: "REQUESTED", isPartial: true });
      } catch (error) {
        if (error instanceof PersonalContactSyncError) {
          response.status(409).json({ error: { code: "MESSAGE_HISTORY_NOT_REQUESTED", message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.post("/:accountId/groups/sync", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    if (!user || !accountId.success) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected account was not found." } });
      return;
    }

    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: accountId.data,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
      return;
    }

    try {
      const groupsAvailable = await personalWhatsApp.syncGroups(account.id, user.id);
      response.json({ groupsAvailable, isPartial: true });
    } catch (error) {
      if (error instanceof PersonalContactSyncError) {
        const status = error.code === "NOT_CONNECTED" ? 409 : 503;
        response.status(status).json({ error: { code: `GROUPS_${error.code}`, message: error.message } });
        return;
      }
      throw error;
    }
  });

  router.get("/conversations", requireUser, async (request, response) => {
    const user = request.auth?.user;
    const query = z.object({
      q: z.string().trim().max(100).optional(),
      filter: z.enum(["all", "unread", "groups", "favorites"]).default("all")
    }).safeParse(request.query);
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!query.success) {
      response.status(400).json({ error: { code: "INVALID_CONVERSATION_QUERY", message: "The conversation search or filter is invalid." } });
      return;
    }

    const search = query.data.q;
    const extraFilters = [
      ...(query.data.filter === "unread" ? [{ unreadCount: { gt: 0 } }] : []),
      ...(query.data.filter === "groups" ? [{ type: "GROUP" as const }] : []),
      ...(query.data.filter === "favorites" ? [{ isPinned: true }] : []),
      ...(search ? [{
        OR: [
          { title: { contains: search, mode: "insensitive" as const } },
          { contact: { is: { displayName: { contains: search, mode: "insensitive" as const } } } },
          { contact: { is: { phoneNumber: { contains: search } } } },
          { group: { is: { name: { contains: search, mode: "insensitive" as const } } } }
        ]
      }] : [])
    ];

    const conversations = await prisma.conversation.findMany({
      where: {
        AND: [
          { OR: [{ type: "DIRECT", lastMessageAt: { not: null } }, { type: "GROUP" }] },
          {
            whatsappAccount: {
              is: {
                ownerUserId: user.id,
                accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
                status: { not: "DISCONNECTED" }
              }
            }
          },
          ...extraFilters
        ],
      },
      orderBy: [{ isPinned: "desc" }, { lastMessageAt: "desc" }, { id: "desc" }],
      take: 100,
      select: {
        id: true,
        whatsappAccountId: true,
        type: true,
        lastMessageAt: true,
        unreadCount: true,
        isPinned: true,
        group: { select: { id: true, name: true } },
        contact: {
          select: { id: true, displayName: true, phoneNumber: true, profilePictureUrl: true }
        },
        whatsappAccount: {
          select: { id: true, profileName: true, phoneNumber: true, status: true }
        },
        messages: {
          orderBy: [{ sentAt: "desc" }, { id: "desc" }],
          take: 1,
          select: { body: true, type: true, direction: true, sentAt: true }
        }
      }
    });
    response.json({ conversations });
  });

  router.patch(
    "/:accountId/conversations/:conversationId",
    trustedOrigin,
    requireUser,
    requireCsrf,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const conversationId = z.string().trim().min(1).max(128).safeParse(request.params.conversationId);
      const body = z.object({ isPinned: z.boolean() }).safeParse(request.body);
      if (!user) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }
      if (!accountId.success || !conversationId.success || !body.success) {
        response.status(400).json({ error: { code: "INVALID_CONVERSATION", message: "Choose a conversation and favorite state." } });
        return;
      }

      const account = await prisma.whatsAppAccount.findFirst({
        where: {
          id: accountId.data,
          ownerUserId: user.id,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL"
        },
        select: { id: true }
      });
      if (!account) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The WhatsApp account was not found." } });
        return;
      }
      const updated = await prisma.conversation.updateMany({
        where: { id: conversationId.data, whatsappAccountId: account.id },
        data: { isPinned: body.data.isPinned }
      });
      if (updated.count === 0) {
        response.status(404).json({ error: { code: "CONVERSATION_NOT_FOUND", message: "The conversation was not found." } });
        return;
      }
      response.json({ conversation: { id: conversationId.data, isPinned: body.data.isPinned } });
    }
  );

  router.post("/:accountId/conversations", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    const body = z.object({ contactId: z.string().trim().min(1).max(128) }).safeParse(request.body);
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!accountId.success || !body.success) {
      response.status(400).json({ error: { code: "INVALID_CONVERSATION", message: "Choose a valid synced contact." } });
      return;
    }

    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: accountId.data,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    const contact = account
      ? await prisma.contact.findFirst({
          where: { id: body.data.contactId, whatsappAccountId: account.id },
          select: { id: true, providerContactId: true, phoneNumber: true, displayName: true, profilePictureUrl: true }
        })
      : null;
    if (!account || !contact) {
      response.status(404).json({ error: { code: "CONTACT_NOT_FOUND", message: "The contact was not found for this connected account." } });
      return;
    }
    if (!contact.phoneNumber || !contact.providerContactId.endsWith("@s.whatsapp.net")) {
      response.status(422).json({ error: { code: "CONTACT_NOT_ADDRESSABLE", message: "WhatsApp did not provide a usable phone number for this contact." } });
      return;
    }

    const conversation = await prisma.conversation.upsert({
      where: {
        whatsappAccountId_providerConversationId: {
          whatsappAccountId: account.id,
          providerConversationId: contact.providerContactId
        }
      },
      create: {
        whatsappAccountId: account.id,
        providerConversationId: contact.providerContactId,
        type: "DIRECT",
        contactId: contact.id,
        isOpened: true
      },
      update: { contactId: contact.id, isOpened: true },
      select: { id: true, isPinned: true }
    });
    response.json({
      conversation,
      contact: {
        id: contact.id,
        displayName: contact.displayName,
        phoneNumber: contact.phoneNumber,
        profilePictureUrl: contact.profilePictureUrl
      }
    });
  });

  router.get("/:accountId/conversations/:conversationId/messages", requireUser, async (request, response) => {
    const user = request.auth?.user;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    const query = z.object({
      cursor: z.string().trim().min(1).max(128).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    }).safeParse(request.query);
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!accountId.success || !query.success) {
      response.status(400).json({ error: { code: "INVALID_MESSAGE_QUERY", message: "The message page is invalid." } });
      return;
    }

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: request.params.conversationId,
        whatsappAccountId: accountId.data,
        whatsappAccount: {
          is: { ownerUserId: user.id, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" }
        }
      },
      select: {
        id: true,
        whatsappAccountId: true,
        providerConversationId: true,
        type: true,
        lastMessageAt: true,
        group: { select: { id: true, name: true } },
        contact: {
          select: { id: true, displayName: true, phoneNumber: true, profilePictureUrl: true }
        }
      }
    });
    if (!conversation) {
      response.status(404).json({ error: { code: "CONVERSATION_NOT_FOUND", message: "The conversation was not found." } });
      return;
    }

    const { cursor, limit } = query.data;
    if (cursor) {
      const cursorMessage = await prisma.message.findFirst({
        where: { id: cursor, conversationId: conversation.id },
        select: { id: true }
      });
      if (!cursorMessage) {
        response.status(400).json({ error: { code: "INVALID_MESSAGE_CURSOR", message: "The message page cursor is invalid." } });
        return;
      }
    }
    await prisma.conversation.updateMany({
      where: { id: conversation.id, whatsappAccountId: conversation.whatsappAccountId },
      data: { unreadCount: 0, isOpened: true }
    });
    const messages = await prisma.message.findMany({
      where: { conversationId: conversation.id },
      orderBy: [{ sentAt: "desc" }, { id: "desc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      select: {
        id: true,
        direction: true,
        type: true,
        body: true,
        senderName: true,
        sentAt: true,
        providerErrorCode: true,
        reactions: { select: { emoji: true, senderKey: true } },
        attachments: { select: { fileName: true, mimeType: true, providerMessageNonce: true } },
        deliveryStatuses: {
          orderBy: { occurredAt: "desc" },
          take: 1,
          select: { state: true }
        }
      }
    });
    const hasMore = messages.length > limit;
    if (hasMore) messages.pop();
    response.json({
      conversation,
      messages: messages.map(({ attachments, reactions, ...message }) => ({
        ...message,
        reactions: summarizeMessageReactions(reactions),
        attachments: attachments.map(({ providerMessageNonce, ...attachment }) => ({
          ...attachment,
          mediaAvailable: Boolean(providerMessageNonce),
          mediaVersion: providerMessageNonce ? Buffer.from(providerMessageNonce).toString("base64url") : null
        }))
      })),
      nextCursor: hasMore ? messages.at(-1)?.id ?? null : null
    });
  });

  router.post(
    "/:accountId/messages/:messageId/reactions",
    trustedOrigin,
    requireUser,
    requireCsrf,
    messageReactionLimit,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const messageId = z.string().trim().min(1).max(128).safeParse(request.params.messageId);
      const body = z.object({ emoji: z.union([z.literal(""), z.enum(MESSAGE_REACTION_EMOJIS)]) }).safeParse(request.body);
      if (!user || !accountId.success || !messageId.success || !body.success) {
        response.status(400).json({ error: { code: "INVALID_REACTION", message: "Choose a valid reaction for this message." } });
        return;
      }

      try {
        await personalWhatsApp.reactToMessage(accountId.data, user.id, messageId.data, body.data.emoji);
        const reactions = await prisma.messageReaction.findMany({
          where: {
            messageId: messageId.data,
            message: {
              whatsappAccountId: accountId.data,
              whatsappAccount: { is: { ownerUserId: user.id, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" } }
            }
          },
          select: { emoji: true, senderKey: true }
        });
        response.json({ reactions: summarizeMessageReactions(reactions) });
      } catch (error) {
        if (error instanceof PersonalMessageSendError) {
          const status = error.code === "MESSAGE_NOT_FOUND" ? 404
            : error.code === "MESSAGE_NOT_REACTABLE" ? 409
              : error.code === "NOT_CONNECTED" ? 409
                : error.code === "PROVIDER_UNAVAILABLE" ? 503
                  : 502;
          response.status(status).json({ error: { code: `REACTION_${error.code}`, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.post(
    "/:accountId/messages/:messageId/media/request",
    trustedOrigin,
    requireUser,
    requireCsrf,
    mediaRetryLimit,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const messageId = z.string().trim().min(1).max(128).safeParse(request.params.messageId);
      if (!user || !accountId.success || !messageId.success) {
        response.status(404).json({ error: { code: "MEDIA_NOT_FOUND", message: "This media item was not found." } });
        return;
      }

      try {
        const status = await personalWhatsApp.requestMessageMediaRetry(accountId.data, user.id, messageId.data);
        response.status(202).json({ status });
      } catch (error) {
        if (error instanceof PersonalMessageMediaError) {
          const status = error.code === "MESSAGE_NOT_FOUND" ? 404
            : error.code === "CONSENT_REQUIRED" ? 403
              : error.code === "UNSUPPORTED_MEDIA" ? 415
                : error.code === "PROVIDER_UNAVAILABLE" ? 503
                  : 409;
          response.status(status).json({ error: { code: `MEDIA_${error.code}`, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.get("/:accountId/messages/:messageId/media", requireUser, mediaReadLimit, async (request, response) => {
    const user = request.auth?.user;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    const messageId = z.string().trim().min(1).max(128).safeParse(request.params.messageId);
    if (!user || !accountId.success || !messageId.success) {
      response.status(404).json({ error: { code: "MEDIA_NOT_FOUND", message: "This media item was not found." } });
      return;
    }

    try {
      const isDownload = request.query.download === "1";
      const media = await personalWhatsApp.downloadMessageMedia(accountId.data, user.id, messageId.data);
      const fileName = mediaDownloadFileName(media.fileName, media.type, media.mimeType);
      response.setHeader("Content-Type", mediaContentType(media.type, media.mimeType));
      response.setHeader(
        "Content-Disposition",
        mediaContentDisposition(fileName, media.type === "DOCUMENT" || isDownload ? "attachment" : "inline")
      );
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Referrer-Policy", "no-referrer");
      media.stream.on("error", (error: unknown) => {
        if (response.destroyed) return;
        console.error("Could not stream personal WhatsApp media", {
          accountId: accountId.data,
          errorType: error instanceof Error ? error.name : "UnknownError"
        });
        if (response.headersSent) response.destroy(error instanceof Error ? error : undefined);
        else response.status(502).json({ error: { code: "MEDIA_STREAM_FAILED", message: "WhatsApp media could not be streamed." } });
      });
      response.on("close", () => {
        if (!response.writableEnded) media.stream.destroy();
      });
      media.stream.pipe(response);
    } catch (error) {
      if (error instanceof PersonalMessageMediaError) {
        const status = error.code === "MESSAGE_NOT_FOUND" ? 404
          : error.code === "UNSUPPORTED_MEDIA" ? 415
            : error.code === "PROVIDER_UNAVAILABLE" ? 503
              : 409;
        response.status(status).json({ error: { code: `MEDIA_${error.code}`, message: error.message } });
        return;
      }
      throw error;
    }
  });

  router.post(
    "/:accountId/conversations/:conversationId/history",
    trustedOrigin,
    requireUser,
    requireCsrf,
    olderHistorySyncLimit,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const conversationId = z.string().trim().min(1).max(128).safeParse(request.params.conversationId);
      if (!user || !accountId.success || !conversationId.success) {
        response.status(404).json({ error: { code: "CONVERSATION_NOT_FOUND", message: "The synced conversation was not found." } });
        return;
      }
      try {
        await personalWhatsApp.requestOlderMessageHistory(accountId.data, user.id, conversationId.data);
        response.json({ status: "REQUESTED" });
      } catch (error) {
        if (error instanceof PersonalMessageHistorySyncError) {
          const status = error.code === "CONVERSATION_NOT_FOUND"
            ? 404
            : error.code === "PROVIDER_UNAVAILABLE" ? 503 : 409;
          response.status(status).json({ error: { code: error.code, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.get("/:accountId/messages/events", requireUser, async (request, response) => {
    const userId = request.auth?.user.id;
    const accountId = accountIdSchema.safeParse(request.params.accountId);
    if (!userId || !accountId.success) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected account was not found." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: accountId.data,
        ownerUserId: userId,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    if (!account || !personalWhatsApp.getState(account.id)) {
      response.status(404).json({ error: { code: "CONNECTION_NOT_FOUND", message: "The personal WhatsApp connection is not active." } });
      return;
    }

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.flushHeaders();
    const unsubscribe = personalWhatsApp.subscribeMessages(account.id, (conversationId) => {
      response.write(`data: ${JSON.stringify({ conversationId })}\n\n`);
    });
    const heartbeat = setInterval(() => response.write(": keep-alive\n\n"), 20_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  router.post("/:accountId/messages", trustedOrigin, requireUser, requireCsrf, messageSendLimit, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }

    const parsedBody = z.object({
      clientRequestId: z.string().uuid(),
      recipientNumber: z.string().trim().regex(/^\+[1-9]\d{7,14}$/),
      body: z.string().trim().min(1).max(4096)
    }).safeParse(request.body);
    if (!parsedBody.success) {
      response.status(400).json({
        error: {
          code: "INVALID_MESSAGE",
          message: "Enter a valid international recipient number and a text message of up to 4096 characters."
        }
      });
      return;
    }

    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: request.params.accountId,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
      return;
    }

    try {
      const result = await personalWhatsApp.sendTextMessage(
        account.id,
        parsedBody.data.clientRequestId,
        parsedBody.data.recipientNumber,
        parsedBody.data.body
      );
      response.json({ ...result, status: "SENT" });
    } catch (error) {
      if (error instanceof PersonalMessageSendError) {
        const status = error.code === "NOT_CONNECTED" ? 409
          : error.code === "INVALID_RECIPIENT" ? 400
            : error.code === "NOT_ON_WHATSAPP" ? 422
              : error.code === "IDEMPOTENCY_CONFLICT" ? 409
                : error.code === "PROVIDER_UNAVAILABLE" ? 503
                  : 502;
        response.status(status).json({ error: { code: `MESSAGE_${error.code}`, message: error.message } });
        return;
      }
      throw error;
    }
  });

  router.post(
    "/:accountId/conversations/:conversationId/messages",
    trustedOrigin,
    requireUser,
    requireCsrf,
    messageSendLimit,
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const conversationId = z.string().trim().min(1).max(128).safeParse(request.params.conversationId);
      const body = z.object({
        clientRequestId: z.string().uuid(),
        body: z.string().trim().min(1).max(4096)
      }).safeParse(request.body);
      if (!user) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }
      if (!accountId.success || !conversationId.success || !body.success) {
        response.status(400).json({
          error: {
            code: "INVALID_MESSAGE",
            message: "Open a valid group and enter a text message of up to 4096 characters."
          }
        });
        return;
      }

      const account = await prisma.whatsAppAccount.findFirst({
        where: {
          id: accountId.data,
          ownerUserId: user.id,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
          status: "CONNECTED"
        },
        select: { id: true }
      });
      if (!account) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
        return;
      }

      try {
        const result = await personalWhatsApp.sendGroupTextMessage(
          account.id,
          conversationId.data,
          body.data.clientRequestId,
          body.data.body
        );
        response.json({ ...result, status: "SENT" });
      } catch (error) {
        if (error instanceof PersonalMessageSendError) {
          const status = error.code === "NOT_CONNECTED" ? 409
            : error.code === "CONVERSATION_NOT_FOUND" ? 404
              : error.code === "IDEMPOTENCY_CONFLICT" ? 409
                : error.code === "PROVIDER_UNAVAILABLE" ? 503
                  : 502;
          response.status(status).json({ error: { code: `MESSAGE_${error.code}`, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.post(
    "/:accountId/conversations/:conversationId/messages/media",
    trustedOrigin,
    requireUser,
    requireCsrf,
    messageSendLimit,
    raw({ type: "application/octet-stream", limit: MAX_PERSONAL_MEDIA_BYTES }),
    async (request, response) => {
      const user = request.auth?.user;
      const accountId = accountIdSchema.safeParse(request.params.accountId);
      const conversationId = z.string().trim().min(1).max(128).safeParse(request.params.conversationId);
      let fileName: string | null = null;
      let caption: string | null = null;
      try {
        const encodedFileName = request.get("x-file-name");
        fileName = encodedFileName ? normalizeUploadedFileName(decodeURIComponent(encodedFileName)) : null;
        caption = decodeURIComponent(request.get("x-media-caption") ?? "");
      } catch {
        fileName = null;
        caption = null;
      }

      const parsedHeaders = z.object({
        clientRequestId: z.string().uuid(),
        mimeType: z.string().trim().max(128),
        caption: z.string().trim().max(1024).default("")
      }).safeParse({
        clientRequestId: request.get("x-client-request-id"),
        mimeType: request.get("x-media-mime-type"),
        caption
      });
      if (!user || !accountId.success || !conversationId.success || !parsedHeaders.success
        || !fileName
        || !getPersonalMediaMessageType(parsedHeaders.data.mimeType)
        || !Buffer.isBuffer(request.body)
        || request.body.length === 0
        || request.body.length > MAX_PERSONAL_MEDIA_BYTES) {
        response.status(400).json({
          error: {
            code: "INVALID_MEDIA",
            message: "Choose an image, MP4/3GPP video or supported document no larger than 16 MB."
          }
        });
        return;
      }

      const account = await prisma.whatsAppAccount.findFirst({
        where: {
          id: accountId.data,
          ownerUserId: user.id,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
          status: "CONNECTED"
        },
        select: { id: true }
      });
      if (!account) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
        return;
      }

      try {
        const result = await personalWhatsApp.sendGroupMediaMessage(
          account.id,
          conversationId.data,
          parsedHeaders.data.clientRequestId,
          request.body,
          fileName,
          parsedHeaders.data.mimeType,
          parsedHeaders.data.caption
        );
        response.json({ ...result, status: "SENT" });
      } catch (error) {
        if (error instanceof PersonalMessageSendError) {
          const status = error.code === "NOT_CONNECTED" ? 409
            : error.code === "CONVERSATION_NOT_FOUND" ? 404
              : error.code === "INVALID_MEDIA" ? 400
                : error.code === "IDEMPOTENCY_CONFLICT" ? 409
                  : error.code === "PROVIDER_UNAVAILABLE" ? 503
                    : 502;
          response.status(status).json({ error: { code: `MESSAGE_${error.code}`, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.post(
    "/:accountId/messages/media",
    trustedOrigin,
    requireUser,
    requireCsrf,
    messageSendLimit,
    raw({ type: "application/octet-stream", limit: MAX_PERSONAL_MEDIA_BYTES }),
    async (request, response) => {
      const user = request.auth?.user;
      if (!user) {
        response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
        return;
      }

      let fileName: string | null = null;
      let caption: string | null = null;
      try {
        const encodedFileName = request.get("x-file-name");
        fileName = encodedFileName ? normalizeUploadedFileName(decodeURIComponent(encodedFileName)) : null;
        const encodedCaption = request.get("x-media-caption") ?? "";
        caption = decodeURIComponent(encodedCaption);
      } catch {
        fileName = null;
        caption = null;
      }
      const parsedHeaders = z.object({
        clientRequestId: z.string().uuid(),
        recipientNumber: z.string().trim().regex(/^\+[1-9]\d{7,14}$/),
        mimeType: z.string().trim().max(128),
        caption: z.string().trim().max(1024).default("")
      }).safeParse({
        clientRequestId: request.get("x-client-request-id"),
        recipientNumber: request.get("x-recipient-number"),
        mimeType: request.get("x-media-mime-type"),
        caption
      });
      if (
        !parsedHeaders.success
        || !fileName
        || !getPersonalMediaMessageType(parsedHeaders.data.mimeType)
        || !Buffer.isBuffer(request.body)
        || request.body.length === 0
        || request.body.length > MAX_PERSONAL_MEDIA_BYTES
      ) {
        response.status(400).json({
          error: {
            code: "INVALID_MEDIA",
            message: "Choose a supported image, MP4/3GPP video or document no larger than 16 MB."
          }
        });
        return;
      }

      const account = await prisma.whatsAppAccount.findFirst({
        where: {
          id: request.params.accountId,
          ownerUserId: user.id,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
          status: "CONNECTED"
        },
        select: { id: true }
      });
      if (!account) {
        response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
        return;
      }

      try {
        const result = await personalWhatsApp.sendMediaMessage(
          account.id,
          parsedHeaders.data.clientRequestId,
          parsedHeaders.data.recipientNumber,
          request.body,
          fileName,
          parsedHeaders.data.mimeType,
          parsedHeaders.data.caption
        );
        response.json({ ...result, status: "SENT" });
      } catch (error) {
        if (error instanceof PersonalMessageSendError) {
          const status = error.code === "NOT_CONNECTED" ? 409
            : error.code === "INVALID_RECIPIENT" || error.code === "INVALID_MEDIA" ? 400
              : error.code === "NOT_ON_WHATSAPP" ? 422
                : error.code === "IDEMPOTENCY_CONFLICT" ? 409
                  : error.code === "PROVIDER_UNAVAILABLE" ? 503
                    : 502;
          response.status(status).json({ error: { code: `MESSAGE_${error.code}`, message: error.message } });
          return;
        }
        throw error;
      }
    }
  );

  router.get("/contacts", requireUser, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }

    const parsedQuery = z.object({
      q: z.string().trim().max(100).optional(),
      cursor: z.string().trim().min(1).max(128).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50)
    }).safeParse(request.query);
    if (!parsedQuery.success) {
      response.status(400).json({ error: { code: "INVALID_CONTACT_QUERY", message: "The contact search or page is invalid." } });
      return;
    }

    const { q, cursor, limit } = parsedQuery.data;
    const ownerFilter = { ownerUserId: user.id, status: { not: "DISCONNECTED" as const } };
    if (cursor) {
      const cursorContact = await prisma.contact.findFirst({
        where: {
          id: cursor,
          whatsappAccount: { is: ownerFilter }
        },
        select: { id: true }
      });
      if (!cursorContact) {
        response.status(400).json({ error: { code: "INVALID_CONTACT_CURSOR", message: "The contact page cursor is invalid." } });
        return;
      }
    }

    const contacts = await prisma.contact.findMany({
      where: {
        whatsappAccount: { is: ownerFilter },
        ...(q ? {
          OR: [
            { displayName: { contains: q, mode: "insensitive" as const } },
            { phoneNumber: { contains: q, mode: "insensitive" as const } }
          ]
        } : {})
      },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: limit + 1,
      select: {
        id: true,
        displayName: true,
        phoneNumber: true,
        profilePictureUrl: true,
        isInAddressBook: true,
        whatsappAccount: {
          select: {
            id: true,
            accountType: true,
            profileName: true,
            phoneNumber: true
          }
        }
      }
    });
    const hasMore = contacts.length > limit;
    if (hasMore) contacts.pop();
    response.json({
      contacts,
      nextCursor: hasMore ? contacts.at(-1)?.id ?? null : null
    });
  });

  router.post("/:accountId/contacts/consent", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    if (!z.object({ consentGranted: z.literal(true) }).safeParse(request.body).success) {
      response.status(400).json({ error: { code: "CONSENT_REQUIRED", message: "Confirm contact-sync consent to continue." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: request.params.accountId,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
      return;
    }

    const contactsConsentGrantedAt = await personalWhatsApp.grantContactSync(account.id, user.id);
    response.json({ contactsConsentGrantedAt });
  });

  router.post("/:accountId/contacts/sync", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: request.params.accountId,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: "CONNECTED"
      },
      select: { id: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected personal account was not found." } });
      return;
    }

    try {
      const contactsAvailable = await personalWhatsApp.syncContacts(account.id, user.id, true);
      response.json({ contactsAvailable });
    } catch (error) {
      if (error instanceof PersonalContactSyncError) {
        const status = error.code === "NOT_CONNECTED" ? 409 : error.code === "CONSENT_REQUIRED" ? 403 : 502;
        response.status(status).json({ error: { code: `CONTACTS_${error.code}`, message: error.message } });
        return;
      }
      throw error;
    }
  });

  router.delete("/:accountId/contacts/consent", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }
    const account = await prisma.whatsAppAccount.findFirst({
      where: {
        id: request.params.accountId,
        ownerUserId: user.id,
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL"
      },
      select: { id: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The personal account was not found." } });
      return;
    }

    await personalWhatsApp.revokeContactSync(account.id, user.id);
    response.json({ status: "REVOKED", notice: "Contact sync was disabled and locally stored contacts were deleted." });
  });

  router.get("/", requireUser, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }

    const accounts = await prisma.whatsAppAccount.findMany({
      where: { ownerUserId: user.id, status: { not: "DISCONNECTED" } },
      select: {
        id: true,
        accountType: true,
        status: true,
        phoneNumber: true,
        profileName: true,
        profilePictureUrl: true,
        historyFrom: true,
        historyTo: true,
        historyIsPartial: true,
        messageHistoryConsentAt: true,
        consentGrantedAt: true,
        connectedAt: true,
        synchronizationLogs: {
          orderBy: { startedAt: "desc" },
          take: 5,
          select: {
            id: true,
            kind: true,
            state: true,
            historyFrom: true,
            historyTo: true,
            isPartial: true,
            recordsProcessed: true,
            errorCode: true,
            startedAt: true,
            completedAt: true
          }
        }
      },
      orderBy: { createdAt: "desc" }
    });

    const consentLogs = accounts.length
      ? await prisma.auditLog.findMany({
          where: {
            userId: user.id,
            targetType: "WhatsAppAccount",
            targetId: { in: accounts.map((account) => account.id) },
            action: { in: [PERSONAL_CONTACTS_CONSENT_GRANTED, PERSONAL_CONTACTS_CONSENT_REVOKED] }
          },
          orderBy: { createdAt: "desc" },
          select: { targetId: true, action: true, createdAt: true }
        })
      : [];
    const contactsConsentByAccount = new Map<string, Date | null>();
    for (const consentLog of consentLogs) {
      if (!contactsConsentByAccount.has(consentLog.targetId ?? "")) {
        contactsConsentByAccount.set(
          consentLog.targetId ?? "",
          consentLog.action === PERSONAL_CONTACTS_CONSENT_GRANTED ? consentLog.createdAt : null
        );
      }
    }

    response.json({
      accounts: accounts.map((account) => ({
        ...account,
        contactsConsentGrantedAt: contactsConsentByAccount.get(account.id) ?? null
      }))
    });
  });

  router.delete("/:accountId", trustedOrigin, requireUser, requireCsrf, async (request, response) => {
    const user = request.auth?.user;
    if (!user) {
      response.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Sign in to continue." } });
      return;
    }

    const account = await prisma.whatsAppAccount.findFirst({
      where: { id: request.params.accountId, ownerUserId: user.id },
      select: { id: true, accountType: true, status: true }
    });
    if (!account) {
      response.status(404).json({ error: { code: "ACCOUNT_NOT_FOUND", message: "The connected account was not found." } });
      return;
    }

    if (account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL") {
      await personalWhatsApp.stop(account.id);
    }

    const allocation = await prisma.$transaction(async (transaction) => {
      const hadScannerSlot = ["CONNECTING", "CONNECTED", "SESSION_EXPIRED", "ERROR"].includes(account.status);
      const releasedAllocation = hadScannerSlot
        ? await releaseUserScannerSlot(transaction, user.id, user.id, "account_disconnected", account.id)
        : { released: false, activeAccountsPreventRelease: false, scannerLimit: 0, reassignedUserIds: [] };
      await transaction.whatsAppSession.deleteMany({ where: { whatsappAccountId: account.id } });
      await transaction.personalWhatsAppSession.deleteMany({ where: { whatsappAccountId: account.id } });
      await transaction.whatsAppAccount.update({
        where: { id: account.id },
        data: {
          status: "DISCONNECTED",
          ...(account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL" ? { personalJid: null } : {}),
          disconnectedAt: new Date()
        }
      });
      await transaction.auditLog.create({
        data: {
          userId: user.id,
          action: "whatsapp.account_disconnected",
          targetType: "WhatsAppAccount",
          targetId: account.id,
          metadata: { accountType: account.accountType }
        }
      });
      return releasedAllocation;
    });

    if (allocation.released) {
      publishScannerAllocation(user.id, {
        action: "released",
        scannerLimit: allocation.scannerLimit,
        message: "Your disconnected WhatsApp account released one scanner slot."
      });
    }
    for (const reassignedUserId of allocation.reassignedUserIds) {
      publishScannerAllocation(reassignedUserId, {
        action: "assigned",
        scannerLimit: 1,
        message: "A scanner slot is now available in your workspace."
      });
    }

    response.json({
      status: "DISCONNECTED",
      notice: account.accountType === "PERSONAL_WHATSAPP_UNOFFICIAL"
        ? "Stored linked-device credentials were removed. Also remove this device in WhatsApp > Settings > Linked Devices to fully unlink it."
        : "Stored credentials were removed. For Coexistence, also disconnect this app in WhatsApp Business App settings to unlink Meta access."
    });
  });

  return router;
}
