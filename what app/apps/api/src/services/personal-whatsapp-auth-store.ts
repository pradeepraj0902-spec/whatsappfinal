import {
  BufferJSON,
  initAuthCreds,
  type AuthenticationCreds,
  type SignalDataSet,
  type SignalDataTypeMap,
  type SignalKeyStore
} from "baileys";
import { prisma } from "../db.js";
import { decryptSecret, encryptSecret } from "./token-encryption.js";

function serialize(value: unknown): string {
  const result = JSON.stringify(value, BufferJSON.replacer);
  if (result === undefined) throw new Error("Personal WhatsApp auth state could not be serialized.");
  return result;
}

function authContext(accountId: string): string {
  return `${accountId}:personal-whatsapp:credentials`;
}

function keyContext(accountId: string, type: string, id: string): string {
  return `${accountId}:personal-whatsapp:${type}:${id}`;
}

export async function loadPersonalCredentials(accountId: string, encryptionKey: string): Promise<AuthenticationCreds> {
  const stored = await prisma.personalWhatsAppSession.findUnique({
    where: { whatsappAccountId: accountId }
  });
  if (!stored) return initAuthCreds();

  const serialized = decryptSecret(
    stored.encryptedCreds,
    stored.nonce,
    stored.authTag,
    encryptionKey,
    authContext(accountId)
  );
  return JSON.parse(serialized, BufferJSON.reviver) as AuthenticationCreds;
}

export async function savePersonalCredentials(
  accountId: string,
  credentials: AuthenticationCreds,
  encryptionKey: string
): Promise<void> {
  const encrypted = encryptSecret(serialize(credentials), encryptionKey, authContext(accountId));
  await prisma.personalWhatsAppSession.upsert({
    where: { whatsappAccountId: accountId },
    create: {
      whatsappAccountId: accountId,
      encryptedCreds: encrypted.ciphertext,
      nonce: encrypted.nonce,
      authTag: encrypted.authTag
    },
    update: {
      encryptedCreds: encrypted.ciphertext,
      nonce: encrypted.nonce,
      authTag: encrypted.authTag
    }
  });
}

export function createPersonalSignalKeyStore(accountId: string, encryptionKey: string): SignalKeyStore {
  return {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      if (ids.length === 0) return {};
      const records = await prisma.personalWhatsAppSignalKey.findMany({
        where: { whatsappAccountId: accountId, keyType: type, keyId: { in: ids } }
      });
      const values: Record<string, SignalDataTypeMap[T]> = {};
      for (const record of records) {
        const serialized = decryptSecret(
          record.encryptedValue,
          record.nonce,
          record.authTag,
          encryptionKey,
          keyContext(accountId, record.keyType, record.keyId)
        );
        values[record.keyId] = JSON.parse(serialized, BufferJSON.reviver) as SignalDataTypeMap[T];
      }
      return values;
    },
    set: async (data: SignalDataSet) => {
      const entries = Object.entries(data) as Array<[keyof SignalDataTypeMap, Record<string, unknown> | undefined]>;
      await prisma.$transaction(async (transaction) => {
        for (const [type, records] of entries) {
          if (!records) continue;
          for (const [id, value] of Object.entries(records)) {
            const where = {
              whatsappAccountId_keyType_keyId: {
                whatsappAccountId: accountId,
                keyType: type,
                keyId: id
              }
            };
            if (value === null) {
              await transaction.personalWhatsAppSignalKey.deleteMany({
                where: { whatsappAccountId: accountId, keyType: type, keyId: id }
              });
              continue;
            }

            const encrypted = encryptSecret(
              serialize(value),
              encryptionKey,
              keyContext(accountId, type, id)
            );
            await transaction.personalWhatsAppSignalKey.upsert({
              where,
              create: {
                whatsappAccountId: accountId,
                keyType: type,
                keyId: id,
                encryptedValue: encrypted.ciphertext,
                nonce: encrypted.nonce,
                authTag: encrypted.authTag
              },
              update: {
                encryptedValue: encrypted.ciphertext,
                nonce: encrypted.nonce,
                authTag: encrypted.authTag
              }
            });
          }
        }
      });
    },
    clear: async () => {
      await prisma.personalWhatsAppSignalKey.deleteMany({ where: { whatsappAccountId: accountId } });
    },
    listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      let cursor: string | undefined;
      while (true) {
        const records = await prisma.personalWhatsAppSignalKey.findMany({
          where: { whatsappAccountId: accountId, keyType: type },
          select: { keyId: true },
          orderBy: { keyId: "asc" },
          take: 500,
          ...(cursor
            ? {
                cursor: {
                  whatsappAccountId_keyType_keyId: {
                    whatsappAccountId: accountId,
                    keyType: type,
                    keyId: cursor
                  }
                },
                skip: 1
              }
            : {})
        });
        for (const record of records) yield record.keyId;
        if (records.length < 500) return;
        cursor = records[records.length - 1]?.keyId;
      }
    }
  };
}
