import { BufferJSON, type WAMessage } from "baileys";
import { decryptSecret, encryptSecret } from "./token-encryption.js";

type EncryptedProviderMessage = {
  encryptedProviderMessage: Uint8Array<ArrayBuffer>;
  providerMessageNonce: Uint8Array<ArrayBuffer>;
  providerMessageAuthTag: Uint8Array<ArrayBuffer>;
};

function providerMessageContext(accountId: string, messageId: string): string {
  return `${accountId}:personal-whatsapp:message-media:${messageId}`;
}

export function encryptPersonalProviderMessage(
  message: WAMessage,
  accountId: string,
  encryptionKey: string
): EncryptedProviderMessage {
  const messageId = message.key.id;
  if (!messageId) throw new Error("Cannot secure WhatsApp media without a provider message ID.");
  const serialized = JSON.stringify(message, BufferJSON.replacer);
  if (serialized === undefined) throw new Error("WhatsApp media message could not be serialized.");
  const encrypted = encryptSecret(serialized, encryptionKey, providerMessageContext(accountId, messageId));
  return {
    encryptedProviderMessage: new Uint8Array(encrypted.ciphertext),
    providerMessageNonce: new Uint8Array(encrypted.nonce),
    providerMessageAuthTag: new Uint8Array(encrypted.authTag)
  };
}

export function decryptPersonalProviderMessage(
  encrypted: EncryptedProviderMessage,
  accountId: string,
  messageId: string,
  encryptionKey: string
): WAMessage {
  const serialized = decryptSecret(
    encrypted.encryptedProviderMessage,
    encrypted.providerMessageNonce,
    encrypted.providerMessageAuthTag,
    encryptionKey,
    providerMessageContext(accountId, messageId)
  );
  return JSON.parse(serialized, BufferJSON.reviver) as WAMessage;
}
