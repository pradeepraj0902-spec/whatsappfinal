import assert from "node:assert/strict";
import test from "node:test";
import { normalizePersonalContact } from "./personal-whatsapp-contacts.js";

test("normalizes WhatsApp phone JIDs and contact names", () => {
  assert.deepEqual(normalizePersonalContact({
    id: "15551234567:4@s.whatsapp.net",
    name: "  Alex  ",
    notify: "Alex"
  }), {
    providerContactId: "15551234567@s.whatsapp.net",
    phoneNumber: "15551234567",
    displayName: "Alex",
    profilePictureUrl: undefined,
    isInAddressBook: true
  });
});

test("prefers a mapped phone JID for a linked-device ID", () => {
  assert.deepEqual(normalizePersonalContact({
    id: "linked-device-id@lid",
    phoneNumber: "15551234567@s.whatsapp.net",
    notify: "Alex"
  }), {
    providerContactId: "15551234567@s.whatsapp.net",
    phoneNumber: "15551234567",
    displayName: "Alex",
    profilePictureUrl: undefined,
    isInAddressBook: undefined
  });
});

test("omits unsupported group JIDs, self, and untrusted profile URLs", () => {
  assert.equal(normalizePersonalContact({ id: "group@g.us" }), null);
  assert.equal(normalizePersonalContact({ id: "15551234567@s.whatsapp.net" }, "15551234567@s.whatsapp.net"), null);
  assert.equal(normalizePersonalContact({ id: "15551234567@s.whatsapp.net", imgUrl: "javascript:alert(1)" })?.profilePictureUrl, undefined);
  assert.equal(normalizePersonalContact({ id: "15551234567@s.whatsapp.net", imgUrl: "changed" })?.profilePictureUrl, undefined);
});
