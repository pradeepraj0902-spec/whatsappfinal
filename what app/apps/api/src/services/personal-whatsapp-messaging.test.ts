import assert from "node:assert/strict";
import test from "node:test";
import {
  getPersonalMediaMessageType,
  normalizePersonalGroupJid,
  normalizeRecipientPhoneNumber,
  normalizeUploadedFileName
} from "./personal-whatsapp-messaging.js";

test("normalizes E.164 recipients into WhatsApp phone JIDs", () => {
  assert.deepEqual(normalizeRecipientPhoneNumber(" +15551234567 "), {
    phoneNumber: "15551234567",
    jid: "15551234567@s.whatsapp.net"
  });
});

test("rejects ambiguous, local, or malformed recipient numbers", () => {
  for (const value of ["5551234567", "+0123456789", "+123", "+1234567890123456", "+1 5551234567"]) {
    assert.equal(normalizeRecipientPhoneNumber(value), null);
  }
});

test("accepts only actual WhatsApp group JIDs", () => {
  assert.equal(normalizePersonalGroupJid(" 123456789-123456@g.us "), "123456789-123456@g.us");
  assert.equal(normalizePersonalGroupJid("15551234567@s.whatsapp.net"), null);
  assert.equal(normalizePersonalGroupJid("not-a-group@g.us"), null);
});

test("allows only supported image, video, audio and document MIME types and safe file names", () => {
  assert.equal(getPersonalMediaMessageType("image/png"), "IMAGE");
  assert.equal(getPersonalMediaMessageType("video/mp4"), "VIDEO");
  assert.equal(getPersonalMediaMessageType("video/3gpp"), "VIDEO");
  assert.equal(getPersonalMediaMessageType("audio/ogg;codecs=opus"), "AUDIO");
  assert.equal(getPersonalMediaMessageType("audio/webm;codecs=opus"), "AUDIO");
  assert.equal(getPersonalMediaMessageType("audio/mp4"), "AUDIO");
  assert.equal(getPersonalMediaMessageType("application/pdf"), "DOCUMENT");
  assert.equal(getPersonalMediaMessageType("application/x-executable"), null);
  assert.equal(getPersonalMediaMessageType("video/quicktime"), null);
  assert.equal(normalizeUploadedFileName("../invoice.pdf"), ".._invoice.pdf");
  assert.equal(normalizeUploadedFileName(""), null);
});
