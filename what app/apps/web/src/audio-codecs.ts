export const MAX_VOICE_NOTE_BYTES = 16 * 1024 * 1024;
const MAX_IN_APP_AUDIO_BYTES = 32 * 1024 * 1024;

type DecodedAudio = { channelData: Float32Array[]; sampleRate: number };

export async function decodeOpusMessage(src: string, mimeType: string | null): Promise<DecodedAudio> {
  const response = await fetch(src);
  if (!response.ok) throw new Error("Could not load the audio message.");
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_IN_APP_AUDIO_BYTES) {
    throw new Error("This audio message is too large to play in the app.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("The audio response could not be read.");
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_IN_APP_AUDIO_BYTES) {
      await reader.cancel();
      throw new Error("This audio message is too large to play in the app.");
    }
    chunks.push(value);
  }
  const audio = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    audio.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const essence = (mimeType ?? response.headers.get("content-type") ?? "audio/ogg").toLowerCase().split(";", 1)[0]?.trim();
  if (essence === "audio/webm") {
    const decoder = await import("@audio/decode-webm");
    return decoder.default(audio);
  }
  if (essence === "audio/ogg") {
    const decoder = await import("@audio/decode-opus");
    return decoder.default(audio);
  }
  throw new Error("This audio format is not supported by the in-app player.");
}

export async function prepareWhatsAppVoiceNote(recording: Blob, mimeType: string): Promise<File> {
  if (recording.size === 0 || recording.size > MAX_VOICE_NOTE_BYTES) {
    throw new Error("Voice recordings must be non-empty and no larger than 16 MB.");
  }
  const essence = mimeType.toLowerCase().split(";", 1)[0]?.trim();
  if (essence === "audio/ogg") {
    return new File([recording], "voice-message.ogg", { type: "audio/ogg; codecs=opus" });
  }

  let channels: Float32Array[];
  let sampleRate: number;
  if (essence === "audio/webm") {
    const decoder = await import("@audio/decode-webm");
    const decoded = await decoder.default(await recording.arrayBuffer());
    channels = decoded.channelData.slice(0, 2);
    sampleRate = decoded.sampleRate;
  } else if (essence === "audio/mp4") {
    const audioContext = new AudioContext();
    try {
      const decoded = await audioContext.decodeAudioData(await recording.arrayBuffer());
      channels = Array.from({ length: Math.min(decoded.numberOfChannels, 2) }, (_, index) => (
        decoded.getChannelData(index)
      ));
      sampleRate = decoded.sampleRate;
    } finally {
      await audioContext.close();
    }
  } else {
    throw new Error("This browser recording format cannot be sent as a WhatsApp voice note.");
  }

  if (channels.length === 0 || !channels[0]?.length || !sampleRate) {
    throw new Error("The voice recording contains no playable audio.");
  }
  const { default: createOpusEncoder } = await import("@audio/encode-opus");
  const encoder = await createOpusEncoder({
    sampleRate,
    channels: channels.length,
    bitrate: 48,
    application: "voip"
  });
  try {
    const encoded = encoder.encode(channels);
    const tail = encoder.flush();
    const bytes = new Uint8Array(encoded.length + tail.length);
    bytes.set(encoded);
    bytes.set(tail, encoded.length);
    const voiceNote = new File([bytes], "voice-message.ogg", { type: "audio/ogg; codecs=opus" });
    if (voiceNote.size > MAX_VOICE_NOTE_BYTES) {
      throw new Error("The converted voice note is too large to send.");
    }
    return voiceNote;
  } finally {
    encoder.free();
  }
}
