import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Transform } from "node:stream";
import makeWASocket, {
  DisconnectReason,
  makeCacheableSignalKeyStore,
  type AnyMessageContent,
  type AuthenticationCreds,
  type Contact as BaileysContact,
  type GroupMetadata,
  type WAMessage,
  type WAMessageKey,
  type WASocket
} from "baileys";
import { pino } from "pino";
import { prisma } from "../db.js";
import type { AppConfig } from "../types.js";
import {
  createPersonalSignalKeyStore,
  loadPersonalCredentials,
  savePersonalCredentials
} from "./personal-whatsapp-auth-store.js";
import { normalizePersonalContact } from "./personal-whatsapp-contacts.js";
import { decryptPersonalProviderMessage, encryptPersonalProviderMessage } from "./personal-whatsapp-media.js";
import { assertScannerCapacity } from "./scanner-capacity.js";
import {
  getPersonalMediaMessageType,
  MAX_PERSONAL_MEDIA_BYTES,
  normalizePersonalGroupJid,
  normalizeRecipientPhoneNumber,
  normalizeUploadedFileName
} from "./personal-whatsapp-messaging.js";
import { normalizePersonalHistoryMessage } from "./personal-whatsapp-messages.js";

export const PERSONAL_CONTACTS_CONSENT_GRANTED = "whatsapp.personal_contacts_consent_granted";
export const PERSONAL_CONTACTS_CONSENT_REVOKED = "whatsapp.personal_contacts_consent_revoked";
export const PERSONAL_MESSAGE_HISTORY_CONSENT_GRANTED = "whatsapp.personal_message_history_consent_granted";
export const PERSONAL_GROUPS_SYNCED = "whatsapp.personal_groups_synced";

export class PersonalContactSyncError extends Error {
  constructor(
    readonly code: "NOT_CONNECTED" | "CONSENT_REQUIRED" | "SYNC_FAILED",
    message: string
  ) {
    super(message);
    this.name = "PersonalContactSyncError";
  }
}

export class PersonalMessageSendError extends Error {
  constructor(
    readonly code:
      | "NOT_CONNECTED"
      | "INVALID_RECIPIENT"
      | "NOT_ON_WHATSAPP"
      | "CONVERSATION_NOT_FOUND"
      | "IDEMPOTENCY_CONFLICT"
      | "SEND_UNCONFIRMED"
      | "PROVIDER_UNAVAILABLE"
      | "INVALID_MEDIA"
      | "MESSAGE_NOT_FOUND"
      | "MESSAGE_NOT_REACTABLE",
    message: string
  ) {
    super(message);
    this.name = "PersonalMessageSendError";
  }
}

export class PersonalMessageHistorySyncError extends Error {
  constructor(
    readonly code: "NOT_CONNECTED" | "CONSENT_REQUIRED" | "CONVERSATION_NOT_FOUND" | "NO_HISTORY_ANCHOR" | "PROVIDER_UNAVAILABLE",
    message: string
  ) {
    super(message);
    this.name = "PersonalMessageHistorySyncError";
  }
}

export class PersonalMessageMediaError extends Error {
  constructor(
    readonly code:
      | "NOT_CONNECTED"
      | "CONSENT_REQUIRED"
      | "MESSAGE_NOT_FOUND"
      | "MEDIA_NOT_AVAILABLE"
      | "UNSUPPORTED_MEDIA"
      | "PROVIDER_UNAVAILABLE",
    message: string
  ) {
    super(message);
    this.name = "PersonalMessageMediaError";
  }
}

export type PersonalConnectionState = {
  status: "connecting" | "qr" | "connected" | "session_expired" | "error";
  qr?: string;
  qrExpiresAt?: string;
  phoneNumber?: string;
  profileName?: string;
  message?: string;
};

type Runtime = {
  accountId: string;
  userId: string;
  state: PersonalConnectionState;
  events: EventEmitter;
  credentials: AuthenticationCreds;
  socket?: WASocket;
  reconnectTimer?: NodeJS.Timeout;
  connectionTimeout?: NodeJS.Timeout;
  reconnectAttempts: number;
  saveQueue: Promise<void>;
  contactSaveQueue: Promise<void>;
  groupSaveQueue: Promise<void>;
  messageSaveQueue: Promise<void>;
  historySyncConsent: boolean;
  contactSyncInProgress?: Promise<number>;
  groupSyncInProgress?: Promise<number>;
  historySyncInProgress?: Promise<void>;
  stopping: boolean;
};

type OutboundAttachment = {
  fileName: string;
  mimeType: string;
  byteSize: bigint;
  contentSha256: string;
};

const logger = pino({ level: "silent" });
const MAX_RECONNECT_ATTEMPTS = 5;

function disconnectCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("output" in error)) return undefined;
  const output = error.output;
  if (typeof output !== "object" || output === null || !("statusCode" in output)) return undefined;
  return typeof output.statusCode === "number" ? output.statusCode : undefined;
}

function isUniqueConstraintError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function databaseErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

export class PersonalWhatsAppManager {
  private readonly runtimes = new Map<string, Runtime>();

  constructor(private readonly config: AppConfig) {}

  async start(userId: string): Promise<string> {
    if (!this.config.enableUnofficialWhatsApp) {
      throw new Error("Experimental personal WhatsApp linking is disabled on this server.");
    }
    if (!this.config.tokenEncryptionKey) {
      throw new Error("Secure storage for personal WhatsApp credentials is not configured.");
    }

    const accountId = randomUUID();
    const account = await prisma.$transaction(async (transaction) => {
      await assertScannerCapacity(transaction, userId);
      return transaction.whatsAppAccount.create({
        data: {
          id: accountId,
          ownerUserId: userId,
          accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
          status: "CONNECTING",
          providerAccountId: "baileys-unofficial",
          providerPhoneNumberId: `personal:${accountId}`,
          consentGrantedAt: new Date(),
          messageHistoryConsentAt: new Date(),
          historyIsPartial: true
        }
      });
    });
    let credentials: AuthenticationCreds;
    try {
      credentials = await loadPersonalCredentials(accountId, this.config.tokenEncryptionKey);
      await savePersonalCredentials(accountId, credentials, this.config.tokenEncryptionKey);
      await prisma.auditLog.create({
        data: {
          userId,
          action: PERSONAL_CONTACTS_CONSENT_GRANTED,
          targetType: "WhatsAppAccount",
          targetId: accountId,
          metadata: { source: "personal_qr_consent" }
        }
      });
      await prisma.auditLog.create({
        data: {
          userId,
          action: PERSONAL_MESSAGE_HISTORY_CONSENT_GRANTED,
          targetType: "WhatsAppAccount",
          targetId: accountId,
          metadata: { source: "personal_qr_consent" }
        }
      });
    } catch (error) {
      await prisma.whatsAppAccount.delete({ where: { id: account.id } });
      throw error;
    }

    const runtime: Runtime = {
      accountId,
      userId,
      state: { status: "connecting" },
      events: new EventEmitter(),
      credentials,
      reconnectAttempts: 0,
      saveQueue: Promise.resolve(),
      contactSaveQueue: Promise.resolve(),
      groupSaveQueue: Promise.resolve(),
      messageSaveQueue: Promise.resolve(),
      historySyncConsent: true,
      stopping: false
    };
    runtime.connectionTimeout = setTimeout(() => {
      if (runtime.state.status !== "connected") {
        this.fail(runtime, "QR connection timed out. Start a new connection attempt.");
      }
    }, 120_000);
    this.runtimes.set(accountId, runtime);
    this.publish(runtime, { status: "connecting" });
    await this.connect(runtime);
    return account.id;
  }

  async restoreConnectedAccounts(): Promise<void> {
    if (!this.config.enableUnofficialWhatsApp || !this.config.tokenEncryptionKey) return;
    const accounts = await prisma.whatsAppAccount.findMany({
      where: {
        accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
        status: { in: ["CONNECTED", "CONNECTING"] },
        personalSession: { isNot: null }
      },
      select: { id: true, ownerUserId: true, messageHistoryConsentAt: true }
    });

    for (const account of accounts) {
      const credentials = await loadPersonalCredentials(account.id, this.config.tokenEncryptionKey);
      const runtime: Runtime = {
        accountId: account.id,
        userId: account.ownerUserId,
        state: { status: "connecting" },
        events: new EventEmitter(),
        credentials,
        reconnectAttempts: 0,
        saveQueue: Promise.resolve(),
        contactSaveQueue: Promise.resolve(),
        groupSaveQueue: Promise.resolve(),
        messageSaveQueue: Promise.resolve(),
        historySyncConsent: Boolean(account.messageHistoryConsentAt),
        stopping: false
      };
      runtime.connectionTimeout = setTimeout(() => {
        if (runtime.state.status !== "connected") {
          this.fail(runtime, "QR connection timed out. Start a new connection attempt.");
        }
      }, 120_000);
      this.runtimes.set(account.id, runtime);
      this.publish(runtime, { status: "connecting" });
      await this.connect(runtime);
    }
  }

  getState(accountId: string): PersonalConnectionState | undefined {
    return this.runtimes.get(accountId)?.state;
  }

  subscribe(accountId: string, listener: (state: PersonalConnectionState) => void): () => void {
    const runtime = this.runtimes.get(accountId);
    if (!runtime) throw new Error("The personal WhatsApp connection is not active.");
    runtime.events.on("state", listener);
    listener(runtime.state);
    return () => runtime.events.off("state", listener);
  }

  subscribeMessages(accountId: string, listener: (conversationId: string) => void): () => void {
    const runtime = this.runtimes.get(accountId);
    if (!runtime) throw new Error("The personal WhatsApp connection is not active.");
    runtime.events.on("message", listener);
    return () => runtime.events.off("message", listener);
  }

  async cancel(accountId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId);
    if (runtime) {
      runtime.stopping = true;
      if (runtime.reconnectTimer) clearTimeout(runtime.reconnectTimer);
      if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
      await runtime.socket?.end(new Error("Personal WhatsApp connection cancelled."));
      this.runtimes.delete(accountId);
    }
    await prisma.personalWhatsAppSession.deleteMany({ where: { whatsappAccountId: accountId } });
    await prisma.whatsAppAccount.update({
      where: { id: accountId },
      data: { status: "DISCONNECTED", personalJid: null, disconnectedAt: new Date() }
    });
  }

  async revokeContactSync(accountId: string, userId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId);
    await prisma.auditLog.create({
      data: {
        userId,
        action: PERSONAL_CONTACTS_CONSENT_REVOKED,
        targetType: "WhatsAppAccount",
        targetId: accountId,
        metadata: { source: "contacts_screen" }
      }
    });
    if (runtime) await runtime.contactSaveQueue;
    await prisma.contact.deleteMany({ where: { whatsappAccountId: accountId } });
  }

  async grantContactSync(accountId: string, userId: string): Promise<Date> {
    const auditLog = await prisma.auditLog.create({
      data: {
        userId,
        action: PERSONAL_CONTACTS_CONSENT_GRANTED,
        targetType: "WhatsAppAccount",
        targetId: accountId,
        metadata: { source: "contacts_screen" }
      },
      select: { createdAt: true }
    });
    return auditLog.createdAt;
  }

  async stop(accountId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId);
    if (!runtime) return;
    runtime.stopping = true;
    if (runtime.reconnectTimer) clearTimeout(runtime.reconnectTimer);
    if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
    await runtime.socket?.end(new Error("Personal WhatsApp connection stopped."));
    this.runtimes.delete(accountId);
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runtimes.keys()].map((accountId) => this.stop(accountId)));
  }

  private async connect(runtime: Runtime): Promise<void> {
    if (runtime.stopping || !this.config.tokenEncryptionKey) return;
    try {
      const credentials = await loadPersonalCredentials(runtime.accountId, this.config.tokenEncryptionKey);
      runtime.credentials = credentials;
      const keys = createPersonalSignalKeyStore(runtime.accountId, this.config.tokenEncryptionKey);
      const socket = makeWASocket({
        auth: {
          creds: credentials,
          keys: makeCacheableSignalKeyStore(keys, logger)
        },
        logger,
        markOnlineOnConnect: false,
        syncFullHistory: runtime.historySyncConsent,
        shouldSyncHistoryMessage: () => runtime.historySyncConsent,
        autoImportGroupHistory: runtime.historySyncConsent
      });
      runtime.socket = socket;
      socket.ev.on("contacts.upsert", (contacts) => this.queueContactSave(runtime, contacts));
      socket.ev.on("contacts.update", (contacts) => this.queueContactSave(runtime, contacts));
      socket.ev.on("messaging-history.set", ({ contacts, messages }) => {
        this.queueContactSave(runtime, contacts);
        this.queueHistoryMessages(runtime, messages);
      });
      socket.ev.on("groups.upsert", (groups) => this.queueGroupSave(runtime, groups));
      socket.ev.on("groups.update", (groups) => this.queueGroupSave(runtime, groups));
      socket.ev.on("messages.upsert", ({ messages }) => {
        this.queueIncomingMessages(runtime, messages);
      });
      socket.ev.on("messages.reaction", (updates) => this.queueIncomingReactions(runtime, updates));
      socket.ev.on("creds.update", (updates) => {
        Object.assign(runtime.credentials, updates);
        runtime.saveQueue = runtime.saveQueue.then(async () => {
          if (!this.config.tokenEncryptionKey) throw new Error("Session encryption is not configured.");
          await savePersonalCredentials(runtime.accountId, runtime.credentials, this.config.tokenEncryptionKey);
        }).catch((error: unknown) => {
          this.fail(runtime, "Could not securely save the linked-device session.", error);
        });
      });
      socket.ev.on("connection.update", (update) => {
        if (runtime.stopping) return;
        if (update.qr) {
          this.publish(runtime, {
            status: "qr",
            qr: update.qr,
            qrExpiresAt: new Date(Date.now() + 20_000).toISOString()
          });
        }
        if (update.connection === "connecting" && !update.qr) {
          this.publish(runtime, { status: "connecting" });
        }
        if (update.connection === "open") {
          void this.markConnected(runtime, socket);
        }
        if (update.connection === "close") {
          void this.handleClose(runtime, update.lastDisconnect?.error).catch((error: unknown) => {
            this.fail(runtime, "Could not update the WhatsApp connection state.", error);
          });
        }
      });
    } catch (error) {
      this.fail(runtime, "Could not start the personal WhatsApp connection.", error);
    }
  }

  async syncContacts(accountId: string, userId: string, force = false): Promise<number> {
    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalContactSyncError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }
    if (runtime.contactSyncInProgress) return runtime.contactSyncInProgress;

    const sync = this.performContactSync(runtime, userId, socket, force);
    runtime.contactSyncInProgress = sync;
    try {
      return await sync;
    } finally {
      runtime.contactSyncInProgress = undefined;
    }
  }

  async syncGroups(accountId: string, userId: string): Promise<number> {
    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalContactSyncError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }
    if (runtime.groupSyncInProgress) return runtime.groupSyncInProgress;

    const sync = this.performGroupSync(runtime, userId, socket);
    runtime.groupSyncInProgress = sync;
    try {
      return await sync;
    } finally {
      runtime.groupSyncInProgress = undefined;
    }
  }

  async requestMessageHistorySync(accountId: string, userId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId);
    if (!runtime || runtime.state.status !== "connected" || !runtime.socket) {
      throw new PersonalContactSyncError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }
    if (runtime.historySyncInProgress) return runtime.historySyncInProgress;

    const sync = (async () => {
      await prisma.$transaction([
        prisma.whatsAppAccount.update({
          where: { id: accountId },
          data: { messageHistoryConsentAt: new Date(), historyIsPartial: true }
        }),
        prisma.auditLog.create({
          data: {
            userId,
            action: PERSONAL_MESSAGE_HISTORY_CONSENT_GRANTED,
            targetType: "WhatsAppAccount",
            targetId: accountId,
            metadata: { source: "message_history_sync" }
          }
        })
      ]);

      const socket = runtime.socket;
      runtime.historySyncConsent = true;
      runtime.stopping = true;
      if (runtime.reconnectTimer) clearTimeout(runtime.reconnectTimer);
      if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
      try {
        await socket?.end(new Error("Reconnecting to request available message history."));
      } finally {
        runtime.socket = undefined;
        runtime.stopping = false;
      }

      await Promise.all([runtime.saveQueue, runtime.contactSaveQueue, runtime.groupSaveQueue, runtime.messageSaveQueue]);
      runtime.state = { status: "connecting" };
      runtime.reconnectAttempts = 0;
      runtime.connectionTimeout = setTimeout(() => {
        if (runtime.state.status !== "connected") {
          this.fail(runtime, "WhatsApp did not reconnect to request message history. Reconnect and try again.");
        }
      }, 120_000);
      this.publish(runtime, runtime.state);
      await this.connect(runtime);
    })();
    runtime.historySyncInProgress = sync;
    try {
      await sync;
    } finally {
      runtime.historySyncInProgress = undefined;
    }
  }

  async requestOlderMessageHistory(accountId: string, userId: string, conversationId: string): Promise<void> {
    const runtime = this.runtimes.get(accountId);
    if (!runtime || runtime.state.status !== "connected" || !runtime.socket) {
      throw new PersonalMessageHistorySyncError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }
    if (!runtime.historySyncConsent) {
      throw new PersonalMessageHistorySyncError("CONSENT_REQUIRED", "Consent to available message-history sync before requesting older messages.");
    }
    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        whatsappAccountId: accountId,
        whatsappAccount: { is: { ownerUserId: userId, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" } }
      },
      select: {
        providerConversationId: true,
        messages: {
          where: { providerMessageId: { not: { startsWith: "pending:" } } },
          orderBy: [{ sentAt: "asc" }, { id: "asc" }],
          take: 1,
          select: { providerMessageId: true, direction: true, sentAt: true }
        }
      }
    });
    const oldest = conversation?.messages[0];
    if (!conversation) {
      throw new PersonalMessageHistorySyncError("CONVERSATION_NOT_FOUND", "This synced conversation was not found on the connected account.");
    }
    if (!oldest) {
      throw new PersonalMessageHistorySyncError("NO_HISTORY_ANCHOR", "No messages are available yet. Request the initial history from the account panel first.");
    }

    const oldestMsgKey: WAMessageKey = {
      id: oldest.providerMessageId,
      remoteJid: conversation.providerConversationId,
      fromMe: oldest.direction === "OUTBOUND"
    };
    try {
      await runtime.socket.fetchMessageHistory(100, oldestMsgKey, oldest.sentAt.getTime());
    } catch (error) {
      console.error("Could not request older personal WhatsApp message history", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
      throw new PersonalMessageHistorySyncError("PROVIDER_UNAVAILABLE", "WhatsApp could not provide older messages for this conversation.");
    }
  }

  async downloadMessageMedia(
    accountId: string,
    userId: string,
    messageId: string
  ): Promise<{ stream: Transform; type: string; mimeType: string | null; fileName: string | null }> {
    const attachment = await prisma.messageAttachment.findFirst({
      where: {
        messageId,
        message: {
          whatsappAccountId: accountId,
          whatsappAccount: { is: { ownerUserId: userId, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" } }
        }
      },
      select: {
        fileName: true,
        mimeType: true,
        encryptedProviderMessage: true,
        providerMessageNonce: true,
        providerMessageAuthTag: true,
        message: { select: { providerMessageId: true, type: true } }
      }
    });
    if (!attachment) {
      throw new PersonalMessageMediaError("MESSAGE_NOT_FOUND", "This message has no media attachment.");
    }
    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageMediaError("NOT_CONNECTED", "Connect this WhatsApp account to view its media.");
    }
    const type = attachment.message.type;
    if (type !== "IMAGE" && type !== "VIDEO" && type !== "AUDIO" && type !== "DOCUMENT" && type !== "STICKER") {
      throw new PersonalMessageMediaError("UNSUPPORTED_MEDIA", "This attachment type cannot be previewed.");
    }
    if (!attachment.encryptedProviderMessage || !attachment.providerMessageNonce || !attachment.providerMessageAuthTag) {
      throw new PersonalMessageMediaError(
        "MEDIA_NOT_AVAILABLE",
        "This older media item has no saved provider reference. Request History while the account is connected, then try again."
      );
    }
    const encryptionKey = this.config.tokenEncryptionKey;
    if (!encryptionKey) {
      throw new PersonalMessageMediaError("PROVIDER_UNAVAILABLE", "Secure media access is not configured.");
    }

    let providerMessage: WAMessage;
    try {
      providerMessage = decryptPersonalProviderMessage({
        encryptedProviderMessage: attachment.encryptedProviderMessage,
        providerMessageNonce: attachment.providerMessageNonce,
        providerMessageAuthTag: attachment.providerMessageAuthTag
      }, accountId, attachment.message.providerMessageId, encryptionKey);
    } catch (error) {
      console.error("Could not decrypt a stored personal WhatsApp media reference", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError"
      });
      throw new PersonalMessageMediaError("PROVIDER_UNAVAILABLE", "The saved WhatsApp media reference could not be read.");
    }

    try {
      const stream = await socket.downloadMediaMessage(providerMessage, "stream", {}, {
        logger,
        reuploadRequest: (message) => socket.updateMediaMessage(message)
      });
      return {
        stream,
        type,
        mimeType: attachment.mimeType,
        fileName: attachment.fileName
      };
    } catch (error) {
      console.error("Could not download personal WhatsApp media", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
      throw new PersonalMessageMediaError("PROVIDER_UNAVAILABLE", "WhatsApp could not provide this media. Try again while connected.");
    }
  }

  async requestMessageMediaRetry(
    accountId: string,
    userId: string,
    messageId: string
  ): Promise<"REQUESTED"> {
    const attachment = await prisma.messageAttachment.findFirst({
      where: {
        messageId,
        message: {
          whatsappAccountId: accountId,
          whatsappAccount: { is: { ownerUserId: userId, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" } }
        }
      },
      select: {
        encryptedProviderMessage: true,
        providerMessageNonce: true,
        providerMessageAuthTag: true,
        message: {
          select: {
            providerMessageId: true,
            direction: true,
            type: true,
            conversation: { select: { providerConversationId: true } }
          }
        }
      }
    });
    if (!attachment) {
      throw new PersonalMessageMediaError("MESSAGE_NOT_FOUND", "This message has no media attachment.");
    }
    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageMediaError("NOT_CONNECTED", "Connect this WhatsApp account before requesting media.");
    }
    if (!runtime.historySyncConsent) {
      throw new PersonalMessageMediaError("CONSENT_REQUIRED", "Consent to available message-history sync before requesting media.");
    }
    if (!["IMAGE", "VIDEO", "AUDIO", "DOCUMENT", "STICKER"].includes(attachment.message.type)) {
      throw new PersonalMessageMediaError("UNSUPPORTED_MEDIA", "This attachment type cannot be requested.");
    }
    if (attachment.message.providerMessageId.startsWith("pending:")) {
      throw new PersonalMessageMediaError("MESSAGE_NOT_FOUND", "This message does not have a WhatsApp message ID.");
    }

    let providerMessage: WAMessage | undefined;
    if (
      attachment.encryptedProviderMessage
      && attachment.providerMessageNonce
      && attachment.providerMessageAuthTag
      && this.config.tokenEncryptionKey
    ) {
      try {
        providerMessage = decryptPersonalProviderMessage({
          encryptedProviderMessage: attachment.encryptedProviderMessage,
          providerMessageNonce: attachment.providerMessageNonce,
          providerMessageAuthTag: attachment.providerMessageAuthTag
        }, accountId, attachment.message.providerMessageId, this.config.tokenEncryptionKey);
      } catch (error) {
        console.error("Could not decrypt a stored media reference before requesting a resend", {
          accountId,
          errorType: error instanceof Error ? error.name : "UnknownError"
        });
      }
    }

    const messageKey = providerMessage?.key ?? {
      id: attachment.message.providerMessageId,
      remoteJid: attachment.message.conversation.providerConversationId,
      fromMe: attachment.message.direction === "OUTBOUND"
    };
    try {
      await socket.requestPlaceholderResend(messageKey, providerMessage);
      return "REQUESTED";
    } catch (error) {
      console.error("Could not request a personal WhatsApp media resend", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
      throw new PersonalMessageMediaError("PROVIDER_UNAVAILABLE", "WhatsApp could not be asked to resend this media.");
    }
  }

  private async performGroupSync(runtime: Runtime, userId: string, socket: WASocket): Promise<number> {
    const syncLog = await prisma.synchronizationLog.create({
      data: { whatsappAccountId: runtime.accountId, state: "RUNNING", kind: "groups", isPartial: true }
    });
    try {
      const groups = await socket.groupFetchAllParticipating();
      await this.enqueueGroupMetadata(runtime, Object.values(groups));
      const groupsAvailable = await prisma.group.count({ where: { whatsappAccountId: runtime.accountId } });
      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: { state: "PARTIAL", recordsProcessed: groupsAvailable, completedAt: new Date(), isPartial: true }
      });
      await prisma.auditLog.create({
        data: {
          userId,
          action: PERSONAL_GROUPS_SYNCED,
          targetType: "WhatsAppAccount",
          targetId: runtime.accountId,
          metadata: { groupsAvailable }
        }
      });
      return groupsAvailable;
    } catch (error) {
      console.error("Could not sync personal WhatsApp groups", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: { state: "FAILED", errorCode: "GROUPS_SYNC_FAILED", completedAt: new Date() }
      });
      throw new PersonalContactSyncError("SYNC_FAILED", "WhatsApp could not provide group information.");
    }
  }

  async sendTextMessage(
    accountId: string,
    clientRequestId: string,
    recipientNumber: string,
    body: string
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date }> {
    return this.sendPersonalMessage(accountId, clientRequestId, recipientNumber, body, "TEXT", { text: body });
  }

  async reactToMessage(accountId: string, userId: string, messageId: string, emoji: string): Promise<void> {
    const message = await prisma.message.findFirst({
      where: {
        id: messageId,
        whatsappAccountId: accountId,
        whatsappAccount: { is: { ownerUserId: userId, accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" } }
      },
      select: {
        id: true,
        providerMessageId: true,
        providerRemoteJid: true,
        providerRemoteJidAlt: true,
        providerParticipantId: true,
        providerParticipantAlt: true,
        direction: true,
        conversationId: true,
        conversation: { select: { providerConversationId: true } }
      }
    });
    if (!message) {
      throw new PersonalMessageSendError("MESSAGE_NOT_FOUND", "This message was not found on the connected account.");
    }
    if (message.providerMessageId.startsWith("pending:")) {
      throw new PersonalMessageSendError("MESSAGE_NOT_REACTABLE", "WhatsApp has not confirmed this message yet.");
    }

    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.userId !== userId || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageSendError("NOT_CONNECTED", "Connect this WhatsApp account before reacting to messages.");
    }

    const remoteJid = message.providerRemoteJid ?? message.conversation.providerConversationId;
    const key: WAMessageKey = {
      remoteJid,
      id: message.providerMessageId,
      fromMe: message.direction === "OUTBOUND",
      ...(message.providerRemoteJidAlt ? { remoteJidAlt: message.providerRemoteJidAlt } : {}),
      ...(message.providerParticipantId ? { participant: message.providerParticipantId } : {}),
      ...(message.providerParticipantAlt ? { participantAlt: message.providerParticipantAlt } : {})
    };
    try {
      await socket.sendMessage(remoteJid, { react: { text: emoji, key } });
    } catch (error) {
      console.error("Could not send a personal WhatsApp message reaction", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
      throw new PersonalMessageSendError("PROVIDER_UNAVAILABLE", "WhatsApp could not send this reaction. Try again while connected.");
    }

    if (emoji) {
      await prisma.messageReaction.upsert({
        where: { messageId_senderKey: { messageId: message.id, senderKey: "self" } },
        create: { messageId: message.id, senderKey: "self", emoji },
        update: { emoji }
      });
    } else {
      await prisma.messageReaction.deleteMany({
        where: { messageId: message.id, senderKey: "self" }
      });
    }
    runtime.events.emit("message", message.conversationId);
  }

  async sendGroupTextMessage(
    accountId: string,
    conversationId: string,
    clientRequestId: string,
    body: string
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date }> {
    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageSendError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        whatsappAccountId: accountId,
        type: "GROUP",
        groupId: { not: null },
        whatsappAccount: {
          is: {
            ownerUserId: runtime.userId,
            accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
            status: "CONNECTED"
          }
        }
      },
      select: { id: true, providerConversationId: true }
    });
    const groupJid = conversation
      ? normalizePersonalGroupJid(conversation.providerConversationId)
      : null;
    if (!conversation || !groupJid) {
      throw new PersonalMessageSendError("CONVERSATION_NOT_FOUND", "Sync the WhatsApp group and select it before sending a message.");
    }

    const existing = await this.findExistingSend(accountId, clientRequestId, groupJid, body, "TEXT");
    if (existing) return existing;

    let pendingMessage: { id: string; conversationId: string };
    try {
      pendingMessage = await prisma.message.create({
        data: {
          whatsappAccountId: accountId,
          conversationId: conversation.id,
          providerMessageId: `pending:${clientRequestId}`,
          clientRequestId,
          direction: "OUTBOUND",
          type: "TEXT",
          body,
          sentAt: new Date()
        },
        select: { id: true, conversationId: true }
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const duplicate = await this.findExistingSend(accountId, clientRequestId, groupJid, body, "TEXT");
        if (duplicate) return duplicate;
      }
      throw error;
    }

    let providerMessageId: string | undefined;
    try {
      const sentMessage = await socket.sendMessage(groupJid, { text: body });
      providerMessageId = sentMessage?.key.id ?? undefined;
    } catch {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the group send. Check WhatsApp before trying again.");
    }
    if (!providerMessageId) {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the group send. Check WhatsApp before trying again.");
    }

    const confirmedAt = new Date();
    await prisma.$transaction([
      prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerMessageId, sentAt: confirmedAt, providerErrorCode: null }
      }),
      prisma.messageDeliveryStatus.create({
        data: {
          messageId: pendingMessage.id,
          state: "SENT",
          recipientId: groupJid,
          occurredAt: confirmedAt
        }
      }),
      prisma.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: confirmedAt }
      })
    ]);
    return { messageId: pendingMessage.id, conversationId: conversation.id, sentAt: confirmedAt };
  }

  async sendGroupMediaMessage(
    accountId: string,
    conversationId: string,
    clientRequestId: string,
    file: Buffer,
    fileName: string,
    mimeType: string,
    caption: string
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date }> {
    const messageType = getPersonalMediaMessageType(mimeType);
    const normalizedFileName = normalizeUploadedFileName(fileName);
    if (!messageType || !normalizedFileName || file.length === 0 || file.length > MAX_PERSONAL_MEDIA_BYTES) {
      throw new PersonalMessageSendError("INVALID_MEDIA", "Choose a supported image, video, audio recording or document no larger than 16 MB.");
    }

    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageSendError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }

    const conversation = await prisma.conversation.findFirst({
      where: {
        id: conversationId,
        whatsappAccountId: accountId,
        type: "GROUP",
        groupId: { not: null },
        whatsappAccount: {
          is: {
            ownerUserId: runtime.userId,
            accountType: "PERSONAL_WHATSAPP_UNOFFICIAL",
            status: "CONNECTED"
          }
        }
      },
      select: { id: true, providerConversationId: true }
    });
    const groupJid = conversation
      ? normalizePersonalGroupJid(conversation.providerConversationId)
      : null;
    if (!conversation || !groupJid) {
      throw new PersonalMessageSendError("CONVERSATION_NOT_FOUND", "Sync the WhatsApp group and select it before sending media.");
    }

    const normalizedMimeType = mimeType.trim().toLowerCase();
    const normalizedCaption = caption.trim().slice(0, 1024);
    const content: AnyMessageContent = messageType === "IMAGE"
      ? { image: file, mimetype: normalizedMimeType, ...(normalizedCaption ? { caption: normalizedCaption } : {}) }
      : messageType === "VIDEO"
        ? { video: file, mimetype: normalizedMimeType, ...(normalizedCaption ? { caption: normalizedCaption } : {}) }
        : messageType === "AUDIO"
          ? { audio: file, mimetype: normalizedMimeType, ptt: true }
          : {
              document: file,
              mimetype: normalizedMimeType,
              fileName: normalizedFileName,
              ...(normalizedCaption ? { caption: normalizedCaption } : {})
            };
    const attachment: OutboundAttachment = {
      fileName: normalizedFileName,
      mimeType: normalizedMimeType,
      byteSize: BigInt(file.length),
      contentSha256: createHash("sha256").update(file).digest("hex")
    };
    const existing = await this.findExistingSend(accountId, clientRequestId, groupJid, normalizedCaption || null, messageType, attachment);
    if (existing) return existing;

    let pendingMessage: { id: string; conversationId: string };
    try {
      pendingMessage = await prisma.message.create({
        data: {
          whatsappAccountId: accountId,
          conversationId: conversation.id,
          providerMessageId: `pending:${clientRequestId}`,
          clientRequestId,
          direction: "OUTBOUND",
          type: messageType,
          body: normalizedCaption || null,
          sentAt: new Date(),
          attachments: { create: [attachment] }
        },
        select: { id: true, conversationId: true }
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const duplicate = await this.findExistingSend(
          accountId,
          clientRequestId,
          groupJid,
          normalizedCaption || null,
          messageType,
          attachment
        );
        if (duplicate) return duplicate;
      }
      throw error;
    }

    let sentMessage: WAMessage | undefined;
    let providerMessageId: string | undefined;
    try {
      sentMessage = await socket.sendMessage(groupJid, content);
      providerMessageId = sentMessage?.key.id ?? undefined;
    } catch {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the group media send. Check WhatsApp before trying again.");
    }
    if (!providerMessageId) {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the group media send. Check WhatsApp before trying again.");
    }

    const encryptedMedia = this.encryptSentMediaReference(sentMessage, accountId);
    const confirmedAt = new Date();
    await prisma.$transaction(async (transaction) => {
      await transaction.message.update({
        where: { id: pendingMessage.id },
        data: { providerMessageId, sentAt: confirmedAt, providerErrorCode: null }
      });
      if (encryptedMedia) {
        await transaction.messageAttachment.updateMany({
          where: { messageId: pendingMessage.id },
          data: encryptedMedia
        });
      }
      await transaction.messageDeliveryStatus.create({
        data: {
          messageId: pendingMessage.id,
          state: "SENT",
          recipientId: groupJid,
          occurredAt: confirmedAt
        }
      });
      await transaction.conversation.update({
        where: { id: conversation.id },
        data: { lastMessageAt: confirmedAt }
      });
    });
    return { messageId: pendingMessage.id, conversationId: conversation.id, sentAt: confirmedAt };
  }

  async sendMediaMessage(
    accountId: string,
    clientRequestId: string,
    recipientNumber: string,
    file: Buffer,
    fileName: string,
    mimeType: string,
    caption: string
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date }> {
    const messageType = getPersonalMediaMessageType(mimeType);
    const normalizedFileName = normalizeUploadedFileName(fileName);
    if (!messageType || !normalizedFileName || file.length === 0 || file.length > MAX_PERSONAL_MEDIA_BYTES) {
      throw new PersonalMessageSendError("INVALID_MEDIA", "Choose a supported image, video, audio recording or document no larger than 16 MB.");
    }

    const normalizedMimeType = mimeType.trim().toLowerCase();
    const normalizedCaption = caption.trim().slice(0, 1024);
    const content: AnyMessageContent = messageType === "IMAGE"
      ? { image: file, mimetype: normalizedMimeType, ...(normalizedCaption ? { caption: normalizedCaption } : {}) }
      : messageType === "VIDEO"
        ? { video: file, mimetype: normalizedMimeType, ...(normalizedCaption ? { caption: normalizedCaption } : {}) }
        : messageType === "AUDIO"
          ? { audio: file, mimetype: normalizedMimeType, ptt: true }
          : {
              document: file,
              mimetype: normalizedMimeType,
              fileName: normalizedFileName,
              ...(normalizedCaption ? { caption: normalizedCaption } : {})
            };
    return this.sendPersonalMessage(
      accountId,
      clientRequestId,
      recipientNumber,
      normalizedCaption || null,
      messageType,
      content,
      {
        fileName: normalizedFileName,
        mimeType: normalizedMimeType,
        byteSize: BigInt(file.length),
        contentSha256: createHash("sha256").update(file).digest("hex")
      }
    );
  }

  private async sendPersonalMessage(
    accountId: string,
    clientRequestId: string,
    recipientNumber: string,
    body: string | null,
    messageType: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT",
    content: AnyMessageContent,
    attachment?: OutboundAttachment
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date }> {
    const recipient = normalizeRecipientPhoneNumber(recipientNumber);
    if (!recipient) {
      throw new PersonalMessageSendError("INVALID_RECIPIENT", "Enter a valid international phone number, including its + country code.");
    }

    const runtime = this.runtimes.get(accountId);
    const socket = runtime?.socket;
    if (!runtime || runtime.state.status !== "connected" || !socket) {
      throw new PersonalMessageSendError("NOT_CONNECTED", "The personal WhatsApp account is not connected.");
    }

    const existing = await this.findExistingSend(accountId, clientRequestId, recipient.phoneNumber, body, messageType, attachment);
    if (existing) return existing;

    let matches: Awaited<ReturnType<WASocket["onWhatsApp"]>>;
    try {
      matches = await socket.onWhatsApp(recipient.phoneNumber);
    } catch {
      throw new PersonalMessageSendError("PROVIDER_UNAVAILABLE", "WhatsApp could not verify this recipient. Check the connection and try again.");
    }
    if (!matches) {
      throw new PersonalMessageSendError("PROVIDER_UNAVAILABLE", "WhatsApp could not verify this recipient. Check the connection and try again.");
    }
    const verifiedRecipient = matches.find((match) => match.exists && match.jid.endsWith("@s.whatsapp.net"));
    if (!verifiedRecipient) {
      throw new PersonalMessageSendError("NOT_ON_WHATSAPP", "This number could not be verified as a WhatsApp account.");
    }

    const sentAt = new Date();
    let pendingMessage: { id: string; conversationId: string };
    try {
      pendingMessage = await prisma.$transaction(async (transaction) => {
        const contact = await transaction.contact.upsert({
          where: {
            whatsappAccountId_providerContactId: {
              whatsappAccountId: accountId,
              providerContactId: verifiedRecipient.jid
            }
          },
          create: {
            whatsappAccountId: accountId,
            providerContactId: verifiedRecipient.jid,
            phoneNumber: recipient.phoneNumber
          },
          update: { phoneNumber: recipient.phoneNumber },
          select: { id: true }
        });
        const conversation = await transaction.conversation.upsert({
          where: {
            whatsappAccountId_providerConversationId: {
              whatsappAccountId: accountId,
              providerConversationId: verifiedRecipient.jid
            }
          },
          create: {
            whatsappAccountId: accountId,
            providerConversationId: verifiedRecipient.jid,
            type: "DIRECT",
            contactId: contact.id,
            isOpened: true
          },
          update: { contactId: contact.id, isOpened: true },
          select: { id: true }
        });
        const message = await transaction.message.create({
          data: {
            whatsappAccountId: accountId,
            conversationId: conversation.id,
            providerMessageId: `pending:${clientRequestId}`,
            clientRequestId,
            direction: "OUTBOUND",
            type: messageType,
            body,
            sentAt
          },
          select: { id: true }
        });
        if (attachment) {
          await transaction.messageAttachment.create({
            data: { messageId: message.id, ...attachment }
          });
        }
        return { id: message.id, conversationId: conversation.id };
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const duplicate = await this.findExistingSend(accountId, clientRequestId, recipient.phoneNumber, body, messageType, attachment);
        if (duplicate) return duplicate;
      }
      throw error;
    }

    let sentMessage: WAMessage | undefined;
    let providerMessageId: string | undefined;
    try {
      sentMessage = await socket.sendMessage(verifiedRecipient.jid, content);
      providerMessageId = sentMessage?.key.id ?? undefined;
    } catch {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the send. Check your WhatsApp chat before trying again.");
    }
    if (!providerMessageId) {
      await prisma.message.update({
        where: { id: pendingMessage.id },
        data: { providerErrorCode: "SEND_UNCONFIRMED" }
      });
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the send. Check your WhatsApp chat before trying again.");
    }

    const encryptedMedia = attachment ? this.encryptSentMediaReference(sentMessage, accountId) : null;
    const confirmedAt = new Date();
    await prisma.$transaction(async (transaction) => {
      await transaction.message.update({
        where: { id: pendingMessage.id },
        data: { providerMessageId, sentAt: confirmedAt, providerErrorCode: null }
      });
      if (encryptedMedia) {
        await transaction.messageAttachment.updateMany({
          where: { messageId: pendingMessage.id },
          data: encryptedMedia
        });
      }
      await transaction.messageDeliveryStatus.create({
        data: {
          messageId: pendingMessage.id,
          state: "SENT",
          recipientId: verifiedRecipient.jid,
          occurredAt: confirmedAt
        }
      });
      await transaction.conversation.update({
        where: { id: pendingMessage.conversationId },
        data: { lastMessageAt: confirmedAt }
      });
    });
    return { messageId: pendingMessage.id, conversationId: pendingMessage.conversationId, sentAt: confirmedAt };
  }

  private async findExistingSend(
    accountId: string,
    clientRequestId: string,
    recipientNumber: string,
    body: string | null,
    messageType: "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT",
    attachment?: OutboundAttachment
  ): Promise<{ messageId: string; conversationId: string; sentAt: Date } | undefined> {
    const existing = await prisma.message.findUnique({
      where: {
        whatsappAccountId_clientRequestId: {
          whatsappAccountId: accountId,
          clientRequestId
        }
      },
      select: {
        id: true,
        providerMessageId: true,
        body: true,
        type: true,
        sentAt: true,
        conversationId: true,
        attachments: { select: { fileName: true, mimeType: true, byteSize: true, contentSha256: true } },
        conversation: {
          select: {
            providerConversationId: true,
            contact: { select: { phoneNumber: true } }
          }
        }
      }
    });
    if (!existing) return undefined;
    const savedAttachment = existing.attachments[0];
    if (
      existing.body !== body
      || existing.type !== messageType
      || (
        existing.conversation.contact?.phoneNumber !== recipientNumber
        && existing.conversation.providerConversationId !== recipientNumber
      )
      || (attachment
        ? !savedAttachment
          || savedAttachment.fileName !== attachment.fileName
          || savedAttachment.mimeType !== attachment.mimeType
          || savedAttachment.byteSize !== attachment.byteSize
          || savedAttachment.contentSha256 !== attachment.contentSha256
        : existing.attachments.length > 0)
    ) {
      throw new PersonalMessageSendError("IDEMPOTENCY_CONFLICT", "This send request was already used for a different message or recipient.");
    }
    if (existing.providerMessageId.startsWith("pending:")) {
      throw new PersonalMessageSendError("SEND_UNCONFIRMED", "WhatsApp did not confirm the previous send. Check your WhatsApp chat before trying again.");
    }
    return { messageId: existing.id, conversationId: existing.conversationId, sentAt: existing.sentAt };
  }

  private encryptProviderMessage(message: WAMessage, accountId: string) {
    const encryptionKey = this.config.tokenEncryptionKey;
    if (!encryptionKey) throw new Error("Secure storage for WhatsApp media references is not configured.");
    return encryptPersonalProviderMessage(message, accountId, encryptionKey);
  }

  private encryptSentMediaReference(message: WAMessage | undefined, accountId: string) {
    if (!message) return null;
    try {
      return this.encryptProviderMessage(message, accountId);
    } catch (error) {
      console.error("Could not encrypt a sent personal WhatsApp media reference", {
        accountId,
        errorType: error instanceof Error ? error.name : "UnknownError"
      });
      return null;
    }
  }

  private queueIncomingMessages(runtime: Runtime, messages: readonly WAMessage[]): void {
    if (runtime.stopping || messages.length === 0) return;
    runtime.messageSaveQueue = runtime.messageSaveQueue.then(async () => {
      for (const message of messages) {
        const normalized = normalizePersonalHistoryMessage(message, runtime.credentials.me?.id);
        if (!normalized || (!runtime.historySyncConsent && normalized.direction !== "INBOUND")) continue;
        const encryptedMedia = normalized.attachment && runtime.historySyncConsent
          ? this.encryptProviderMessage(message, runtime.accountId)
          : null;
        const senderName = runtime.historySyncConsent ? normalized.senderName : null;

        const conversationId = await prisma.$transaction(async (transaction) => {
          let conversation = await transaction.conversation.findFirst({
            where: {
              whatsappAccountId: runtime.accountId,
              providerConversationId: normalized.providerConversationId,
              type: normalized.conversationType,
              ...(runtime.historySyncConsent ? {} : { isOpened: true })
            },
            select: { id: true, contactId: true }
          });
          if (!conversation && runtime.historySyncConsent) {
            const contact = normalized.conversationType === "DIRECT" && normalized.phoneNumber
              ? await transaction.contact.upsert({
                  where: {
                    whatsappAccountId_providerContactId: {
                      whatsappAccountId: runtime.accountId,
                      providerContactId: normalized.providerConversationId
                    }
                  },
                  create: {
                    whatsappAccountId: runtime.accountId,
                    providerContactId: normalized.providerConversationId,
                    phoneNumber: normalized.phoneNumber,
                    displayName: normalized.phoneNumber,
                    isInAddressBook: false
                  },
                  update: { phoneNumber: normalized.phoneNumber },
                  select: { id: true }
                })
              : null;
            const group = normalized.conversationType === "GROUP"
              ? await transaction.group.findUnique({
                  where: {
                    whatsappAccountId_providerGroupId: {
                      whatsappAccountId: runtime.accountId,
                      providerGroupId: normalized.providerConversationId
                    }
                  },
                  select: { id: true, name: true }
                })
              : null;
            conversation = await transaction.conversation.upsert({
              where: {
                whatsappAccountId_providerConversationId: {
                  whatsappAccountId: runtime.accountId,
                  providerConversationId: normalized.providerConversationId
                }
              },
              create: {
                whatsappAccountId: runtime.accountId,
                providerConversationId: normalized.providerConversationId,
                type: normalized.conversationType,
                contactId: contact?.id,
                groupId: group?.id,
                title: group?.name
              },
              update: {
                type: normalized.conversationType,
                contactId: contact?.id,
                groupId: group?.id,
                title: group?.name
              },
              select: { id: true, contactId: true }
            });
          }
          if (!conversation) return null;

          const attachmentData = normalized.attachment
            ? {
                fileName: normalized.attachment.fileName,
                mimeType: normalized.attachment.mimeType,
                byteSize: normalized.attachment.byteSize === null ? null : BigInt(normalized.attachment.byteSize),
                ...(encryptedMedia ?? {})
              }
            : null;
          const created = await transaction.message.createMany({
            data: [{
              whatsappAccountId: runtime.accountId,
              conversationId: conversation.id,
              providerMessageId: normalized.providerMessageId,
              providerRemoteJid: normalized.providerRemoteJid,
              providerRemoteJidAlt: normalized.providerRemoteJidAlt,
              providerParticipantId: normalized.providerParticipantId,
              providerParticipantAlt: normalized.providerParticipantAlt,
              senderContactId: normalized.direction === "INBOUND" && normalized.conversationType === "DIRECT"
                ? conversation.contactId
                : null,
              direction: normalized.direction,
              type: normalized.type,
              body: normalized.body,
              sentAt: normalized.sentAt,
              senderName
            }],
            skipDuplicates: true
          });
          if (created.count === 0) {
            const storedMessage = await transaction.message.findUnique({
              where: {
                whatsappAccountId_providerMessageId: {
                  whatsappAccountId: runtime.accountId,
                  providerMessageId: normalized.providerMessageId
                }
              },
              select: {
                id: true,
                senderName: true,
                providerRemoteJid: true,
                providerRemoteJidAlt: true,
                providerParticipantId: true,
                providerParticipantAlt: true,
                attachments: { take: 1, select: { id: true, encryptedProviderMessage: true } }
              }
            });
            if (!storedMessage) return null;
            let changed = false;
            if (senderName && !storedMessage.senderName) {
              await transaction.message.update({
                where: { id: storedMessage.id },
                data: { senderName }
              });
              changed = true;
            }
            if (
              storedMessage.providerRemoteJid !== normalized.providerRemoteJid
              || storedMessage.providerRemoteJidAlt !== normalized.providerRemoteJidAlt
              || storedMessage.providerParticipantId !== normalized.providerParticipantId
              || storedMessage.providerParticipantAlt !== normalized.providerParticipantAlt
            ) {
              await transaction.message.update({
                where: { id: storedMessage.id },
                data: {
                  providerRemoteJid: normalized.providerRemoteJid,
                  providerRemoteJidAlt: normalized.providerRemoteJidAlt,
                  providerParticipantId: normalized.providerParticipantId,
                  providerParticipantAlt: normalized.providerParticipantAlt
                }
              });
              changed = true;
            }
            if (!attachmentData) return changed ? conversation.id : null;

            const existingAttachment = storedMessage.attachments[0];
            if (!existingAttachment) {
              await transaction.messageAttachment.create({
                data: { messageId: storedMessage.id, ...attachmentData }
              });
              changed = true;
            } else if (encryptedMedia) {
              await transaction.messageAttachment.update({
                where: { id: existingAttachment.id },
                data: encryptedMedia
              });
              changed = true;
            }
            return changed ? conversation.id : null;
          }

          if (attachmentData) {
            const storedMessage = await transaction.message.findUnique({
              where: {
                whatsappAccountId_providerMessageId: {
                  whatsappAccountId: runtime.accountId,
                  providerMessageId: normalized.providerMessageId
                }
              },
              select: { id: true }
            });
            if (storedMessage) {
              await transaction.messageAttachment.create({
                data: { messageId: storedMessage.id, ...attachmentData }
              });
            }
          }

          await transaction.conversation.update({
            where: { id: conversation.id },
            data: {
              lastMessageAt: normalized.sentAt,
              ...(normalized.direction === "INBOUND" ? {
                lastInboundAt: normalized.sentAt,
                unreadCount: { increment: 1 }
              } : {})
            }
          });
          return conversation.id;
        });
        if (conversationId) runtime.events.emit("message", conversationId);
      }
    }).catch((error: unknown) => {
      console.error("Could not save an incoming personal WhatsApp message", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError"
      });
    });
  }

  private queueIncomingReactions(
    runtime: Runtime,
    updates: readonly {
      key: WAMessageKey;
      reaction: { key?: WAMessageKey | null; text?: string | null };
    }[]
  ): void {
    if (runtime.stopping || !runtime.historySyncConsent || updates.length === 0) return;
    const pending = runtime.messageSaveQueue.then(async () => {
      for (const update of updates) {
        const providerMessageId = update.key.id;
        const reactionMessageKey = update.reaction.key;
        if (!providerMessageId || !reactionMessageKey) continue;
        const senderKey = reactionMessageKey.fromMe
          ? "self"
          : reactionMessageKey.participantAlt
            ?? reactionMessageKey.participant
            ?? (update.key.remoteJid?.endsWith("@g.us")
              ? null
              : reactionMessageKey.remoteJidAlt ?? reactionMessageKey.remoteJid);
        if (!senderKey) continue;

        const message = await prisma.message.findFirst({
          where: { whatsappAccountId: runtime.accountId, providerMessageId },
          select: { id: true, conversationId: true }
        });
        if (!message) continue;

        const emoji = update.reaction.text ?? "";
        if (emoji) {
          await prisma.messageReaction.upsert({
            where: { messageId_senderKey: { messageId: message.id, senderKey } },
            create: { messageId: message.id, senderKey, emoji },
            update: { emoji }
          });
        } else {
          await prisma.messageReaction.deleteMany({
            where: { messageId: message.id, senderKey }
          });
        }
        runtime.events.emit("message", message.conversationId);
      }
    });
    runtime.messageSaveQueue = pending.catch((error: unknown) => {
      console.error("Could not save an incoming personal WhatsApp reaction", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
    });
  }

  private queueHistoryMessages(runtime: Runtime, messages: readonly WAMessage[]): void {
    if (runtime.stopping || !runtime.historySyncConsent || messages.length === 0) return;
    const pending = runtime.messageSaveQueue.then(async () => {
      await this.persistHistoryMessages(runtime, messages);
    });
    runtime.messageSaveQueue = pending.catch((error: unknown) => {
      console.error("Could not save available personal WhatsApp message history", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
    });
  }

  private async persistHistoryMessages(runtime: Runtime, messages: readonly WAMessage[]): Promise<void> {
    const syncLog = await prisma.synchronizationLog.create({
      data: { whatsappAccountId: runtime.accountId, state: "RUNNING", kind: "history", isPartial: true }
    });
    try {
      const normalized = messages.flatMap((providerMessage) => {
        const message = normalizePersonalHistoryMessage(providerMessage, runtime.credentials.me?.id);
        if (!message) return [];
        return [{
          message,
          encryptedMedia: message.attachment
            ? this.encryptProviderMessage(providerMessage, runtime.accountId)
            : null
        }];
      });
      let recordsProcessed = 0;
      let historyFrom: Date | null = null;
      let historyTo: Date | null = null;
      const conversationIds = new Set<string>();
      for (let offset = 0; offset < normalized.length; offset += 100) {
        const batch = normalized.slice(offset, offset + 100);
        const result = await prisma.$transaction(async (transaction) => {
          const latestByConversation = new Map<string, Date>();
          const latestInboundByConversation = new Map<string, Date>();
          let batchRecords = 0;

          for (const historyMessage of batch) {
            const { message, encryptedMedia } = historyMessage;
            const group = message.conversationType === "GROUP"
              ? await transaction.group.findUnique({
                  where: {
                    whatsappAccountId_providerGroupId: {
                      whatsappAccountId: runtime.accountId,
                      providerGroupId: message.providerConversationId
                    }
                  },
                  select: { id: true, name: true }
                })
              : null;
            const contact = message.conversationType === "DIRECT" && message.phoneNumber
              ? await transaction.contact.upsert({
                  where: {
                    whatsappAccountId_providerContactId: {
                      whatsappAccountId: runtime.accountId,
                      providerContactId: message.providerConversationId
                    }
                  },
                  create: {
                    whatsappAccountId: runtime.accountId,
                    providerContactId: message.providerConversationId,
                    phoneNumber: message.phoneNumber,
                    displayName: message.phoneNumber,
                    isInAddressBook: false
                  },
                  update: { phoneNumber: message.phoneNumber },
                  select: { id: true }
                })
              : null;
            const conversation = await transaction.conversation.upsert({
              where: {
                whatsappAccountId_providerConversationId: {
                  whatsappAccountId: runtime.accountId,
                  providerConversationId: message.providerConversationId
                }
              },
              create: {
                whatsappAccountId: runtime.accountId,
                providerConversationId: message.providerConversationId,
                type: message.conversationType,
                contactId: contact?.id,
                groupId: group?.id ?? null,
                title: group?.name ?? null
              },
              update: {
                type: message.conversationType,
                contactId: contact?.id,
                groupId: group?.id ?? null,
                title: group?.name ?? null
              },
              select: { id: true }
            });
            const existingMessage = await transaction.message.findUnique({
              where: {
                whatsappAccountId_providerMessageId: {
                  whatsappAccountId: runtime.accountId,
                  providerMessageId: message.providerMessageId
                }
              },
              select: {
                id: true,
                senderName: true,
                providerRemoteJid: true,
                providerRemoteJidAlt: true,
                providerParticipantId: true,
                providerParticipantAlt: true,
                attachments: { take: 1, select: { id: true, encryptedProviderMessage: true } }
              }
            });
            const attachmentData = message.attachment
              ? {
                  fileName: message.attachment.fileName,
                  mimeType: message.attachment.mimeType,
                  byteSize: message.attachment.byteSize === null ? null : BigInt(message.attachment.byteSize),
                  ...(encryptedMedia ?? {})
                }
              : null;
            if (existingMessage) {
              const providerKeyChanged = existingMessage.providerRemoteJid !== message.providerRemoteJid
                || existingMessage.providerRemoteJidAlt !== message.providerRemoteJidAlt
                || existingMessage.providerParticipantId !== message.providerParticipantId
                || existingMessage.providerParticipantAlt !== message.providerParticipantAlt;
              if (message.senderName && !existingMessage.senderName) {
                await transaction.message.update({
                  where: { id: existingMessage.id },
                  data: {
                    senderName: message.senderName,
                    providerRemoteJid: message.providerRemoteJid,
                    providerRemoteJidAlt: message.providerRemoteJidAlt,
                    providerParticipantId: message.providerParticipantId,
                    providerParticipantAlt: message.providerParticipantAlt
                  }
                });
                conversationIds.add(conversation.id);
              } else if (providerKeyChanged) {
                await transaction.message.update({
                  where: { id: existingMessage.id },
                  data: {
                    providerRemoteJid: message.providerRemoteJid,
                    providerRemoteJidAlt: message.providerRemoteJidAlt,
                    providerParticipantId: message.providerParticipantId,
                    providerParticipantAlt: message.providerParticipantAlt
                  }
                });
                conversationIds.add(conversation.id);
              }
              if (attachmentData && encryptedMedia) {
                const existingAttachment = existingMessage.attachments[0];
                if (existingAttachment && !existingAttachment.encryptedProviderMessage) {
                  await transaction.messageAttachment.update({
                    where: { id: existingAttachment.id },
                    data: encryptedMedia
                  });
                  conversationIds.add(conversation.id);
                } else if (!existingAttachment) {
                  await transaction.messageAttachment.create({
                    data: { messageId: existingMessage.id, ...attachmentData }
                  });
                  conversationIds.add(conversation.id);
                }
              }
              continue;
            }

            await transaction.message.create({
              data: {
                whatsappAccountId: runtime.accountId,
                conversationId: conversation.id,
                providerMessageId: message.providerMessageId,
                senderContactId: message.direction === "INBOUND" && message.conversationType === "DIRECT"
                  ? contact?.id
                  : null,
                  providerRemoteJid: message.providerRemoteJid,
                  providerRemoteJidAlt: message.providerRemoteJidAlt,
                  providerParticipantId: message.providerParticipantId,
                  providerParticipantAlt: message.providerParticipantAlt,
                direction: message.direction,
                type: message.type,
                body: message.body,
                sentAt: message.sentAt,
                senderName: message.senderName,
                ...(attachmentData ? {
                  attachments: {
                    create: [attachmentData]
                  }
                } : {})
              }
            });
            batchRecords += 1;
            conversationIds.add(conversation.id);
            const latest = latestByConversation.get(conversation.id);
            if (!latest || message.sentAt > latest) latestByConversation.set(conversation.id, message.sentAt);
            if (message.direction === "INBOUND") {
              const latestInbound = latestInboundByConversation.get(conversation.id);
              if (!latestInbound || message.sentAt > latestInbound) {
                latestInboundByConversation.set(conversation.id, message.sentAt);
              }
            }
            if (!historyFrom || message.sentAt < historyFrom) historyFrom = message.sentAt;
            if (!historyTo || message.sentAt > historyTo) historyTo = message.sentAt;
          }

          for (const [conversationId, latest] of latestByConversation) {
            await transaction.conversation.updateMany({
              where: {
                id: conversationId,
                OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: latest } }]
              },
              data: { lastMessageAt: latest }
            });
          }
          for (const [conversationId, latestInbound] of latestInboundByConversation) {
            await transaction.conversation.updateMany({
              where: {
                id: conversationId,
                OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: latestInbound } }]
              },
              data: { lastInboundAt: latestInbound }
            });
          }
          return batchRecords;
        }, { timeout: 120_000 });
        recordsProcessed += result;
      }

      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: {
          state: "PARTIAL",
          recordsProcessed,
          historyFrom,
          historyTo,
          completedAt: new Date(),
          isPartial: true
        }
      });
      for (const conversationId of conversationIds) runtime.events.emit("message", conversationId);
    } catch (error) {
      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: { state: "FAILED", errorCode: "MESSAGE_HISTORY_SYNC_FAILED", completedAt: new Date() }
      });
      throw error;
    }
  }

  private async performContactSync(runtime: Runtime, userId: string, socket: WASocket, force: boolean): Promise<number> {
    const consent = await prisma.auditLog.findFirst({
      where: {
        userId,
        targetType: "WhatsAppAccount",
        targetId: runtime.accountId,
        action: { in: [PERSONAL_CONTACTS_CONSENT_GRANTED, PERSONAL_CONTACTS_CONSENT_REVOKED] }
      },
      orderBy: { createdAt: "desc" },
      select: { action: true }
    });
    if (consent?.action !== PERSONAL_CONTACTS_CONSENT_GRANTED) {
      if (!force) return 0;
      throw new PersonalContactSyncError("CONSENT_REQUIRED", "Contact-sync consent has not been granted for this account.");
    }
    if (!force) {
      const previousSync = await prisma.synchronizationLog.findFirst({
        where: {
          whatsappAccountId: runtime.accountId,
          kind: "contacts",
          state: { in: ["COMPLETED", "PARTIAL"] }
        },
        orderBy: { startedAt: "desc" },
        select: { recordsProcessed: true }
      });
      if (previousSync) return previousSync.recordsProcessed;
    }

    const syncLog = await prisma.synchronizationLog.create({
      data: { whatsappAccountId: runtime.accountId, state: "RUNNING", kind: "contacts", isPartial: true }
    });
    try {
      await socket.resyncAppState(["regular_low"], true);
      await runtime.contactSaveQueue;
      const recordsProcessed = await prisma.contact.count({ where: { whatsappAccountId: runtime.accountId } });
      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: { state: "PARTIAL", recordsProcessed, completedAt: new Date(), isPartial: true }
      });
      return recordsProcessed;
    } catch {
      await prisma.synchronizationLog.update({
        where: { id: syncLog.id },
        data: { state: "FAILED", errorCode: "CONTACTS_SYNC_FAILED", completedAt: new Date() }
      });
      throw new PersonalContactSyncError("SYNC_FAILED", "WhatsApp could not complete contact synchronization.");
    }
  }

  private queueContactSave(runtime: Runtime, contacts: readonly Partial<BaileysContact>[]): void {
    if (runtime.stopping || contacts.length === 0) return;
    runtime.contactSaveQueue = runtime.contactSaveQueue.then(async () => {
      const consent = await prisma.auditLog.findFirst({
        where: {
          userId: runtime.userId,
          targetType: "WhatsAppAccount",
          targetId: runtime.accountId,
          action: { in: [PERSONAL_CONTACTS_CONSENT_GRANTED, PERSONAL_CONTACTS_CONSENT_REVOKED] }
        },
        orderBy: { createdAt: "desc" },
        select: { action: true }
      });
      if (consent?.action !== PERSONAL_CONTACTS_CONSENT_GRANTED) return;

      const normalizedContacts = new Map(
        contacts.flatMap((contact) => {
          const normalized = normalizePersonalContact(contact, runtime.credentials.me?.id);
          return normalized ? [[normalized.providerContactId, normalized] as const] : [];
        })
      );
      const entries = [...normalizedContacts.values()];
      for (let offset = 0; offset < entries.length; offset += 50) {
        const batch = entries.slice(offset, offset + 50);
        await prisma.$transaction(batch.map((contact) => prisma.contact.upsert({
          where: {
            whatsappAccountId_providerContactId: {
              whatsappAccountId: runtime.accountId,
              providerContactId: contact.providerContactId
            }
          },
          create: {
            whatsappAccountId: runtime.accountId,
            providerContactId: contact.providerContactId,
            phoneNumber: contact.phoneNumber,
            displayName: contact.displayName,
            profilePictureUrl: contact.profilePictureUrl ?? null,
            isInAddressBook: contact.isInAddressBook ?? false
          },
          update: {
            ...(contact.phoneNumber !== null ? { phoneNumber: contact.phoneNumber } : {}),
            ...(contact.displayName !== null ? { displayName: contact.displayName } : {}),
            ...(contact.profilePictureUrl !== undefined ? { profilePictureUrl: contact.profilePictureUrl } : {}),
            ...(contact.isInAddressBook !== undefined ? { isInAddressBook: contact.isInAddressBook } : {})
          }
        })));
      }
    }).catch((error: unknown) => {
      console.error("Could not save contacts from personal WhatsApp", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError"
      });
    });
  }

  private queueGroupSave(runtime: Runtime, groups: readonly Partial<GroupMetadata>[]): void {
    if (runtime.stopping || groups.length === 0) return;
    void this.enqueueGroupMetadata(runtime, groups).catch(() => undefined);
  }

  private enqueueGroupMetadata(runtime: Runtime, groups: readonly Partial<GroupMetadata>[]): Promise<void> {
    const pending = runtime.groupSaveQueue.then(async () => {
      await this.persistGroupMetadata(runtime.accountId, groups);
    });
    runtime.groupSaveQueue = pending.catch((error: unknown) => {
      console.error("Could not save personal WhatsApp group metadata", {
        accountId: runtime.accountId,
        errorType: error instanceof Error ? error.name : "UnknownError",
        errorCode: databaseErrorCode(error)
      });
    });
    return pending;
  }

  private async persistGroupMetadata(accountId: string, metadata: readonly Partial<GroupMetadata>[]): Promise<void> {
    const groups = metadata.filter((group): group is Partial<GroupMetadata> & { id: string } => (
      typeof group.id === "string" && group.id.endsWith("@g.us")
    ));
    for (const metadata of groups) {
      const name = typeof metadata.subject === "string" && metadata.subject.trim()
        ? metadata.subject.trim().slice(0, 256)
        : null;
      await prisma.$transaction(async (transaction) => {
        const group = await transaction.group.upsert({
          where: {
            whatsappAccountId_providerGroupId: {
              whatsappAccountId: accountId,
              providerGroupId: metadata.id
            }
          },
          create: {
            whatsappAccountId: accountId,
            providerGroupId: metadata.id,
            name
          },
          update: name === null ? {} : { name },
          select: { id: true, name: true }
        });
        await transaction.conversation.upsert({
          where: {
            whatsappAccountId_providerConversationId: {
              whatsappAccountId: accountId,
              providerConversationId: metadata.id
            }
          },
          create: {
            whatsappAccountId: accountId,
            providerConversationId: metadata.id,
            type: "GROUP",
            groupId: group.id,
            title: group.name
          },
          update: {
            groupId: group.id,
            ...(group.name ? { title: group.name } : {})
          }
        });
      });
    }
  }

  private async markConnected(runtime: Runtime, socket: WASocket): Promise<void> {
    const jid = socket.user?.id;
    if (!jid) {
      this.fail(runtime, "WhatsApp connected without returning an account identity.");
      return;
    }

    try {
      const existing = await prisma.whatsAppAccount.findUnique({
        where: { personalJid: jid },
        select: { id: true, ownerUserId: true }
      });
      if (existing && existing.id !== runtime.accountId) {
        this.fail(
          runtime,
          existing.ownerUserId === runtime.userId
            ? "This WhatsApp account is already linked in this workspace."
            : "This WhatsApp account is already linked to another Relay workspace."
        );
        return;
      }

      const phoneNumber = jid.split("@", 1)[0]?.split(":", 1)[0] ?? null;
      const profileName = socket.user?.name ?? null;
      await prisma.$transaction([
        prisma.whatsAppAccount.update({
          where: { id: runtime.accountId },
          data: {
            personalJid: jid,
            phoneNumber,
            profileName,
            status: "CONNECTED",
            connectedAt: new Date(),
            disconnectedAt: null
          }
        }),
        prisma.auditLog.create({
          data: {
            userId: runtime.userId,
            action: "whatsapp.personal_account_connected",
            targetType: "WhatsAppAccount",
            targetId: runtime.accountId,
            metadata: { accountType: "PERSONAL_WHATSAPP_UNOFFICIAL" }
          }
        })
      ]);
      runtime.reconnectAttempts = 0;
      if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
      runtime.state = {
        status: "connected",
        phoneNumber: phoneNumber ?? undefined,
        profileName: profileName ?? undefined
      };
      this.publish(runtime, runtime.state);
      void this.syncContacts(runtime.accountId, runtime.userId).catch((error: unknown) => {
        console.error("Could not synchronize personal WhatsApp contacts", {
          accountId: runtime.accountId,
          errorType: error instanceof Error ? error.name : "UnknownError"
        });
      });
      void this.syncGroups(runtime.accountId, runtime.userId).catch((error: unknown) => {
        console.error("Could not synchronize personal WhatsApp groups", {
          accountId: runtime.accountId,
          errorType: error instanceof Error ? error.name : "UnknownError"
        });
      }).finally(() => {
        if (!runtime.stopping && runtime.state.status === "connected") {
          this.publish(runtime, runtime.state);
        }
      });
    } catch (error) {
      this.fail(runtime, "Could not save the linked WhatsApp account.", error);
      await socket.end(new Error("Could not save the linked account."));
    }
  }

  private async handleClose(runtime: Runtime, error: unknown): Promise<void> {
    if (runtime.stopping) return;
    runtime.socket = undefined;
    const code = disconnectCode(error);

    if (code === DisconnectReason.loggedOut) {
      if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
      if (this.config.tokenEncryptionKey) {
        await prisma.personalWhatsAppSession.deleteMany({ where: { whatsappAccountId: runtime.accountId } });
      }
      await prisma.whatsAppAccount.update({
        where: { id: runtime.accountId },
        data: { status: "SESSION_EXPIRED", personalJid: null, disconnectedAt: new Date() }
      });
      this.publish(runtime, {
        status: "session_expired",
        message: "WhatsApp removed this linked device. Start a new QR connection."
      });
      return;
    }

    if (
      code === DisconnectReason.connectionReplaced ||
      code === DisconnectReason.forbidden ||
      code === DisconnectReason.multideviceMismatch
    ) {
      await prisma.whatsAppAccount.update({
        where: { id: runtime.accountId },
        data: { status: "ERROR", disconnectedAt: new Date() }
      });
      this.publish(runtime, {
        status: "error",
        message: "WhatsApp closed this linked-device session. Check Linked Devices and pair again if needed."
      });
      return;
    }

    if (runtime.reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
      await prisma.whatsAppAccount.update({
        where: { id: runtime.accountId },
        data: { status: "ERROR", disconnectedAt: new Date() }
      });
      this.publish(runtime, {
        status: "error",
        message: "WhatsApp could not reconnect after several attempts. Start a new connection."
      });
      return;
    }

    const attempt = runtime.reconnectAttempts++;
    const delay = code === DisconnectReason.restartRequired ? 0 : Math.min(1_000 * 2 ** attempt, 30_000);
    await prisma.whatsAppAccount.update({
      where: { id: runtime.accountId },
      data: { status: "CONNECTING" }
    });
    this.publish(runtime, { status: "connecting", message: "Reconnecting to WhatsApp…" });
    runtime.reconnectTimer = setTimeout(() => {
      void this.connect(runtime);
    }, delay);
  }

  private fail(runtime: Runtime, message: string, error?: unknown): void {
    runtime.stopping = true;
    if (runtime.reconnectTimer) clearTimeout(runtime.reconnectTimer);
    if (runtime.connectionTimeout) clearTimeout(runtime.connectionTimeout);
    if (runtime.socket) {
      void runtime.socket.end(new Error(message)).catch((endError: unknown) => {
        console.error("Could not stop failed personal WhatsApp connection", {
          accountId: runtime.accountId,
          errorType: endError instanceof Error ? endError.name : "UnknownError"
        });
      });
    }
    if (error instanceof Error) {
      console.error("Personal WhatsApp connection failed", { accountId: runtime.accountId, errorType: error.name });
    }
    this.publish(runtime, { status: "error", message });
    void prisma.whatsAppAccount.update({
      where: { id: runtime.accountId },
      data: { status: "ERROR" }
    }).catch((updateError: unknown) => {
      console.error("Could not update personal WhatsApp account status", {
        accountId: runtime.accountId,
        errorType: updateError instanceof Error ? updateError.name : "UnknownError"
      });
    });
  }

  private publish(runtime: Runtime, state: PersonalConnectionState): void {
    runtime.state = state;
    runtime.events.emit("state", state);
  }
}
