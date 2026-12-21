import assert from "node:assert/strict";
import test from "node:test";
import type { WAMessage } from "baileys";
import {
  normalizeIncomingPersonalMessage,
  normalizePersonalGroupHistoryMessage,
  normalizePersonalHistoryMessage
} from "./personal-whatsapp-messages.js";

test("normalizes incoming direct text messages for a selected conversation", () => {
  const message: WAMessage = {
    key: { id: "message-1", remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "Hello from WhatsApp" },
    messageTimestamp: 1_765_700_000
  };

  assert.deepEqual(normalizeIncomingPersonalMessage(message), {
    providerMessageId: "message-1",
    providerConversationId: "15551234567@s.whatsapp.net",
    conversationType: "DIRECT",
    phoneNumber: "15551234567",
    body: "Hello from WhatsApp",
    sentAt: new Date(1_765_700_000_000)
  });
});

test("uses a phone-number alternate JID and unwraps extended text", () => {
  const message: WAMessage = {
    key: {
      id: "message-2",
      remoteJid: "linked-device-id@lid",
      remoteJidAlt: "15551234567@s.whatsapp.net",
      fromMe: false
    },
    message: { extendedTextMessage: { text: "A reply" } }
  };

  assert.equal(normalizeIncomingPersonalMessage(message)?.body, "A reply");
});

test("normalizes messages from an actual WhatsApp group", () => {
  const group: WAMessage = {
    key: { id: "group-message", remoteJid: "12345-67890@g.us", participant: "15551234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "A real group message" },
    messageTimestamp: 1_765_700_000
  };

  assert.deepEqual(normalizeIncomingPersonalMessage(group), {
    providerMessageId: "group-message",
    providerConversationId: "12345-67890@g.us",
    conversationType: "GROUP",
    phoneNumber: null,
    body: "A real group message",
    sentAt: new Date(1_765_700_000_000)
  });
});

test("ignores outgoing, own-account, and unidentified messages", () => {
  const outgoing: WAMessage = {
    key: { id: "message-3", remoteJid: "15551234567@s.whatsapp.net", fromMe: true },
    message: { conversation: "Outgoing" }
  };
  const self: WAMessage = {
    key: { id: "message-5", remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "Self message" }
  };
  const unidentified: WAMessage = {
    key: { remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "No provider ID" }
  };

  assert.equal(normalizeIncomingPersonalMessage(outgoing), null);
  assert.equal(normalizeIncomingPersonalMessage(self, "15551234567:2@s.whatsapp.net"), null);
  assert.equal(normalizeIncomingPersonalMessage(unidentified), null);
});

test("normalizes imported group text history, including messages sent by the account owner", () => {
  const message: WAMessage = {
    key: { id: "history-message", remoteJid: "12345-67890@g.us", fromMe: true },
    message: { conversation: "Earlier group message" },
    messageTimestamp: 1_765_700_000
  };

  assert.deepEqual(normalizePersonalGroupHistoryMessage(message), {
    providerMessageId: "history-message",
    providerConversationId: "12345-67890@g.us",
    providerRemoteJid: "12345-67890@g.us",
    providerRemoteJidAlt: null,
    providerParticipantId: null,
    providerParticipantAlt: null,
    direction: "OUTBOUND",
    type: "TEXT",
    body: "Earlier group message",
    sentAt: new Date(1_765_700_000_000),
    senderName: null,
    attachment: null
  });
});

test("keeps group media history visible as metadata without downloading media bytes", () => {
  const message: WAMessage = {
    key: { id: "history-image", remoteJid: "12345-67890@g.us", fromMe: false },
    message: { imageMessage: { caption: "Trip photo", mimetype: "image/jpeg", fileLength: 2048 } },
    messageTimestamp: 1_765_700_000,
    pushName: " Group   Member "
  };

  assert.deepEqual(normalizePersonalGroupHistoryMessage(message), {
    providerMessageId: "history-image",
    providerConversationId: "12345-67890@g.us",
    providerRemoteJid: "12345-67890@g.us",
    providerRemoteJidAlt: null,
    providerParticipantId: null,
    providerParticipantAlt: null,
    direction: "INBOUND",
    type: "IMAGE",
    body: "Trip photo",
    sentAt: new Date(1_765_700_000_000),
    senderName: "Group Member",
    attachment: { fileName: "image", mimeType: "image/jpeg", byteSize: 2048 }
  });
});

test("uses a participant number when a group message has no push name", () => {
  const message: WAMessage = {
    key: {
      id: "history-text",
      remoteJid: "12345-67890@g.us",
      participant: "15551234567@s.whatsapp.net",
      fromMe: false
    },
    message: { conversation: "Hello" },
    messageTimestamp: 1_765_700_000
  };

  assert.equal(normalizePersonalGroupHistoryMessage(message)?.senderName, "15551234567");
  assert.equal(normalizePersonalGroupHistoryMessage(message)?.providerParticipantId, "15551234567@s.whatsapp.net");
});

test("normalizes available direct-chat history and excludes the linked account's own JID", () => {
  const message: WAMessage = {
    key: { id: "direct-history", remoteJid: "15551234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "Earlier direct message" },
    messageTimestamp: 1_765_700_000
  };
  const ownMessage: WAMessage = {
    key: { id: "own-history", remoteJid: "15550001111@s.whatsapp.net", fromMe: false },
    message: { conversation: "Own account" },
    messageTimestamp: 1_765_700_000
  };

  assert.deepEqual(normalizePersonalHistoryMessage(message), {
    providerMessageId: "direct-history",
    providerConversationId: "15551234567@s.whatsapp.net",
    providerRemoteJid: "15551234567@s.whatsapp.net",
    providerRemoteJidAlt: null,
    providerParticipantId: null,
    providerParticipantAlt: null,
    conversationType: "DIRECT",
    phoneNumber: "15551234567",
    direction: "INBOUND",
    type: "TEXT",
    body: "Earlier direct message",
    sentAt: new Date(1_765_700_000_000),
    senderName: null,
    attachment: null
  });
  assert.equal(normalizePersonalHistoryMessage(ownMessage, "15550001111:3@s.whatsapp.net"), null);
});
