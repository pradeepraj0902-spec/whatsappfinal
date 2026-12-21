import assert from "node:assert/strict";
import { default as createOpusEncoder } from "@audio/encode-opus";
import { default as createWebmEncoder } from "@audio/encode-webm";
import { default as decodeOpus } from "@audio/decode-opus";
import test from "node:test";
import { MAX_VOICE_NOTE_BYTES, prepareWhatsAppVoiceNote } from "./audio-codecs.js";

function makeTone(): Float32Array {
  return Float32Array.from({ length: 4800 }, (_, index) => (
    Math.sin((2 * Math.PI * 440 * index) / 48_000) * 0.2
  ));
}

function combineChunks(first: Uint8Array, last: Uint8Array): Uint8Array {
  const result = new Uint8Array(first.length + last.length);
  result.set(first);
  result.set(last, first.length);
  return result;
}

function blobFromBytes(bytes: Uint8Array): Blob {
  const buffer = new ArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return new Blob([buffer]);
}

test("converts browser WebM recordings into playable Ogg Opus WhatsApp voice notes", async () => {
  const encoder = await createWebmEncoder({ sampleRate: 48_000, channels: 1, bitrate: 48, application: "voip" });
  const channelData = [makeTone()];
  const webm = combineChunks(encoder.encode(channelData), encoder.flush());
  encoder.free();

  const voiceNote = await prepareWhatsAppVoiceNote(
    new Blob([blobFromBytes(webm)], { type: "audio/webm;codecs=opus" }),
    "audio/webm;codecs=opus"
  );
  assert.equal(voiceNote.name, "voice-message.ogg");
  assert.equal(voiceNote.type, "audio/ogg; codecs=opus");
  assert.ok(voiceNote.size > 0 && voiceNote.size <= MAX_VOICE_NOTE_BYTES);

  const decoded = await decodeOpus(await voiceNote.arrayBuffer());
  assert.ok(decoded.channelData[0]?.length);
  assert.ok(decoded.channelData[0]?.some((sample) => Math.abs(sample) > 0.001));
});

test("keeps Ogg Opus recordings in the provider-compatible voice-note format", async () => {
  const encoder = await createOpusEncoder({ sampleRate: 48_000, channels: 1, bitrate: 48, application: "voip" });
  const ogg = combineChunks(encoder.encode([makeTone()]), encoder.flush());
  encoder.free();

  const voiceNote = await prepareWhatsAppVoiceNote(
    new Blob([blobFromBytes(ogg)], { type: "audio/ogg;codecs=opus" }),
    "audio/ogg;codecs=opus"
  );
  assert.equal(voiceNote.type, "audio/ogg; codecs=opus");
  assert.deepEqual(new Uint8Array(await voiceNote.arrayBuffer()), ogg);
});
