import { normalizeMessageContent, type WAMessage } from "baileys";

export type NormalizedIncomingMessage = {
  providerMessageId: string;
  providerConversationId: string;
  conversationType: "DIRECT" | "GROUP";
  phoneNumber: string | null;
  body: string | null;
  sentAt: Date;
};

export type NormalizedPersonalHistoryMessage = {
  providerMessageId: string;
  providerConversationId: string;
  providerRemoteJid: string | null;
  providerRemoteJidAlt: string | null;
  providerParticipantId: string | null;
  providerParticipantAlt: string | null;
  conversationType: "DIRECT" | "GROUP";
  phoneNumber: string | null;
  direction: "INBOUND" | "OUTBOUND";
  type: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "STICKER" | "LOCATION" | "INTERACTIVE" | "UNSUPPORTED";
  body: string | null;
  sentAt: Date;
  senderName: string | null;
  attachment: { fileName: string | null; mimeType: string | null; byteSize: number | null } | null;
};

export type NormalizedGroupHistoryMessage = Omit<NormalizedPersonalHistoryMessage, "conversationType" | "phoneNumber">;

function normalizePhoneJid(value: string | null | undefined): string | null {
  if (!value) return null;
  const [user, server] = value.toLowerCase().split("@");
  if (server !== "s.whatsapp.net") return null;
  const phoneNumber = user?.split(":", 1)[0] ?? "";
  return /^\d{5,20}$/.test(phoneNumber) ? `${phoneNumber}@s.whatsapp.net` : null;
}

function messageDateValue(message: WAMessage): Date | null {
  const timestamp = message.messageTimestamp;
  const seconds = typeof timestamp === "number"
    ? timestamp
    : typeof timestamp === "object" && timestamp !== null && "toNumber" in timestamp && typeof timestamp.toNumber === "function"
      ? timestamp.toNumber()
      : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null;
}

function messageDate(message: WAMessage): Date {
  return messageDateValue(message) ?? new Date();
}

function mediaByteSize(value: unknown): number | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value !== "object" || value === null || !("toNumber" in value) || typeof value.toNumber !== "function") return null;
  const result = value.toNumber();
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function normalizeSenderName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 128);
  return name || null;
}

function getGroupSenderName(message: WAMessage): string | null {
  if (message.key.fromMe) return null;
  const pushName = normalizeSenderName(message.pushName);
  if (pushName) return pushName;
  const participantJid = normalizePhoneJid(message.key.participantAlt) ?? normalizePhoneJid(message.key.participant);
  return participantJid?.slice(0, participantJid.indexOf("@")) ?? null;
}

export function normalizeIncomingPersonalMessage(message: WAMessage, ownJid?: string): NormalizedIncomingMessage | null {
  if (message.key.fromMe || !message.key.id) return null;

  const remoteJid = message.key.remoteJid?.toLowerCase();
  const isGroup = Boolean(remoteJid?.endsWith("@g.us"));
  const providerConversationId = isGroup
    ? remoteJid!
    : normalizePhoneJid(message.key.remoteJid) ?? normalizePhoneJid(message.key.remoteJidAlt);
  if (!providerConversationId || (!isGroup && providerConversationId === normalizePhoneJid(ownJid))) return null;

  const content = normalizeMessageContent(message.message);
  const body = content?.conversation ?? content?.extendedTextMessage?.text ?? null;
  return {
    providerMessageId: message.key.id,
    providerConversationId,
    conversationType: isGroup ? "GROUP" : "DIRECT",
    phoneNumber: isGroup ? null : providerConversationId.slice(0, providerConversationId.indexOf("@")),
    body: typeof body === "string" ? body : null,
    sentAt: messageDate(message)
  };
}

export function normalizePersonalHistoryMessage(message: WAMessage, ownJid?: string): NormalizedPersonalHistoryMessage | null {
  const remoteJid = message.key.remoteJid?.toLowerCase();
  const isGroup = Boolean(remoteJid?.endsWith("@g.us"));
  const providerConversationId = isGroup
    ? remoteJid
    : normalizePhoneJid(message.key.remoteJid) ?? normalizePhoneJid(message.key.remoteJidAlt);
  if (!providerConversationId || !message.key.id) return null;
  if (!isGroup && providerConversationId === normalizePhoneJid(ownJid)) return null;
  const sentAt = messageDateValue(message);
  if (!sentAt) return null;

  const content = normalizeMessageContent(message.message);
  if (!content) return null;
  const image = content.imageMessage;
  const video = content.videoMessage;
  const audio = content.audioMessage;
  const document = content.documentMessage;
  const sticker = content.stickerMessage;
  const location = content.locationMessage;
  const interactive = content.buttonsResponseMessage
    ?? content.listResponseMessage
    ?? content.templateButtonReplyMessage
    ?? content.interactiveResponseMessage;
  const body = content.conversation
    ?? content.extendedTextMessage?.text
    ?? image?.caption
    ?? video?.caption
    ?? document?.caption
    ?? location?.name
    ?? location?.address
    ?? null;
  const type: NormalizedPersonalHistoryMessage["type"] = image ? "IMAGE"
    : video ? "VIDEO"
      : audio ? "AUDIO"
        : document ? "DOCUMENT"
          : sticker ? "STICKER"
            : location ? "LOCATION"
              : interactive ? "INTERACTIVE"
                : typeof body === "string" ? "TEXT" : "UNSUPPORTED";
  const media = image ?? video ?? audio ?? document ?? sticker;
  const fileName = typeof document?.fileName === "string"
    ? document.fileName.slice(0, 255)
    : media ? type.toLowerCase() : null;
  const mimeType = typeof media?.mimetype === "string" ? media.mimetype.slice(0, 255) : null;
  const byteSize = media ? mediaByteSize(media.fileLength) : null;

  return {
    providerMessageId: message.key.id,
    providerConversationId,
    providerRemoteJid: message.key.remoteJid ?? null,
    providerRemoteJidAlt: message.key.remoteJidAlt ?? null,
    providerParticipantId: message.key.participant ?? null,
    providerParticipantAlt: message.key.participantAlt ?? null,
    conversationType: isGroup ? "GROUP" : "DIRECT",
    phoneNumber: isGroup ? null : providerConversationId.slice(0, providerConversationId.indexOf("@")),
    direction: message.key.fromMe ? "OUTBOUND" : "INBOUND",
    type,
    body: typeof body === "string" ? body.slice(0, 65_536) : null,
    sentAt,
    senderName: isGroup ? getGroupSenderName(message) : null,
    attachment: media ? { fileName, mimeType, byteSize } : null
  };
}

export function normalizePersonalGroupHistoryMessage(message: WAMessage): NormalizedGroupHistoryMessage | null {
  const normalized = normalizePersonalHistoryMessage(message);
  if (!normalized || normalized.conversationType !== "GROUP") return null;
  return {
    providerMessageId: normalized.providerMessageId,
    providerConversationId: normalized.providerConversationId,
    providerRemoteJid: normalized.providerRemoteJid,
    providerRemoteJidAlt: normalized.providerRemoteJidAlt,
    providerParticipantId: normalized.providerParticipantId,
    providerParticipantAlt: normalized.providerParticipantAlt,
    direction: normalized.direction,
    type: normalized.type,
    body: normalized.body,
    sentAt: normalized.sentAt,
    senderName: normalized.senderName,
    attachment: normalized.attachment
  };
}
