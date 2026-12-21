export type NormalizedRecipient = {
  phoneNumber: string;
  jid: string;
};

export const MAX_PERSONAL_MEDIA_BYTES = 16 * 1024 * 1024;

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/3gpp"]);
const AUDIO_MIME_TYPES = new Set(["audio/ogg", "audio/webm", "audio/mp4"]);
const DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation"
]);

export function normalizeRecipientPhoneNumber(value: string): NormalizedRecipient | null {
  const trimmed = value.trim();
  if (!/^\+[1-9]\d{7,14}$/.test(trimmed)) return null;
  const phoneNumber = trimmed.slice(1);
  return {
    phoneNumber,
    jid: `${phoneNumber}@s.whatsapp.net`
  };
}

export function normalizePersonalGroupJid(value: string): string | null {
  const jid = value.trim().toLowerCase();
  return /^[0-9-]+@g\.us$/.test(jid) ? jid : null;
}

export function getPersonalMediaMessageType(mimeType: string): "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | null {
  const normalized = mimeType.trim().toLowerCase().split(";", 1)[0]?.trim() ?? "";
  if (IMAGE_MIME_TYPES.has(normalized)) return "IMAGE";
  if (VIDEO_MIME_TYPES.has(normalized)) return "VIDEO";
  if (AUDIO_MIME_TYPES.has(normalized)) return "AUDIO";
  if (DOCUMENT_MIME_TYPES.has(normalized)) return "DOCUMENT";
  return null;
}

export function normalizeUploadedFileName(value: string): string | null {
  const fileName = value
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return fileName.length > 0 && fileName.length <= 128 ? fileName : null;
}
