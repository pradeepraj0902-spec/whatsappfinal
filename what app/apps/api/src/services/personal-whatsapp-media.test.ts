import assert from "node:assert/strict";
import test from "node:test";
import type { WAMessage } from "baileys";
import { decryptPersonalProviderMessage, encryptPersonalProviderMessage } from "./personal-whatsapp-media.js";

const encryptionKey = Buffer.alloc(32, 7).toString("base64");

test("encrypts and restores provider media messages without exposing the media key", () => {
  const providerMessage: WAMessage = {
    key: { id: "image-1", remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: {
      imageMessage: {
        mimetype: "image/jpeg",
        mediaKey: Buffer.from("provider-media-key"),
        url: "https://mmg.whatsapp.net/example"
      }
    },
    messageTimestamp: 1_765_700_000
  };

  const encrypted = encryptPersonalProviderMessage(providerMessage, "account-1", encryptionKey);
  assert.equal(Buffer.from(encrypted.encryptedProviderMessage).includes(Buffer.from("provider-media-key")), false);
  assert.deepEqual(
    decryptPersonalProviderMessage(encrypted, "account-1", "image-1", encryptionKey),
    providerMessage
  );
});

test("binds encrypted provider media messages to their account and message IDs", () => {
  const providerMessage: WAMessage = {
    key: { id: "image-2", remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: { imageMessage: { mimetype: "image/jpeg", mediaKey: Buffer.from("secret") } },
    messageTimestamp: 1_765_700_000
  };
  const encrypted = encryptPersonalProviderMessage(providerMessage, "account-1", encryptionKey);

  assert.throws(() => decryptPersonalProviderMessage(encrypted, "account-2", "image-2", encryptionKey));
  assert.throws(() => decryptPersonalProviderMessage(encrypted, "account-1", "image-other", encryptionKey));
});

test("encrypts provider media references for messages sent by the linked account", () => {
  const providerMessage: WAMessage = {
    key: { id: "sent-video-1", remoteJid: "12345-67890@g.us", fromMe: true },
    message: { videoMessage: { mimetype: "video/mp4", mediaKey: Buffer.from("sent-media-key") } },
    messageTimestamp: 1_765_700_000
  };
  const encrypted = encryptPersonalProviderMessage(providerMessage, "account-1", encryptionKey);

  assert.deepEqual(
    decryptPersonalProviderMessage(encrypted, "account-1", "sent-video-1", encryptionKey),
    providerMessage
  );
});
