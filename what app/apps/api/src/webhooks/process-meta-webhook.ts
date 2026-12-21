import { z } from "zod";
import { prisma } from "../db.js";

const webhookEnvelopeSchema = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({
    id: z.string(),
    changes: z.array(z.object({
      field: z.string(),
      value: z.record(z.string(), z.unknown())
    }))
  }))
});

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function parseTimestamp(value: unknown): Date {
  const seconds = typeof value === "string" || typeof value === "number" ? Number(value) : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error("Webhook message timestamp is invalid.");
  return new Date(seconds * 1000);
}

function mapMessageType(type: string): "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "STICKER" | "LOCATION" | "INTERACTIVE" | "UNSUPPORTED" {
  const supported = {
    text: "TEXT",
    image: "IMAGE",
    video: "VIDEO",
    audio: "AUDIO",
    document: "DOCUMENT",
    sticker: "STICKER",
    location: "LOCATION",
    interactive: "INTERACTIVE"
  } as const;
  return Object.hasOwn(supported, type) ? supported[type as keyof typeof supported] : "UNSUPPORTED";
}

function messageContent(message: JsonRecord, providerType: string) {
  const content = asRecord(message[providerType]);
  const body = asString(content?.body) ?? asString(content?.caption) ?? null;
  const mediaId = asString(content?.id);
  return {
    body,
    attachment: mediaId
      ? {
          providerMediaId: mediaId,
          mimeType: asString(content?.mime_type) ?? null,
          fileName: asString(content?.filename) ?? null
        }
      : undefined
  };
}

function findContactDetails(value: JsonRecord, identity: string) {
  for (const candidate of asArray(value.contacts)) {
    const contact = asRecord(candidate);
    if (!contact) continue;
    const profile = asRecord(contact.profile);
    if (
      asString(contact.user_id) === identity ||
      asString(contact.wa_id) === identity
    ) {
      return {
        phoneNumber: asString(contact.wa_id) ?? null,
        displayName: asString(profile?.name) ?? asString(profile?.username) ?? null
      };
    }
  }
  return { phoneNumber: null, displayName: null };
}

async function storeMessage(
  whatsappAccountId: string,
  value: JsonRecord,
  message: JsonRecord,
  direction: "INBOUND" | "OUTBOUND",
  isHistory: boolean,
  identityOverride?: string
) {
  const providerMessageId = asString(message.id);
  const providerType = asString(message.type) ?? "unsupported";
  const timestamp = parseTimestamp(message.timestamp);
  const identity = direction === "INBOUND"
    ? asString(message.from_user_id) ?? asString(message.from)
    : asString(message.to_user_id) ?? asString(message.to) ?? identityOverride;
  if (!providerMessageId || !identity) throw new Error("Webhook message is missing its provider ID or contact identity.");

  const contactDetails = findContactDetails(value, identity);
  const payload = messageContent(message, providerType);

  await prisma.$transaction(async (transaction) => {
    const contact = await transaction.contact.upsert({
      where: {
        whatsappAccountId_providerContactId: {
          whatsappAccountId,
          providerContactId: identity
        }
      },
      create: {
        whatsappAccountId,
        providerContactId: identity,
        phoneNumber: contactDetails.phoneNumber,
        displayName: contactDetails.displayName
      },
      update: {
        ...(contactDetails.phoneNumber ? { phoneNumber: contactDetails.phoneNumber } : {}),
        ...(contactDetails.displayName ? { displayName: contactDetails.displayName } : {})
      },
      select: { id: true }
    });

    const conversation = await transaction.conversation.upsert({
      where: {
        whatsappAccountId_providerConversationId: {
          whatsappAccountId,
          providerConversationId: identity
        }
      },
      create: {
        whatsappAccountId,
        providerConversationId: identity,
        type: "DIRECT",
        contactId: contact.id,
        lastMessageAt: timestamp
      },
      update: {}
    });

    const created = await transaction.message.createMany({
      data: [{
        whatsappAccountId,
        conversationId: conversation.id,
        providerMessageId,
        senderContactId: direction === "INBOUND" ? contact.id : null,
        direction,
        type: mapMessageType(providerType),
        body: payload.body,
        sentAt: timestamp
      }],
      skipDuplicates: true
    });

    if (created.count === 0) {
      const previous = await transaction.message.findUnique({
        where: { whatsappAccountId_providerMessageId: { whatsappAccountId, providerMessageId } },
        select: { id: true, type: true }
      });
      if (previous?.type === "UNSUPPORTED" && mapMessageType(providerType) !== "UNSUPPORTED") {
        await transaction.message.update({
          where: { id: previous.id },
          data: { type: mapMessageType(providerType), body: payload.body }
        });
        if (payload.attachment) {
          await transaction.messageAttachment.createMany({
            data: [{ messageId: previous.id, ...payload.attachment }],
            skipDuplicates: true
          });
        }
      }
      return;
    }

    const stored = await transaction.message.findUnique({
      where: { whatsappAccountId_providerMessageId: { whatsappAccountId, providerMessageId } },
      select: { id: true }
    });
    if (stored && payload.attachment) {
      await transaction.messageAttachment.createMany({
        data: [{ messageId: stored.id, ...payload.attachment }],
        skipDuplicates: true
      });
    }

    const conversationUpdate: {
      lastMessageAt?: Date;
      lastInboundAt?: Date;
      unreadCount?: { increment: number };
    } = {};
    if (!conversation.lastMessageAt || timestamp > conversation.lastMessageAt) {
      conversationUpdate.lastMessageAt = timestamp;
    }
    if (direction === "INBOUND" && !isHistory) {
      if (!conversation.lastInboundAt || timestamp > conversation.lastInboundAt) {
        conversationUpdate.lastInboundAt = timestamp;
      }
      conversationUpdate.unreadCount = { increment: 1 };
    }
    if (Object.keys(conversationUpdate).length > 0) {
      await transaction.conversation.update({
        where: { id: conversation.id },
        data: conversationUpdate
      });
    }

    const historyContext = asRecord(message.history_context);
    const historyStatus = asString(historyContext?.status)?.toUpperCase();
    if (historyStatus && ["SENT", "DELIVERED", "READ", "ERROR"].includes(historyStatus)) {
      await transaction.messageDeliveryStatus.createMany({
        data: [{
          messageId: stored!.id,
          state: historyStatus === "ERROR" ? "FAILED" : historyStatus as "SENT" | "DELIVERED" | "READ",
          occurredAt: timestamp
        }],
        skipDuplicates: true
      });
    }
  });
}

async function processContacts(whatsappAccountId: string, value: JsonRecord) {
  for (const rawState of asArray(value.state_sync)) {
    const state = asRecord(rawState);
    const contact = asRecord(state?.contact);
    const identity = asString(contact?.user_id);
    if (!state || !contact || !identity) continue;

    if (state.action === "remove") {
      await prisma.contact.updateMany({
        where: { whatsappAccountId, providerContactId: identity },
        data: { isInAddressBook: false }
      });
      continue;
    }
    if (state.action !== "add") continue;

    const name = asString(contact.full_name) ?? asString(contact.first_name) ?? asString(contact.username);
    await prisma.contact.upsert({
      where: {
        whatsappAccountId_providerContactId: {
          whatsappAccountId,
          providerContactId: identity
        }
      },
      create: {
        whatsappAccountId,
        providerContactId: identity,
        phoneNumber: asString(contact.phone_number) ?? null,
        displayName: name ?? null,
        isInAddressBook: true
      },
      update: {
        phoneNumber: asString(contact.phone_number) ?? undefined,
        displayName: name ?? undefined,
        isInAddressBook: true
      }
    });
  }
}

async function processHistory(whatsappAccountId: string, value: JsonRecord, displayPhoneNumber: string | undefined) {
  let latestProgress = 0;
  let historyError: string | undefined;
  for (const rawHistory of asArray(value.history)) {
    const history = asRecord(rawHistory);
    const metadata = asRecord(history?.metadata);
    const progress = Number(metadata?.progress);
    if (Number.isFinite(progress)) latestProgress = Math.max(latestProgress, progress);

    for (const rawThread of asArray(history?.threads)) {
      const thread = asRecord(rawThread);
      const context = asRecord(thread?.context);
      const contactId = asString(context?.user_id) ?? asString(context?.wa_id) ?? asString(thread?.id);
      for (const rawMessage of asArray(thread?.messages)) {
        const message = asRecord(rawMessage);
        if (!message) continue;
        const from = asString(message.from);
        const fromUserId = asString(message.from_user_id);
        const direction = from === displayPhoneNumber
          ? "OUTBOUND"
          : "INBOUND";
        const normalizedValue = contactId
          ? {
              ...value,
              contacts: [
                ...asArray(value.contacts),
                {
                  user_id: contactId,
                  wa_id: asString(context?.wa_id),
                  profile: { username: asString(context?.username) }
                }
              ]
            }
          : value;
        const normalized = direction === "INBOUND"
          ? { ...message, from: asString(message.from) ?? contactId, from_user_id: fromUserId ?? contactId }
          : { ...message, to: asString(message.to) ?? asString(context?.wa_id) ?? contactId, to_user_id: asString(message.to_user_id) ?? contactId };
        if (!contactId) {
          await storeMessage(whatsappAccountId, normalizedValue, normalized, direction, true);
          continue;
        }
        await storeMessage(
          whatsappAccountId,
          normalizedValue,
          normalized,
          direction,
          true,
          contactId
        );
      }
    }
  }

  for (const rawError of asArray(value.errors)) {
    const error = asRecord(rawError);
    if (Number(error?.code) === 2593109) historyError = "HISTORY_NOT_SHARED";
  }

  const latestLog = await prisma.synchronizationLog.findFirst({
    where: { whatsappAccountId, kind: "history", state: "RUNNING" },
    orderBy: { startedAt: "desc" }
  });
  if (latestLog && historyError) {
    await prisma.synchronizationLog.update({
      where: { id: latestLog.id },
      data: { state: "FAILED", errorCode: historyError, completedAt: new Date() }
    });
    return;
  }
  if (latestLog && latestProgress >= 100) {
    const historyFrom = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
    const completedAt = new Date();
    await prisma.$transaction([
      prisma.synchronizationLog.update({
        where: { id: latestLog.id },
        data: {
          state: "PARTIAL",
          historyFrom,
          historyTo: completedAt,
          isPartial: true,
          completedAt
        }
      }),
      prisma.whatsAppAccount.update({
        where: { id: whatsappAccountId },
        data: { historyFrom, historyTo: completedAt, historyIsPartial: true }
      })
    ]);
  }
}

async function processStatuses(whatsappAccountId: string, value: JsonRecord) {
  for (const rawStatus of asArray(value.statuses)) {
    const status = asRecord(rawStatus);
    const providerMessageId = asString(status?.id);
    const providerState = asString(status?.status)?.toUpperCase();
    if (!status || !providerMessageId || !providerState) continue;
    const state = providerState === "PLAYED" ? "READ"
      : providerState === "FAILED" ? "FAILED"
        : ["SENT", "DELIVERED", "READ"].includes(providerState) ? providerState as "SENT" | "DELIVERED" | "READ"
          : undefined;
    if (!state) continue;

    const message = await prisma.message.findUnique({
      where: { whatsappAccountId_providerMessageId: { whatsappAccountId, providerMessageId } },
      select: { id: true }
    });
    if (!message) continue;
    const errors = asArray(status.errors);
    const firstError = asRecord(errors[0]);
    await prisma.messageDeliveryStatus.createMany({
      data: [{
        messageId: message.id,
        state,
        recipientId: asString(status.recipient_user_id) ?? asString(status.recipient_id) ?? null,
        occurredAt: parseTimestamp(status.timestamp),
        providerError: firstError?.code === undefined ? null : String(firstError.code)
      }],
      skipDuplicates: true
    });
  }
}

export async function processMetaWebhook(payload: unknown): Promise<void> {
  const parsed = webhookEnvelopeSchema.parse(payload);
  for (const entry of parsed.entry) {
    for (const change of entry.changes) {
      const value = change.value;
      const metadata = asRecord(value.metadata);
      const phoneNumberId = asString(metadata?.phone_number_id);
      if (!phoneNumberId) continue;

      const account = await prisma.whatsAppAccount.findUnique({
        where: { providerPhoneNumberId: phoneNumberId },
        select: { id: true, providerAccountId: true, status: true }
      });
      if (!account || account.providerAccountId !== entry.id || account.status !== "CONNECTED") continue;

      if (change.field === "smb_app_state_sync") await processContacts(account.id, value);
      if (change.field === "history") {
        await processHistory(account.id, value, asString(metadata?.display_phone_number));
      }
      if (change.field === "messages") {
        for (const rawMessage of asArray(value.messages)) {
          const message = asRecord(rawMessage);
          if (message) await storeMessage(account.id, value, message, "INBOUND", false);
        }
        await processStatuses(account.id, value);
      }
      if (change.field === "smb_message_echoes") {
        for (const rawEcho of asArray(value.message_echoes)) {
          const echo = asRecord(rawEcho);
          if (echo) await storeMessage(account.id, value, echo, "OUTBOUND", false);
        }
      }
    }
  }
}
